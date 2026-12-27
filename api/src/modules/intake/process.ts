import { db } from '../../db/knex';
import { bus } from '../../core/events';
import { logActivity } from '../../core/activity';
import { registerHandler } from '../../core/jobs';
import { log } from '../../core/logger';
import { businessDomainFromEmail, domainFromUrl, splitName } from '../../core/util';
import { findExistingContact, findOrCreateCompany, createContact, enrichContact, findOpenLeadForContact } from '../customers/customers.service';
import { createLeadRecord, assignLead } from '../leads/leads.service';
import { pickOwner } from '../automation/assignment.service';
import { queueTemplatedEmail } from '../email/email.service';
import { getSetting } from '../../core/settings';
import { unsubscribeUrl } from '../email/unsubscribe';

/**
 * Background pipeline for one stored enquiry:
 *   dedupe -> link or create contact + lead -> assign -> acknowledge -> notify -> log.
 * Phases are idempotent so a retry after a partial failure never duplicates leads or emails.
 */
export async function processEnquiry(enquiryId: number) {
  let enquiry = await db('enquiries').where({ id: enquiryId }).first();
  if (!enquiry) return;
  if (enquiry.status === 'processed' || enquiry.status === 'spam') return;

  // ---------------------------------------------------------------- phase A: contact + lead
  let leadId: number | null = enquiry.lead_id;
  let isNewLead = false;
  let isReturning = false;

  if (!leadId) {
    const form = enquiry.form_id ? await db('forms').where({ id: enquiry.form_id }).first() : null;
    const name = splitName(enquiry.name);
    const companyDomain = domainFromUrl(enquiry.company && /\./.test(enquiry.company) ? enquiry.company : null) ?? businessDomainFromEmail(enquiry.email);

    const result = await db.transaction(async (trx) => {
      const match = await findExistingContact({
        email: enquiry.email, phoneE164: enquiry.phone_e164, companyDomain, firstName: name.first, lastName: name.last,
      }, trx);

      let contactId: number;
      let possibleDuplicateOf: number | null = null;
      let returning = false;
      let leadForEnquiry: number | null = null;
      let created = false;

      const consentAt = enquiry.consent_given ? enquiry.consent_at ?? enquiry.created_at : null;

      if (match && match.level === 'hard') {
        contactId = match.contact.id;
        await enrichContact(trx, contactId, {
          phoneE164: enquiry.phone_e164, phoneRaw: enquiry.phone_raw, email: enquiry.email, designation: enquiry.job_title,
          city: enquiry.city, country: enquiry.country, alternateNumber: enquiry.alternate_phone, location: enquiry.location, consentAt, consentPolicyVersion: enquiry.consent_policy_version,
        });
        const open = await findOpenLeadForContact(contactId, trx, enquiry.service_id);
        if (open) {
          leadForEnquiry = open.id;
          returning = true;
        }
      } else {
        const companyId = await findOrCreateCompany(trx, {
          name: enquiry.company, domain: enquiry.company ? companyDomain : null, website: enquiry.company && /\./.test(enquiry.company) ? enquiry.company : null,
          city: enquiry.city, country: enquiry.country,
        });
        contactId = await createContact(trx, {
          firstName: name.first, lastName: name.last, email: enquiry.email, phoneE164: enquiry.phone_e164, phoneRaw: enquiry.phone_raw,
          companyId, designation: enquiry.job_title, city: enquiry.city, country: enquiry.country,
          alternateNumber: enquiry.alternate_phone, location: enquiry.location,
          consentAt, consentPolicyVersion: enquiry.consent_policy_version,
        });
        if (match) {
          // soft match: flag the newest lead of the possible duplicate for human review
          const prior = await trx('leads').where({ contact_id: match.contact.id }).whereNull('deleted_at').orderBy('id', 'desc').first();
          possibleDuplicateOf = prior?.id ?? null;
        }
      }

      if (!leadForEnquiry) {
        const title = enquiry.service_id
          ? `${(await trx('services').where({ id: enquiry.service_id }).first())?.name ?? 'Enquiry'} - ${enquiry.name ?? enquiry.email ?? 'Website enquiry'}`
          : `Website enquiry - ${enquiry.name ?? enquiry.email ?? enquiry.phone_raw ?? 'Unknown'}`;
        leadForEnquiry = await createLeadRecord(trx, {
          contactId, title, sourceId: enquiry.source_id ?? form?.default_source_id ?? null, serviceId: enquiry.service_id ?? form?.default_service_id ?? null,
          budgetRange: enquiry.budget_range, timeline: enquiry.timeline, utmSource: enquiry.utm_source, utmMedium: enquiry.utm_medium,
          utmCampaign: enquiry.utm_campaign, adName: enquiry.utm_content, primaryRequirements: enquiry.message, possibleDuplicateOfId: possibleDuplicateOf,
          companyId: (await trx('contacts').where({ id: contactId }).first())?.company_id ?? null,
          summary: `Lead created from ${form?.name ?? 'website'} form`,
        });
        created = true;
      }

      await trx('enquiries').where({ id: enquiry.id }).update({ contact_id: contactId, lead_id: leadForEnquiry, is_repeat: returning ? 1 : 0 });
      await logActivity({
        entityType: 'lead', entityId: leadForEnquiry, type: returning ? 'enquiry_repeat' : 'enquiry_received',
        summary: returning ? `Returning visitor: new enquiry received${enquiry.message ? ` - "${enquiry.message.slice(0, 120)}"` : ''}` : 'Enquiry received',
        metadata: { enquiryId: enquiry.id, formId: enquiry.form_id },
      }, trx);
      await logActivity({ entityType: 'contact', entityId: contactId, type: 'enquiry_received', summary: 'Submitted a website enquiry', metadata: { enquiryId: enquiry.id, leadId: leadForEnquiry } }, trx);
      return { leadId: leadForEnquiry, created, returning };
    });
    leadId = result.leadId;
    isNewLead = result.created;
    isReturning = result.returning;
    enquiry = await db('enquiries').where({ id: enquiryId }).first();
    if (isNewLead) bus.emit('lead.created', { leadId, actorId: null, viaEnquiryId: enquiryId });
  } else {
    isReturning = !!enquiry.is_repeat;
  }

  // ---------------------------------------------------------------- phase B: assign
  const lead = await db('leads').where({ id: leadId }).first();
  if (lead && !lead.owner_id && lead.status === 'New') {
    const src = lead.source_id ? await db('lead_sources').where({ id: lead.source_id }).first() : null;
    const picked = await pickOwner({ sourceId: lead.source_id, sourceType: src?.type, serviceId: lead.service_id, country: enquiry.country, expectedValue: lead.expected_value });
    if (picked.ownerId) await assignLead(lead.id, picked.ownerId, null, { auto: true, note: picked.via });
    else bus.emit('lead.unassigned', { leadId: lead.id });
  }

  // ---------------------------------------------------------------- phase C: acknowledge (once per enquiry)
  if (enquiry.email) {
    const already = await db('email_logs').where({ entity_type: 'enquiry', entity_id: enquiry.id, kind: 'enquiry_ack' }).first();
    if (!already) {
      const form = enquiry.form_id ? await db('forms').where({ id: enquiry.form_id }).first() : null;
      const company = await getSetting<{ name: string }>('company');
      const template = form?.auto_reply_template_id
        ? await db('email_templates').where({ id: form.auto_reply_template_id, is_active: 1 }).whereNull('deleted_at').first()
        : null;
      const service = enquiry.service_id ? await db('services').where({ id: enquiry.service_id }).first() : null;
      const queued = await queueTemplatedEmail({
        template, templateKey: 'enquiry_ack', serviceId: enquiry.service_id, to: enquiry.email,
        vars: { first_name: splitName(enquiry.name).first, name: enquiry.name ?? '', service: service?.name ?? 'your enquiry', company_name: company.name, message: enquiry.message ?? '', unsubscribe_link: enquiry.contact_id ? unsubscribeUrl(enquiry.contact_id) : '' },
        entityType: 'enquiry', entityId: enquiry.id, kind: 'enquiry_ack',
        fallbackSubject: `We received your enquiry - {{company_name}}`,
        fallbackBody: `Hi {{first_name}}, thanks for contacting {{company_name}}. We have received your enquiry and a member of our team will get back to you shortly.`,
      });
      if (queued) await logActivity({ entityType: 'lead', entityId: leadId!, type: 'ack_sent', summary: `Acknowledgement email queued to ${enquiry.email}`, metadata: { emailLogId: queued } });
    }
  }

  // ---------------------------------------------------------------- phase D: notify (returning visitors; new leads are notified by the lead.assigned subscriber)
  if (isReturning) bus.emit('lead.returning_visitor', { leadId: leadId!, enquiryId });

  await db('enquiries').where({ id: enquiryId }).update({ status: 'processed', processing_error: null });
}

export function registerIntakeJobs() {
  registerHandler('enquiry.process', async (payload, job) => {
    try {
      await processEnquiry(payload.enquiryId);
    } catch (err: any) {
      // surface failures on the enquiry so staff can see them in the inbox even before retries finish
      await db('enquiries').where({ id: payload.enquiryId }).update({ status: 'failed', processing_error: String(err?.message ?? err).slice(0, 500) });
      log.error('enquiry processing failed', { enquiryId: payload.enquiryId, attempt: job.attempts, error: err?.message });
      throw err;
    }
  });
}
