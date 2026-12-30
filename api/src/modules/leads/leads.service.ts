import { db, Tx } from '../../db/knex';
import { bus } from '../../core/events';
import { logActivity } from '../../core/activity';
import { forbidden, notFound, unprocessable, badRequest } from '../../core/errors';
import { uuid, fullName, businessDomainFromEmail } from '../../core/util';
import { createFollowUp, clearPendingFollowUps, recomputeNextFollowUp } from '../work/followups.service';

/** Only this module changes leads.status. Other modules request a transition through these functions. */
export const CLOSED_STATUSES = ['Lost', 'Converted', 'Unqualified', 'Duplicate'];
export const isOpenStatus = (s: string) => !CLOSED_STATUSES.includes(s);

export const TRANSITIONS: Record<string, string[]> = {
  // Nurturing and Unqualified are no longer offered; their own rows stay so an old record can still be moved on
  New: ['Assigned', 'Duplicate', 'Lost'],
  Assigned: ['Attempted Contact', 'Contacted'],
  'Attempted Contact': ['Contacted', 'Lost'],
  Contacted: ['Qualifying', 'Lost'],
  Qualifying: ['Qualified', 'Lost'],
  Qualified: ['Lost'], // Qualified -> Converted happens only through the convert action
  Nurturing: ['Contacted', 'Lost'],
  Unqualified: [],
  Duplicate: [],
  Converted: [],
  Lost: [],
};
const NEEDS_FOLLOW_UP = ['Contacted', 'Qualifying', 'Nurturing'];

// -------------------------------------------------------------------------- booking (sales)
/** A unit was booked: the lead becomes Converted and the person a customer. Caller owns the transaction. */
export async function markLeadBooked(tx: Tx, leadId: number, actorId: number) {
  const lead = await tx('leads').where({ id: leadId }).whereNull('deleted_at').forUpdate().first();
  if (!lead) throw notFound('Lead');
  if (['Lost', 'Unqualified', 'Duplicate'].includes(lead.status)) throw unprocessable(`A ${lead.status} lead cannot be booked`, null, 'LEAD_CLOSED');
  await tx('contacts').where({ id: lead.contact_id }).update({ is_customer: 1 });
  if (lead.status === 'Converted') return lead; // a second unit for the same customer
  await tx('leads').where({ id: leadId }).update({ status: 'Converted', converted_at: new Date(), updated_by: actorId });
  await tx('lead_status_history').insert({ lead_id: leadId, from_status: lead.status, to_status: 'Converted', changed_by: actorId, reason: 'Unit booked' });
  await clearPendingFollowUps(tx, 'lead', leadId);
  return lead;
}

/** The last booking of a lead was cancelled: it goes back to Qualified so sales can continue. */
export async function reopenBookedLead(tx: Tx, leadId: number, actorId: number) {
  const lead = await tx('leads').where({ id: leadId }).forUpdate().first();
  if (!lead || lead.status !== 'Converted') return;
  await tx('leads').where({ id: leadId }).update({ status: 'Qualified', converted_at: null, updated_by: actorId });
  await tx('lead_status_history').insert({ lead_id: leadId, from_status: 'Converted', to_status: 'Qualified', changed_by: actorId, reason: 'Booking cancelled' });
  const stillCustomer = await tx('bookings').where({ contact_id: lead.contact_id, status: 'booked' }).first();
  if (!stillCustomer) await tx('contacts').where({ id: lead.contact_id }).update({ is_customer: 0 });
}

// -------------------------------------------------------------------------- create
export interface NewLead {
  contactId: number;
  companyId?: number | null;
  title: string;
  sourceId?: number | null;
  serviceId?: number | null;
  serviceIds?: number[];
  priority?: 'low' | 'medium' | 'high' | 'urgent';
  ownerId?: number | null;
  expectedValue?: number | null;
  budgetRange?: string | null;
  timeline?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  adName?: string | null;
  primaryRequirements?: string | null;
  possibleDuplicateOfId?: number | null;
  createdBy?: number | null;
  summary?: string;
}

/** Inserts the lead + its first history row + activity. Caller owns the transaction and emits lead.created. */
export async function createLeadRecord(tx: Tx, n: NewLead): Promise<number> {
  const [id] = await tx('leads').insert({
    uuid: uuid(),
    contact_id: n.contactId,
    company_id: n.companyId ?? null,
    title: n.title.slice(0, 255),
    source_id: n.sourceId ?? null,
    service_id: n.serviceId ?? n.serviceIds?.[0] ?? null,
    status: 'New',
    priority: n.priority ?? 'medium',
    owner_id: null,
    expected_value: n.expectedValue ?? null,
    budget_range: n.budgetRange ?? null,
    timeline: n.timeline ?? null,
    utm_source: n.utmSource ?? null,
    utm_medium: n.utmMedium ?? null,
    utm_campaign: n.utmCampaign ?? null,
    ad_name: n.adName?.slice(0, 190) ?? null,
    primary_requirements: n.primaryRequirements?.slice(0, 2000) ?? null,
    possible_duplicate_of_id: n.possibleDuplicateOfId ?? null,
    last_activity_at: new Date(),
    created_by: n.createdBy ?? null,
    updated_by: n.createdBy ?? null,
  });
  const serviceIds = [...new Set([...(n.serviceIds ?? []), ...(n.serviceId ? [n.serviceId] : [])])];
  if (serviceIds.length) await tx('lead_services').insert(serviceIds.map((s) => ({ lead_id: id, service_id: s })));
  await tx('lead_status_history').insert({ lead_id: id, from_status: null, to_status: 'New', changed_by: n.createdBy ?? null, reason: 'Lead created' });
  await logActivity({ entityType: 'lead', entityId: id, actorId: n.createdBy ?? null, type: 'lead_created', summary: n.summary ?? 'Lead created' }, tx);
  return id;
}

// -------------------------------------------------------------------------- assign
export async function assignLead(
  leadId: number,
  ownerId: number,
  actorId: number | null,
  opts: { auto?: boolean; note?: string } = {},
): Promise<{ previousOwnerId: number | null }> {
  const previous = await db.transaction(async (trx) => {
    const lead = await trx('leads').where({ id: leadId }).whereNull('deleted_at').forUpdate().first();
    if (!lead) throw notFound('Lead');
    if (!isOpenStatus(lead.status)) throw unprocessable(`A ${lead.status} lead cannot be assigned`, null, 'LEAD_CLOSED');
    const owner = await trx('users').where({ id: ownerId, is_active: 1 }).whereNull('deleted_at').first();
    if (!owner) throw badRequest('The selected owner is not an active user');
    if (lead.owner_id === ownerId) return lead.owner_id as number | null;

    const patch: Record<string, unknown> = { owner_id: ownerId, assigned_at: new Date(), updated_by: actorId, sla_breached_at: null };
    if (lead.status === 'New') {
      patch.status = 'Assigned';
      await trx('lead_status_history').insert({
        lead_id: leadId, from_status: 'New', to_status: 'Assigned', changed_by: actorId,
        reason: opts.auto ? 'Auto-assigned by rule' : 'Assigned',
      });
    }
    await trx('leads').where({ id: leadId }).update(patch);
    await trx('contacts').where({ id: lead.contact_id }).whereNull('owner_id').update({ owner_id: ownerId });
    // pending follow-ups follow the lead to its new owner
    await trx('follow_ups')
      .where({ entity_type: 'lead', entity_id: leadId, status: 'pending' })
      .whereNull('deleted_at')
      .update({ assigned_to: ownerId });

    const prevName = lead.owner_id ? (await trx('users').where({ id: lead.owner_id }).first())?.name : null;
    await logActivity(
      {
        entityType: 'lead', entityId: leadId, actorId, type: 'assigned',
        summary: prevName ? `Reassigned from ${prevName} to ${owner.name}` : `Assigned to ${owner.name}${opts.auto ? ' (auto)' : ''}`,
        metadata: { ownerId, previousOwnerId: lead.owner_id ?? null, auto: !!opts.auto, note: opts.note ?? null },
      },
      trx,
    );
    return lead.owner_id as number | null;
  });
  const lead = await db('leads').where({ id: leadId }).first();
  if (lead.owner_id === ownerId && previous !== ownerId) {
    bus.emit('lead.assigned', { leadId, ownerId, previousOwnerId: previous, actorId });
  }
  return { previousOwnerId: previous };
}

export async function unassignLead(leadId: number, actorId: number | null) {
  await db.transaction(async (trx) => {
    const lead = await trx('leads').where({ id: leadId }).whereNull('deleted_at').forUpdate().first();
    if (!lead) throw notFound('Lead');
    await trx('leads').where({ id: leadId }).update({ owner_id: null, assigned_at: null, updated_by: actorId });
    await logActivity({ entityType: 'lead', entityId: leadId, actorId, type: 'unassigned', summary: 'Owner removed' }, trx);
  });
}

// -------------------------------------------------------------------------- status
export interface StatusChange {
  status: string;
  reason?: string | null;
  lostReasonId?: number | null;
  nextFollowUpAt?: Date | null;
  followUpType?: 'call' | 'email' | 'meeting' | 'whatsapp' | 'site_visit';
}

export async function changeLeadStatus(
  leadId: number,
  input: StatusChange,
  actorId: number | null,
  opts: { canReopen?: boolean; system?: boolean } = {},
) {
  const { from, to } = await db.transaction(async (trx) => {
    const lead = await trx('leads').where({ id: leadId }).whereNull('deleted_at').forUpdate().first();
    if (!lead) throw notFound('Lead');
    const from: string = lead.status;
    const to = input.status;
    if (from === to) throw unprocessable(`Lead is already ${to}`, null, 'INVALID_TRANSITION');
    if (to === 'Converted') throw unprocessable('Use the convert action to convert a lead', null, 'INVALID_TRANSITION');
    if (to === 'Duplicate') throw unprocessable('Use merge to mark a lead as a duplicate', null, 'INVALID_TRANSITION');

    const reopening = from === 'Lost' || from === 'Unqualified';
    if (reopening) {
      if (!opts.canReopen) throw forbidden('Only a manager can reopen a closed lead');
      if (!['New', 'Assigned'].includes(to)) throw unprocessable('A reopened lead returns to New or Assigned', null, 'INVALID_TRANSITION');
      if (to === 'Assigned' && !lead.owner_id) throw unprocessable('Assign an owner before setting Assigned', null, 'INVALID_TRANSITION');
    } else if (!(TRANSITIONS[from] ?? []).includes(to)) {
      throw unprocessable(`A lead cannot move from ${from} to ${to}`, { allowed: TRANSITIONS[from] ?? [] }, 'INVALID_TRANSITION');
    }

    // Reasons from a managed list
    const patch: Record<string, unknown> = { status: to, updated_by: actorId };
    if (to === 'Lost' || to === 'Unqualified') {
      if (!input.lostReasonId) throw unprocessable(`A reason is required to mark a lead ${to}`, { field: 'lostReasonId' }, 'REASON_REQUIRED');
      const reason = await trx('lost_reasons').where({ id: input.lostReasonId, is_active: 1 }).whereNull('deleted_at').first();
      const expected = to === 'Lost' ? 'lead' : 'unqualified';
      if (!reason || reason.applies_to !== expected) throw badRequest(`Choose a valid ${expected} reason`, { field: 'lostReasonId' });
      patch.lost_reason_id = reason.id;
      patch.lost_note = input.reason?.slice(0, 500) ?? null;
    }
    if (reopening) {
      patch.lost_reason_id = null;
      patch.lost_note = null;
      patch.sla_breached_at = null;
    }

    // Next follow-up date rule
    if (NEEDS_FOLLOW_UP.includes(to)) {
      if (input.nextFollowUpAt) {
        if (to === 'Nurturing' && input.nextFollowUpAt.getTime() <= Date.now()) {
          throw unprocessable('Nurturing needs a future follow-up date', { field: 'nextFollowUpAt' }, 'FOLLOW_UP_REQUIRED');
        }
        await createFollowUp(trx, {
          entityType: 'lead', entityId: leadId, assignedTo: lead.owner_id ?? actorId!, dueAt: input.nextFollowUpAt,
          type: input.followUpType ?? 'call', notes: input.reason ?? null, createdBy: actorId,
        });
      } else if (to === 'Nurturing') {
        throw unprocessable('Nurturing needs a future follow-up date', { field: 'nextFollowUpAt' }, 'FOLLOW_UP_REQUIRED');
      } else {
        const pending = await trx('follow_ups').where({ entity_type: 'lead', entity_id: leadId, status: 'pending' }).whereNull('deleted_at').count({ c: '*' }).first();
        if (Number((pending as any).c) === 0) {
          throw unprocessable(`A next follow-up date is required for ${to}`, { field: 'nextFollowUpAt' }, 'FOLLOW_UP_REQUIRED');
        }
      }
    }

    if ((to === 'Attempted Contact' || to === 'Contacted') && !lead.first_response_at) patch.first_response_at = new Date();

    await trx('leads').where({ id: leadId }).update(patch);
    if (to === 'Lost' || to === 'Unqualified') await clearPendingFollowUps(trx, 'lead', leadId);

    await trx('lead_status_history').insert({
      lead_id: leadId, from_status: from, to_status: to, changed_by: actorId, reason: input.reason?.slice(0, 500) ?? null,
    });
    await logActivity(
      {
        entityType: 'lead', entityId: leadId, actorId, type: 'status_changed',
        summary: `Status changed from ${from} to ${to}${input.reason ? ` - ${input.reason}` : ''}`,
        metadata: { from, to, lostReasonId: input.lostReasonId ?? null },
      },
      trx,
    );
    return { from, to };
  });
  bus.emit('lead.status_changed', { leadId, from, to, actorId });
}

// -------------------------------------------------------------------------- convert
export interface ConvertInput {
  dealTitle?: string;
  value?: number;
  currency?: string;
  pipelineId?: number;
  expectedCloseDate?: string | null;
  companyName?: string | null;
}

/** One action: create/link company, mark the contact as a customer, create the deal, keep the lead history. */
export async function convertLead(leadId: number, input: ConvertInput, actorId: number): Promise<{ dealId: number; alreadyConverted: boolean }> {
  const out = await db.transaction(async (trx) => {
    const lead = await trx('leads').where({ id: leadId }).whereNull('deleted_at').forUpdate().first();
    if (!lead) throw notFound('Lead');
    if (lead.status === 'Converted' && lead.deal_id) return { dealId: lead.deal_id as number, alreadyConverted: true };
    if (lead.status !== 'Qualified') {
      throw unprocessable('Only a Qualified lead can be converted', { status: lead.status }, 'NOT_QUALIFIED');
    }
    const contact = await trx('contacts').where({ id: lead.contact_id }).first();

    let companyId: number | null = lead.company_id ?? contact?.company_id ?? null;
    if (!companyId && input.companyName?.trim()) {
      const name = input.companyName.trim();
      const domain = businessDomainFromEmail(contact?.email);
      const existing = await trx('companies').whereNull('deleted_at').where((b) => {
        b.whereRaw('LOWER(name) = ?', [name.toLowerCase()]);
        if (domain) b.orWhere('domain', domain);
      }).first();
      if (existing) companyId = existing.id;
      else {
        const [cid] = await trx('companies').insert({
          uuid: uuid(), name, domain, owner_id: lead.owner_id ?? actorId, created_by: actorId, updated_by: actorId,
        });
        companyId = cid;
        await logActivity({ entityType: 'company', entityId: cid, actorId, type: 'created', summary: `Company created from lead "${lead.title}"` }, trx);
      }
    }
    if (companyId && contact?.company_id !== companyId) {
      await trx('contacts').where({ id: lead.contact_id }).update({ company_id: companyId });
    }
    await trx('contacts').where({ id: lead.contact_id }).update({ is_customer: 1 });

    const pipeline = input.pipelineId
      ? await trx('pipelines').where({ id: input.pipelineId }).whereNull('deleted_at').first()
      : await trx('pipelines').where({ is_default: 1 }).whereNull('deleted_at').first();
    if (!pipeline) throw unprocessable('No pipeline is configured', null, 'NO_PIPELINE');
    const stage = await trx('pipeline_stages').where({ pipeline_id: pipeline.id, is_won: 0, is_lost: 0, is_on_hold: 0 }).orderBy('position').first();
    if (!stage) throw unprocessable('The pipeline has no open stage', null, 'NO_PIPELINE');

    const ownerId = lead.owner_id ?? actorId;
    const [dealId] = await trx('deals').insert({
      uuid: uuid(),
      lead_id: leadId,
      contact_id: lead.contact_id,
      company_id: companyId,
      pipeline_id: pipeline.id,
      stage_id: stage.id,
      service_id: lead.service_id ?? null,
      title: (input.dealTitle ?? lead.title).slice(0, 255),
      value: input.value ?? lead.expected_value ?? 0,
      currency: (input.currency ?? 'INR').toUpperCase(),
      expected_close_date: input.expectedCloseDate ?? null,
      owner_id: ownerId,
      created_by: actorId,
      updated_by: actorId,
    });
    await trx('deal_stage_history').insert({ deal_id: dealId, from_stage_id: null, to_stage_id: stage.id, changed_by: actorId });

    await trx('leads').where({ id: leadId }).update({
      status: 'Converted', converted_at: new Date(), deal_id: dealId, company_id: companyId, next_follow_up_at: null, updated_by: actorId,
    });
    await trx('lead_status_history').insert({ lead_id: leadId, from_status: 'Qualified', to_status: 'Converted', changed_by: actorId, reason: 'Converted to customer and deal' });
    await clearPendingFollowUps(trx, 'lead', leadId);

    // copy the enquiry details onto the deal so the history carries over
    const enquiry = await trx('enquiries').where({ lead_id: leadId }).whereNotNull('message').orderBy('id', 'desc').first();
    if (enquiry?.message) {
      await trx('notes').insert({
        uuid: uuid(), entity_type: 'deal', entity_id: dealId, created_by: actorId, updated_by: actorId,
        body: `Original enquiry (${new Date(enquiry.created_at).toISOString().slice(0, 10)}):\n${enquiry.message}`,
      });
    }
    await logActivity({ entityType: 'lead', entityId: leadId, actorId, type: 'converted', summary: 'Lead converted to customer and deal', metadata: { dealId, companyId } }, trx);
    await logActivity({ entityType: 'contact', entityId: lead.contact_id, actorId, type: 'became_customer', summary: `Became a customer via lead "${lead.title}"`, metadata: { dealId } }, trx);
    await logActivity({ entityType: 'deal', entityId: dealId, actorId, type: 'created', summary: `Deal created from lead "${lead.title}" in ${stage.name}`, metadata: { leadId } }, trx);
    return { dealId, alreadyConverted: false };
  });
  if (!out.alreadyConverted) bus.emit('lead.converted', { leadId, dealId: out.dealId, actorId });
  return out;
}

// -------------------------------------------------------------------------- merge
/** Merge `sourceId` into `targetId`: the enquiries, notes and follow-ups move to the original lead. */
export async function mergeLeads(sourceId: number, targetId: number, actorId: number) {
  if (sourceId === targetId) throw badRequest('Choose a different lead to merge into');
  await db.transaction(async (trx) => {
    const [a, b] = sourceId < targetId ? [sourceId, targetId] : [targetId, sourceId];
    await trx('leads').whereIn('id', [a, b]).forUpdate().select('id'); // lock in id order, avoids deadlocks
    const source = await trx('leads').where({ id: sourceId }).whereNull('deleted_at').first();
    const target = await trx('leads').where({ id: targetId }).whereNull('deleted_at').first();
    if (!source || !target) throw notFound('Lead');
    if (source.status === 'Converted' || target.status === 'Converted') throw unprocessable('Converted leads cannot be merged', null, 'LEAD_CLOSED');
    if (source.status === 'Duplicate' || target.status === 'Duplicate') throw unprocessable('Lead is already merged', null, 'LEAD_CLOSED');

    await trx('enquiries').where({ lead_id: sourceId }).update({ lead_id: targetId, contact_id: target.contact_id });
    await trx('notes').where({ entity_type: 'lead', entity_id: sourceId }).update({ entity_id: targetId });
    await trx('attachments').where({ entity_type: 'lead', entity_id: sourceId }).update({ entity_id: targetId });
    await trx('follow_ups').where({ entity_type: 'lead', entity_id: sourceId, status: 'pending' }).whereNull('deleted_at').update({ entity_id: targetId });
    await recomputeNextFollowUp(trx, 'lead', targetId);

    if (source.contact_id !== target.contact_id) {
      const sc = await trx('contacts').where({ id: source.contact_id }).first();
      const tc = await trx('contacts').where({ id: target.contact_id }).first();
      const fill: Record<string, unknown> = {};
      if (!tc.phone_e164 && sc?.phone_e164) { fill.phone_e164 = sc.phone_e164; fill.phone_raw = sc.phone_raw; }
      if (!tc.email && sc?.email) fill.email = sc.email;
      if (Object.keys(fill).length) await trx('contacts').where({ id: tc.id }).update(fill);
      const others = await trx('leads').where({ contact_id: source.contact_id }).whereNot({ id: sourceId }).whereNull('deleted_at').count({ c: '*' }).first();
      const deals = await trx('deals').where({ contact_id: source.contact_id }).whereNull('deleted_at').count({ c: '*' }).first();
      if (Number((others as any).c) === 0 && Number((deals as any).c) === 0) {
        await trx('contacts').where({ id: source.contact_id }).update({ deleted_at: new Date() });
      }
    }

    await trx('leads').where({ id: sourceId }).update({
      status: 'Duplicate', duplicate_of_id: targetId, possible_duplicate_of_id: null, next_follow_up_at: null, updated_by: actorId,
    });
    await trx('leads').where({ id: targetId }).update({ possible_duplicate_of_id: null });
    await trx('lead_status_history').insert({ lead_id: sourceId, from_status: source.status, to_status: 'Duplicate', changed_by: actorId, reason: `Merged into lead #${targetId}` });
    await logActivity({ entityType: 'lead', entityId: sourceId, actorId, type: 'merged', summary: `Merged into "${target.title}"`, metadata: { targetId } }, trx);
    await logActivity({ entityType: 'lead', entityId: targetId, actorId, type: 'merge_received', summary: `Duplicate lead "${source.title}" merged into this lead`, metadata: { sourceId } }, trx);
  });
}

export const contactDisplayName = fullName;
