import { db } from '../../db/knex';
import { registerHandler } from '../../core/jobs';
import { parseJson, normalizeEmail, toE164, businessDomainFromEmail, splitName, uuid } from '../../core/util';
import { logActivity } from '../../core/activity';
import { getSetting } from '../../core/settings';
import { findExistingContact, findOrCreateCompany, createContact, findOpenLeadForContact, enrichContact } from '../customers/customers.service';
import { createLeadRecord, assignLead } from '../leads/leads.service';
import { pickOwner } from './assignment.service';
import { bus } from '../../core/events';
import { z } from 'zod';

const rowSchema = z.object({
  name: z.string().trim().max(190).optional(),
  firstName: z.string().trim().max(120).optional(),
  lastName: z.string().trim().max(120).optional(),
  email: z.string().trim().email().max(190).optional(),
  phone: z.string().trim().max(40).optional(),
  company: z.string().trim().max(190).optional(),
  title: z.string().trim().max(255).optional(),
  message: z.string().trim().max(5000).optional(),
  service: z.string().trim().max(120).optional(),
  budgetRange: z.string().trim().max(80).optional(),
  city: z.string().trim().max(120).optional(),
  country: z.string().trim().max(80).optional(),
  designation: z.string().trim().max(120).optional(),
});

/** Bulk import (Excel/CSV rows mapped in the browser). Runs the same dedupe rules as live intake, silently. */
async function importLeads(importId: number) {
  const job = await db('import_jobs').where({ id: importId }).first();
  if (!job || job.status === 'done') return;
  await db('import_jobs').where({ id: importId }).update({ status: 'running' });

  const mapping = parseJson<Record<string, string | number | null>>(job.mapping, {}) ?? {};
  const sourceId = Number(mapping.__sourceId);
  const serviceId = mapping.__serviceId ? Number(mapping.__serviceId) : null;
  const rows: Array<Record<string, unknown>> = JSON.parse(job.rows_data ?? '[]');
  const settings = await getSetting<{ defaultCountry: string }>('leads');
  const services = await db('services').whereNull('deleted_at').select('id', 'name');
  const errors: Array<{ row: number; message: string }> = [];
  let created = 0;
  let linked = 0;

  for (let i = 0; i < rows.length; i++) {
    try {
      const mapped: Record<string, unknown> = {};
      for (const [header, field] of Object.entries(mapping)) {
        if (header.startsWith('__') || !field) continue;
        const v = rows[i][header];
        if (v !== undefined && v !== null && String(v).trim() !== '') mapped[String(field)] = String(v).trim();
      }
      const parsed = rowSchema.safeParse(mapped);
      if (!parsed.success) throw new Error(parsed.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; '));
      const r = parsed.data;
      const email = normalizeEmail(r.email);
      const phoneE164 = toE164(r.phone, r.country && r.country.length === 2 ? r.country : settings.defaultCountry);
      const name = r.firstName ? { first: r.firstName, last: r.lastName ?? null } : splitName(r.name);
      if (!r.name && !r.firstName) throw new Error('Name is missing');
      if (!email && !r.phone) throw new Error('Email or phone is missing');
      const svcId = r.service ? services.find((s: any) => s.name.toLowerCase() === r.service!.toLowerCase())?.id ?? serviceId : serviceId;

      const result = await db.transaction(async (trx) => {
        const match = await findExistingContact({ email, phoneE164, companyDomain: businessDomainFromEmail(email), firstName: name.first, lastName: name.last }, trx);
        if (match?.level === 'hard') {
          const open = await findOpenLeadForContact(match.contact.id, trx);
          if (open) {
            await logActivity({ entityType: 'lead', entityId: open.id, type: 'import_repeat', summary: `Appeared again in a bulk import${r.message ? `: ${r.message.slice(0, 150)}` : ''}` }, trx);
            return { leadId: open.id, isNew: false };
          }
        }
        let contactId: number;
        let possible: number | null = null;
        if (match?.level === 'hard') {
          contactId = match.contact.id;
          await enrichContact(trx, contactId, { phoneE164, phoneRaw: r.phone, email, designation: r.designation, city: r.city, country: r.country });
        } else {
          const companyId = await findOrCreateCompany(trx, { name: r.company, domain: r.company ? businessDomainFromEmail(email) : null });
          contactId = await createContact(trx, { firstName: name.first, lastName: name.last, email, phoneE164, phoneRaw: r.phone, companyId, designation: r.designation, city: r.city, country: r.country });
          if (match) possible = (await trx('leads').where({ contact_id: match.contact.id }).whereNull('deleted_at').orderBy('id', 'desc').first())?.id ?? null;
        }
        const contact = await trx('contacts').where({ id: contactId }).first();
        const leadId = await createLeadRecord(trx, {
          contactId, companyId: contact.company_id, sourceId, serviceId: svcId, title: r.title ?? `Imported lead - ${[name.first, name.last].filter(Boolean).join(' ')}`,
          budgetRange: r.budgetRange, possibleDuplicateOfId: possible, createdBy: job.created_by, summary: 'Lead imported from file',
        });
        if (r.message) await trx('notes').insert({ uuid: uuid(), entity_type: 'lead', entity_id: leadId, body: r.message, created_by: job.created_by, updated_by: job.created_by });
        return { leadId, isNew: true };
      });

      if (result.isNew) {
        created++;
        bus.emit('lead.created', { leadId: result.leadId, actorId: job.created_by });
        const lead = await db('leads').where({ id: result.leadId }).first();
        const picked = await pickOwner({ sourceId: lead.source_id, serviceId: lead.service_id });
        if (picked.ownerId) await assignLead(lead.id, picked.ownerId, job.created_by, { auto: true, note: picked.via });
      } else linked++;
    } catch (e: any) {
      errors.push({ row: i + 2, message: String(e?.message ?? e).slice(0, 300) }); // +2: header row + 1-based
    }
  }

  await db('import_jobs').where({ id: importId }).update({
    status: 'done', created_count: created, linked_count: linked, failed_count: errors.length,
    error_report: JSON.stringify(errors.slice(0, 500)), rows_data: null, // raw rows are not kept after processing
  });
}

export function registerImportJobs() {
  registerHandler('import.leads', async (payload) => {
    try {
      await importLeads(payload.importId);
    } catch (e) {
      await db('import_jobs').where({ id: payload.importId }).update({ status: 'failed' });
      throw e;
    }
  });
}
