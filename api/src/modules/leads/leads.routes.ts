import { Router, Request } from 'express';
import { z } from 'zod';
import ExcelJS from 'exceljs';
import { db } from '../../db/knex';
import {
  asyncHandler, getAuth, requirePerm, parse, pageParams, paginate, applySort, scopeUserIds, applyScope, has, qList, AuthCtx,
} from '../../core/context';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../core/errors';
import { toE164, normalizeEmail, likeEscape, businessDomainFromEmail, uuid, toDate, toJson } from '../../core/util';
import { audit } from '../../core/audit';
import { logActivity } from '../../core/activity';
import { bus } from '../../core/events';
import { enqueue } from '../../core/jobs';
import { getEntityScoped, maskValues } from '../../core/access';
import { getSetting } from '../../core/settings';
import { toDb } from '../../core/case';
import {
  createLeadRecord, assignLead, unassignLead, changeLeadStatus, convertLead, mergeLeads, TRANSITIONS,
} from './leads.service';
import { findExistingContact, findOrCreateCompany, createContact, findOpenLeadForContact, enrichContact } from '../customers/customers.service';
import { getTimeline, typesFilter } from '../work/timeline';
import { pickOwner } from '../automation/assignment.service';
import { LEAD_STATUSES } from '../../core/permissions';

export const leadsRouter = Router();

// ------------------------------------------------------------------ list
const LIST_COLS = [
  'l.id', 'l.uuid', 'l.title', 'l.status', 'l.priority', 'l.score', 'l.owner_id', 'o.name as owner_name',
  'l.source_id', 'src.name as source_name', 'l.service_id', 'sv.name as service_name', 'l.contact_id',
  'c.first_name', 'c.last_name', 'c.email', 'c.phone_e164', 'c.phone_raw', 'l.company_id', 'co.name as company_name',
  'l.next_follow_up_at', 'l.last_activity_at', 'l.first_response_at', 'l.expected_value', 'l.utm_source', 'l.utm_medium', 'l.utm_campaign',
  'l.sla_breached_at', 'l.possible_duplicate_of_id', 'l.deal_id', 'l.created_at',
  'c.alternate_number', 'c.location', 'c.city', 'l.ad_name', 'l.primary_requirements', 'src.main_source', 'src.type as source_type',
];

export function baseLeadQuery() {
  return db('leads as l')
    .join('contacts as c', 'c.id', 'l.contact_id')
    .leftJoin('companies as co', 'co.id', 'l.company_id')
    .leftJoin('users as o', 'o.id', 'l.owner_id')
    .leftJoin('lead_sources as src', 'src.id', 'l.source_id')
    .leftJoin('services as sv', 'sv.id', 'l.service_id')
    .whereNull('l.deleted_at');
}

/** Midnight-to-midnight in the caller's timezone, given their UTC offset in minutes (JS getTimezoneOffset sign). */
function dayRange(tzOffsetMinutes: number): [Date, Date] {
  const nowLocal = new Date(Date.now() - tzOffsetMinutes * 60_000);
  const startLocal = Date.UTC(nowLocal.getUTCFullYear(), nowLocal.getUTCMonth(), nowLocal.getUTCDate());
  const start = new Date(startLocal + tzOffsetMinutes * 60_000);
  return [start, new Date(start.getTime() + 86_400_000)];
}

export async function applyLeadFilters(qb: ReturnType<typeof baseLeadQuery>, req: { query: Record<string, any> }, auth: AuthCtx) {
  const ids = await scopeUserIds(auth, 'leads:view');
  applyScope(qb, ids, 'l.owner_id', has(auth, 'leads:queue'));

  const status = qList(req.query.status);
  if (status.length) qb.whereIn('l.status', status);
  else if (req.query.open === 'true') qb.whereNotIn('l.status', ['Lost', 'Converted', 'Unqualified', 'Duplicate']);

  const owner = qList(req.query.owner);
  if (owner.length) {
    const wantNull = owner.includes('unassigned');
    const real = owner.map((o) => (o === 'me' ? auth.userId : Number(o))).filter((n) => Number.isFinite(n));
    qb.where((b) => {
      if (real.length) b.whereIn('l.owner_id', real);
      if (wantNull) b.orWhereNull('l.owner_id');
    });
  }
  // leads held by anyone who has one of these roles
  const roleIds = qList(req.query.role).map(Number).filter(Number.isFinite);
  if (roleIds.length) qb.whereIn('l.owner_id', db('users').select('id').whereIn('role_id', roleIds).whereNull('deleted_at'));
  const src = qList(req.query.source).map(Number).filter(Number.isFinite);
  if (src.length) qb.whereIn('l.source_id', src);
  const svc = qList(req.query.service).map(Number).filter(Number.isFinite);
  if (svc.length) qb.whereIn('l.service_id', svc);
  const pr = qList(req.query.priority);
  if (pr.length) qb.whereIn('l.priority', pr);
  if (req.query.campaign) qb.where('l.utm_campaign', String(req.query.campaign));
  const main = qList(req.query.mainSource);
  if (main.length) qb.whereIn('src.main_source', main);
  if (req.query.from) qb.where('l.created_at', '>=', new Date(String(req.query.from)));
  if (req.query.to) qb.where('l.created_at', '<=', new Date(String(req.query.to)));
  const tag = Number(req.query.tag);
  if (tag) qb.whereIn('l.id', db('taggables').select('entity_id').where({ tag_id: tag, entity_type: 'lead' }));
  if (req.query.slaBreached === 'true') qb.whereNotNull('l.sla_breached_at');
  if (req.query.possibleDuplicate === 'true') qb.whereNotNull('l.possible_duplicate_of_id');

  const due = String(req.query.followUpDue ?? '');
  if (due) {
    const [start, end] = dayRange(Number(req.query.tzOffset ?? 0) || 0);
    qb.whereNotNull('l.next_follow_up_at').whereNotIn('l.status', ['Lost', 'Converted', 'Unqualified', 'Duplicate']);
    if (due === 'overdue') qb.where('l.next_follow_up_at', '<', new Date());
    else if (due === 'today') qb.where('l.next_follow_up_at', '>=', start).where('l.next_follow_up_at', '<', end);
    else if (due === 'tomorrow') qb.where('l.next_follow_up_at', '>=', end).where('l.next_follow_up_at', '<', new Date(end.getTime() + 86_400_000));
    else if (due === 'upcoming') qb.where('l.next_follow_up_at', '>=', end);
  }
  if (req.query.noFollowUp === 'true') qb.whereNull('l.next_follow_up_at').whereNotIn('l.status', ['Lost', 'Converted', 'Unqualified', 'Duplicate']);

  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (q) {
    const like = `%${likeEscape(q)}%`;
    qb.where((b) =>
      b.where('l.title', 'like', like).orWhere('c.first_name', 'like', like).orWhere('c.last_name', 'like', like)
        .orWhere('c.email', 'like', like).orWhere('c.phone_e164', 'like', like).orWhere('c.phone_raw', 'like', like)
        .orWhere('co.name', 'like', like).orWhere('c.alternate_number', 'like', like)
        .orWhereRaw("CONCAT(c.first_name, ' ', COALESCE(c.last_name, '')) LIKE ?", [like]),
    );
  }
}

const SORTS = {
  created_at: 'l.created_at', title: 'l.title', status: 'l.status', priority: 'l.priority', score: 'l.score',
  next_follow_up_at: 'l.next_follow_up_at', last_activity_at: 'l.last_activity_at', expected_value: 'l.expected_value',
  owner: 'o.name', source: 'src.name', project: 'sv.name', mobile: 'c.phone_e164', name: 'c.first_name',
};

/** Role names for the Roles filter (anyone who can see leads may use it, without the Users rights). */
leadsRouter.get(
  '/leads/roles',
  requirePerm('leads:view'),
  asyncHandler(async (_req, res) => {
    res.json({ data: await db('roles').orderBy('id').select('id', 'name') });
  }),
);

/** Counts for the All / Fresh Leads / Not Interested tabs, honouring every filter except status. */
leadsRouter.get(
  '/leads/counts',
  requirePerm('leads:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const qb = baseLeadQuery().groupBy('l.status').select('l.status').count({ c: '*' });
    await applyLeadFilters(qb as any, { query: { ...req.query, status: undefined, open: undefined } }, auth);
    const rows = await qb;
    const by: Record<string, number> = Object.fromEntries(rows.map((r: any) => [r.status, Number(r.c)]));
    const sum = (...s: string[]) => s.reduce((a, k) => a + (by[k] ?? 0), 0);
    res.json({
      data: {
        all: Object.values(by).reduce((a, b) => a + b, 0),
        fresh: sum('New', 'Assigned'),
        notInterested: sum('Lost', 'Unqualified'),
        byStatus: by,
      },
    });
  }),
);

leadsRouter.get(
  '/leads',
  requirePerm('leads:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const p = pageParams(req);
    const qb = baseLeadQuery().select(LIST_COLS);
    await applyLeadFilters(qb, req, auth);
    applySort(qb, p.sort, SORTS, ['l.id', 'desc']);
    const out = await paginate(qb, p, (r) => maskValues(auth, r));
    // attach tags in one query
    const ids = out.data.map((r) => r.id);
    if (ids.length) {
      const tagRows = await db('taggables as tg').join('tags as t', 't.id', 'tg.tag_id').where('tg.entity_type', 'lead').whereIn('tg.entity_id', ids).whereNull('t.deleted_at').select('tg.entity_id', 't.id', 't.name', 't.color');
      for (const r of out.data) r.tags = tagRows.filter((t: any) => t.entity_id === r.id).map((t: any) => ({ id: t.id, name: t.name, color: t.color }));
    }
    res.json(out);
  }),
);

// ------------------------------------------------------------------ export (xlsx | csv)
leadsRouter.get(
  '/leads/export',
  requirePerm('leads:export'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const format = req.query.format === 'csv' ? 'csv' : 'xlsx';
    const qb = baseLeadQuery().select(LIST_COLS).limit(20_000);
    await applyLeadFilters(qb, req, auth);
    qb.orderBy('l.id', 'desc');
    const rows = (await qb).map((r: any) => maskValues(auth, r));

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Leads');
    const showValue = has(auth, 'deals:value');
    ws.columns = [
      { header: 'ID', key: 'id', width: 8 }, { header: 'Title', key: 'title', width: 36 }, { header: 'Name', key: 'name', width: 24 },
      { header: 'Email', key: 'email', width: 28 }, { header: 'Phone', key: 'phone', width: 18 }, { header: 'Company', key: 'company', width: 24 },
      { header: 'Status', key: 'status', width: 16 }, { header: 'Priority', key: 'priority', width: 10 }, { header: 'Sales person', key: 'owner', width: 20 },
      { header: 'Source', key: 'source', width: 16 }, { header: 'Service', key: 'service', width: 18 }, { header: 'Campaign', key: 'campaign', width: 20 },
      ...(showValue ? [{ header: 'Expected value', key: 'value', width: 14 }] : []),
      { header: 'Next follow-up', key: 'next', width: 20 }, { header: 'Created', key: 'created', width: 20 },
    ];
    for (const r of rows) {
      ws.addRow({
        id: r.id, title: r.title, name: [r.first_name, r.last_name].filter(Boolean).join(' '), email: r.email, phone: r.phone_e164 ?? r.phone_raw,
        company: r.company_name, status: r.status, priority: r.priority, owner: r.owner_name, source: r.source_name, service: r.service_name,
        campaign: r.utm_campaign, value: r.expected_value, next: r.next_follow_up_at ? new Date(r.next_follow_up_at).toISOString() : '',
        created: new Date(r.created_at).toISOString(),
      });
    }
    ws.getRow(1).font = { bold: true };
    await audit(auth, 'leads.export', 'lead', null, null, { count: rows.length, format });
    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="leads.csv"');
      await wb.csv.write(res);
      return res.end();
    }
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="leads.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  }),
);

// ------------------------------------------------------------------ duplicates (soft matches for review)
leadsRouter.get(
  '/leads/duplicates',
  requirePerm('leads:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const p = pageParams(req);
    const qb = baseLeadQuery()
      .join('leads as orig', 'orig.id', 'l.possible_duplicate_of_id')
      .join('contacts as oc', 'oc.id', 'orig.contact_id')
      .whereNotNull('l.possible_duplicate_of_id')
      .whereNotIn('l.status', ['Duplicate', 'Converted'])
      .select(...LIST_COLS, 'orig.title as original_title', 'orig.status as original_status', 'oc.first_name as original_first_name', 'oc.last_name as original_last_name', 'oc.email as original_email', 'oc.phone_e164 as original_phone');
    applyScope(qb, await scopeUserIds(auth, 'leads:view'), 'l.owner_id', has(auth, 'leads:queue'));
    qb.orderBy('l.id', 'desc');
    res.json(await paginate(qb, p));
  }),
);

leadsRouter.post(
  '/leads/:id/dismiss-duplicate',
  requirePerm('leads:update'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const lead = await getEntityScoped(auth, 'lead', req.params.id, 'leads:update');
    await db('leads').where({ id: lead.id }).update({ possible_duplicate_of_id: null });
    await logActivity({ entityType: 'lead', entityId: lead.id, actorId: auth.userId, type: 'duplicate_dismissed', summary: 'Possible duplicate dismissed - not the same person' });
    res.json({ data: { ok: true } });
  }),
);

/** Live duplicate warning while typing an email or phone in the Add lead form. */
leadsRouter.get(
  '/leads/check-duplicate',
  requirePerm('leads:create'),
  asyncHandler(async (req, res) => {
    const email = normalizeEmail(String(req.query.email ?? ''));
    const settings = await getSetting<{ defaultCountry: string }>('leads');
    const phone = toE164(String(req.query.phone ?? ''), String(req.query.country ?? settings.defaultCountry));
    if (!email && !phone) return res.json({ data: { duplicate: false } });
    const match = await findExistingContact({ email, phoneE164: phone });
    if (!match) return res.json({ data: { duplicate: false } });
    const open = await findOpenLeadForContact(match.contact.id);
    res.json({
      data: {
        duplicate: true, by: match.by, level: match.level,
        contact: { id: match.contact.id, name: [match.contact.first_name, match.contact.last_name].filter(Boolean).join(' '), email: match.contact.email },
        // never reveal records outside the caller's scope
        openLeadId: open && (await canSeeLead(getAuth(req), open.id)) ? open.id : null,
        openLeadExists: !!open,
      },
    });
  }),
);

async function canSeeLead(auth: AuthCtx, id: number) {
  try {
    await getEntityScoped(auth, 'lead', id);
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ create (manual lead: phone, walk-in, referral)
const createLead = z.object({
  contactId: z.number().int().positive().optional(),
  firstName: z.string().trim().min(1).max(120).optional(),
  lastName: z.string().trim().max(120).optional(),
  email: z.string().trim().email().max(190).optional().or(z.literal('')),
  phone: z.string().trim().max(40).optional().or(z.literal('')),
  countryCode: z.string().length(2).optional(),
  companyName: z.string().trim().max(190).optional(),
  designation: z.string().trim().max(120).optional(),
  alternateNumber: z.string().trim().max(40).optional().or(z.literal('')),
  secondContactName: z.string().trim().max(120).optional().or(z.literal('')),
  secondContactNumber: z.string().trim().max(40).optional().or(z.literal('')),
  location: z.string().trim().max(255).optional().or(z.literal('')),
  city: z.string().trim().max(120).optional().or(z.literal('')),
  primaryRequirements: z.string().trim().max(2000).optional().or(z.literal('')),
  campaignName: z.string().trim().max(190).optional().or(z.literal('')),
  adName: z.string().trim().max(190).optional().or(z.literal('')),
  title: z.string().trim().max(255).optional(),
  sourceId: z.number().int().positive(),
  serviceId: z.number().int().positive().nullable().optional(),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
  expectedValue: z.number().nonnegative().nullable().optional(),
  budgetRange: z.string().trim().max(80).optional(),
  timeline: z.string().trim().max(80).optional(),
  message: z.string().trim().max(5000).optional(),
  ownerId: z.number().int().positive().nullable().optional(),
  allowDuplicate: z.boolean().optional(),
});

leadsRouter.post(
  '/leads',
  requirePerm('leads:create'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(createLead, req.body);
    const email = normalizeEmail(b.email);
    if (!b.contactId && !b.firstName) throw badRequest('Name is required', [{ path: 'firstName', message: 'Name is required' }], 'VALIDATION_ERROR');
    if (!b.contactId && !email && !b.phone) throw badRequest('Email or phone is required', [{ path: 'email', message: 'Email or phone is required' }], 'VALIDATION_ERROR');
    if (b.ownerId && b.ownerId !== auth.userId && !has(auth, 'leads:assign')) throw forbidden('You cannot assign leads to other users');
    if (!(await db('lead_sources').where({ id: b.sourceId, is_active: 1 }).whereNull('deleted_at').first())) throw badRequest('Unknown source', { field: 'sourceId' });

    const settings = await getSetting<{ defaultCountry: string }>('leads');
    const phoneE164 = toE164(b.phone, b.countryCode ?? settings.defaultCountry);

    // Duplicate rule: never create a second open lead for the same person.
    let contactId = b.contactId ?? null;
    let possibleDup: number | null = null;
    if (!contactId) {
      const match = await findExistingContact({ email, phoneE164, companyDomain: businessDomainFromEmail(email), firstName: b.firstName, lastName: b.lastName });
      if (match?.level === 'hard') {
        const open = await findOpenLeadForContact(match.contact.id);
        if (open && !b.allowDuplicate) {
          throw conflict('A lead for this person is already open', {
            leadId: (await canSeeLead(auth, open.id)) ? open.id : null, contactId: match.contact.id, by: match.by,
          }, 'DUPLICATE_LEAD');
        }
        contactId = match.contact.id;
      } else if (match?.level === 'soft') {
        const prior = await db('leads').where({ contact_id: match.contact.id }).whereNull('deleted_at').orderBy('id', 'desc').first();
        possibleDup = prior?.id ?? null;
      }
    } else if (!(await db('contacts').where({ id: contactId }).whereNull('deleted_at').first())) throw notFound('Contact');

    const leadId = await db.transaction(async (trx) => {
      if (!contactId) {
        const companyId = await findOrCreateCompany(trx, { name: b.companyName, domain: businessDomainFromEmail(email), ownerId: null, createdBy: auth.userId });
        contactId = await createContact(trx, {
          firstName: b.firstName!, lastName: b.lastName, email, phoneE164, phoneRaw: b.phone || null, companyId, designation: b.designation, createdBy: auth.userId,
          alternateNumber: b.alternateNumber || null, secondContactName: b.secondContactName || null, secondContactNumber: b.secondContactNumber || null,
          location: b.location || null, city: b.city || null,
        });
      } else {
        await enrichContact(trx, contactId, { phoneE164, phoneRaw: b.phone, email, alternateNumber: b.alternateNumber, location: b.location, city: b.city });
      }
      const contact = await trx('contacts').where({ id: contactId }).first();
      const src = await trx('lead_sources').where({ id: b.sourceId }).first();
      const svc = b.serviceId ? await trx('services').where({ id: b.serviceId }).first() : null;
      const id = await createLeadRecord(trx, {
        contactId: contactId!, companyId: contact.company_id, sourceId: b.sourceId, serviceId: b.serviceId ?? null,
        title: b.title ?? `${svc?.name ?? 'Enquiry'} - ${[contact.first_name, contact.last_name].filter(Boolean).join(' ')}`,
        priority: b.priority, expectedValue: b.expectedValue ?? null, budgetRange: b.budgetRange ?? null, timeline: b.timeline ?? null,
        utmCampaign: b.campaignName || null, adName: b.adName || null, primaryRequirements: b.primaryRequirements || b.message || null,
        possibleDuplicateOfId: possibleDup, createdBy: auth.userId, summary: `Lead added manually (${src.name})`,
      });
      if (b.message) {
        await trx('notes').insert({ uuid: uuid(), entity_type: 'lead', entity_id: id, body: b.message, created_by: auth.userId, updated_by: auth.userId });
      }
      return id;
    });
    bus.emit('lead.created', { leadId, actorId: auth.userId });

    // Owner: explicit choice, else the creator when they work leads themselves, else the assignment rules.
    if (b.ownerId) await assignLead(leadId, b.ownerId, auth.userId);
    else {
      const me = await db('users').where({ id: auth.userId }).first();
      if (me?.receives_leads) await assignLead(leadId, auth.userId, auth.userId);
      else {
        const picked = await pickOwner({ sourceId: b.sourceId, serviceId: b.serviceId });
        if (picked.ownerId) await assignLead(leadId, picked.ownerId, auth.userId, { auto: true, note: picked.via });
        else bus.emit('lead.unassigned', { leadId });
      }
    }
    await audit(auth, 'lead.create', 'lead', leadId);
    const created = await baseLeadQuery().select(LIST_COLS).where('l.id', leadId).first();
    res.status(201).json({ data: maskValues(auth, created) });
  }),
);

// ------------------------------------------------------------------ bulk
leadsRouter.post(
  '/leads/bulk',
  requirePerm('leads:update', 'leads:assign', 'leads:delete', 'leads:status'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(
      z.object({
        ids: z.array(z.number().int().positive()).min(1).max(500),
        action: z.enum(['assign', 'status', 'tag', 'untag', 'priority', 'delete']),
        ownerId: z.number().int().positive().optional(),
        status: z.string().optional(),
        lostReasonId: z.number().int().positive().optional(),
        nextFollowUpAt: z.string().optional(),
        tagId: z.number().int().positive().optional(),
        priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
      }),
      req.body,
    );
    const permFor = { assign: 'leads:assign', status: 'leads:status', tag: 'leads:update', untag: 'leads:update', priority: 'leads:update', delete: 'leads:delete' }[b.action];
    if (!has(auth, permFor)) throw forbidden();
    if (b.action === 'assign' && !b.ownerId) throw badRequest('ownerId is required');
    if (b.action === 'status' && !b.status) throw badRequest('status is required');
    if ((b.action === 'tag' || b.action === 'untag') && !b.tagId) throw badRequest('tagId is required');
    if (b.action === 'priority' && !b.priority) throw badRequest('priority is required');

    const results: Array<{ id: number; ok: boolean; error?: string }> = [];
    for (const id of b.ids) {
      try {
        const lead = await getEntityScoped(auth, 'lead', id, permFor);
        if (b.action === 'assign') await assignLead(lead.id, b.ownerId!, auth.userId);
        else if (b.action === 'status') {
          await changeLeadStatus(lead.id, { status: b.status!, lostReasonId: b.lostReasonId, nextFollowUpAt: toDate(b.nextFollowUpAt) }, auth.userId, { canReopen: has(auth, 'leads:reopen') });
        } else if (b.action === 'tag') {
          await db('taggables').insert({ tag_id: b.tagId!, entity_type: 'lead', entity_id: lead.id }).catch((e: any) => { if (e?.code !== 'ER_DUP_ENTRY') throw e; });
        } else if (b.action === 'untag') await db('taggables').where({ tag_id: b.tagId!, entity_type: 'lead', entity_id: lead.id }).del();
        else if (b.action === 'priority') await db('leads').where({ id: lead.id }).update({ priority: b.priority!, updated_by: auth.userId });
        else if (b.action === 'delete') await db('leads').where({ id: lead.id }).update({ deleted_at: new Date(), updated_by: auth.userId });
        results.push({ id, ok: true });
      } catch (e: any) {
        results.push({ id, ok: false, error: e?.message ?? 'Failed' });
      }
    }
    await audit(auth, `leads.bulk_${b.action}`, 'lead', null, null, { ids: b.ids, ok: results.filter((r) => r.ok).length });
    res.json({ data: { results, succeeded: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length } });
  }),
);

// ------------------------------------------------------------------ import (rows parsed in the browser, mapped, processed as a job)
leadsRouter.post(
  '/leads/import',
  requirePerm('leads:import'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(
      z.object({
        mapping: z.record(z.string()), // column header -> field
        rows: z.array(z.record(z.any())).min(1).max(5000),
        sourceId: z.number().int().positive(),
        serviceId: z.number().int().positive().nullable().optional(),
      }),
      req.body,
    );
    const fields = new Set(Object.values(b.mapping));
    if (!fields.has('name') && !fields.has('firstName')) throw badRequest('Map a column to Name');
    if (!fields.has('email') && !fields.has('phone')) throw badRequest('Map a column to Email or Phone');
    const jobUuid = uuid();
    const [id] = await db('import_jobs').insert({
      uuid: jobUuid, type: 'leads', status: 'pending', mapping: toJson({ ...b.mapping, __sourceId: b.sourceId, __serviceId: b.serviceId ?? null }),
      rows_data: JSON.stringify(b.rows), total_rows: b.rows.length, created_by: auth.userId,
    });
    await enqueue('import.leads', { importId: id });
    await audit(auth, 'leads.import', 'import_job', id, null, { rows: b.rows.length });
    res.status(202).json({ data: { id: jobUuid, status: 'pending', totalRows: b.rows.length } });
  }),
);

leadsRouter.get(
  '/import-jobs/:uuid',
  requirePerm('leads:import'),
  asyncHandler(async (req, res) => {
    const j = await db('import_jobs').where({ uuid: req.params.uuid }).first();
    if (!j) throw notFound('Import');
    const { rows_data: _r, mapping: _m, ...rest } = j;
    void _r; void _m;
    res.json({ data: rest });
  }),
);

// ------------------------------------------------------------------ detail & update
async function leadDetail(auth: AuthCtx, id: number | string) {
  const lead = await getEntityScoped(auth, 'lead', id);
  const row: any = await baseLeadQuery()
    .select(...LIST_COLS, 'l.budget_range', 'l.timeline', 'l.lost_reason_id', 'l.lost_note', 'lr.name as lost_reason_name', 'l.assigned_at', 'l.converted_at', 'l.duplicate_of_id', 'c.designation', 'c.country', 'c.consent_at', 'c.second_contact_name', 'c.second_contact_number', 'c.email_opt_out', 'co.domain as company_domain', 'co.website as company_website', 'cr.name as originally_created_by')
    .leftJoin('lost_reasons as lr', 'lr.id', 'l.lost_reason_id')
    .leftJoin('users as cr', 'cr.id', 'l.created_by')
    .where('l.id', lead.id)
    .first();
  const [counts, tags, services, enquiry, callCount, reEngaged] = await Promise.all([
    Promise.all([
      db('notes').where({ entity_type: 'lead', entity_id: lead.id }).whereNull('deleted_at').count({ c: '*' }).first(),
      db('follow_ups').where({ entity_type: 'lead', entity_id: lead.id, status: 'pending' }).whereNull('deleted_at').count({ c: '*' }).first(),
      db('enquiries').where({ lead_id: lead.id }).count({ c: '*' }).first(),
      db('attachments').where({ entity_type: 'lead', entity_id: lead.id }).whereNull('deleted_at').count({ c: '*' }).first(),
    ]),
    db('taggables as tg').join('tags as t', 't.id', 'tg.tag_id').where({ 'tg.entity_type': 'lead', 'tg.entity_id': lead.id }).whereNull('t.deleted_at').select('t.id', 't.name', 't.color'),
    db('lead_services as ls').join('services as s', 's.id', 'ls.service_id').where('ls.lead_id', lead.id).select('s.id', 's.name'),
    db('enquiries').where({ lead_id: lead.id }).orderBy('id', 'asc').first(),
    db('communications').where({ entity_type: 'lead', entity_id: lead.id, channel: 'call' }).whereNull('deleted_at').count({ c: '*' }).first(),
    db('enquiries').where({ lead_id: lead.id, is_repeat: 1 }).count({ c: '*' }).first(),
  ]);
  return {
    ...maskValues(auth, row),
    counts: { notes: Number((counts[0] as any).c), pendingFollowUps: Number((counts[1] as any).c), enquiries: Number((counts[2] as any).c), attachments: Number((counts[3] as any).c) },
    tags, services,
    timesOfCall: Number((callCount as any).c), reEngagementCount: Number((reEngaged as any).c),
    firstEnquiry: enquiry ? { id: enquiry.id, landingPage: enquiry.landing_page, referrer: enquiry.referrer, pageUrl: enquiry.page_url, utmTerm: enquiry.utm_term, utmContent: enquiry.utm_content, gclid: enquiry.gclid, fbclid: enquiry.fbclid, device: enquiry.device_type } : null,
    allowedTransitions: TRANSITIONS[row.status] ?? [],
  };
}

leadsRouter.get(
  '/leads/:id',
  requirePerm('leads:view'),
  asyncHandler(async (req, res) => {
    res.json({ data: await leadDetail(getAuth(req), req.params.id) });
  }),
);

const updateLead = z.object({
  title: z.string().trim().min(1).max(255).optional(),
  sourceId: z.number().int().positive().optional(),
  serviceId: z.number().int().positive().nullable().optional(),
  serviceIds: z.array(z.number().int().positive()).optional(),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
  score: z.number().int().min(0).max(100).optional(),
  expectedValue: z.number().nonnegative().nullable().optional(),
  budgetRange: z.string().trim().max(80).nullable().optional(),
  timeline: z.string().trim().max(80).nullable().optional(),
  companyId: z.number().int().positive().nullable().optional(),
  primaryRequirements: z.string().trim().max(2000).nullable().optional(),
  adName: z.string().trim().max(190).nullable().optional(),
  utmCampaign: z.string().trim().max(190).nullable().optional(),
});

leadsRouter.patch(
  '/leads/:id',
  requirePerm('leads:update'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const lead = await getEntityScoped(auth, 'lead', req.params.id, 'leads:update');
    if (lead.status === 'Converted' || lead.status === 'Duplicate') throw unprocessable(`A ${lead.status} lead is read-only`, null, 'LEAD_CLOSED');
    const { serviceIds, ...b } = parse(updateLead, req.body);
    const patch = { ...toDb(b), updated_by: auth.userId };
    if (b.expectedValue !== undefined && !has(auth, 'deals:value')) delete (patch as any).expected_value;
    await db.transaction(async (trx) => {
      await trx('leads').where({ id: lead.id }).update(patch);
      if (serviceIds) {
        await trx('lead_services').where({ lead_id: lead.id }).del();
        if (serviceIds.length) await trx('lead_services').insert(serviceIds.map((s) => ({ lead_id: lead.id, service_id: s })));
        if (b.serviceId === undefined) await trx('leads').where({ id: lead.id }).update({ service_id: serviceIds[0] ?? null });
      }
      const changed = Object.keys(b).filter((k) => (b as any)[k] !== undefined);
      if (changed.length) await logActivity({ entityType: 'lead', entityId: lead.id, actorId: auth.userId, type: 'updated', summary: `Updated ${changed.join(', ')}`, metadata: { changes: changed } }, trx);
    });
    await audit(auth, 'lead.update', 'lead', lead.id, lead, patch);
    res.json({ data: await leadDetail(auth, lead.id) });
  }),
);

// ------------------------------------------------------------------ workflow actions
leadsRouter.post(
  '/leads/:id/status',
  requirePerm('leads:status'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(
      z.object({
        status: z.enum(LEAD_STATUSES),
        reason: z.string().trim().max(500).nullable().optional(),
        lostReasonId: z.number().int().positive().nullable().optional(),
        nextFollowUpAt: z.string().datetime({ offset: true }).nullable().optional(),
        followUpType: z.enum(['call', 'email', 'meeting', 'whatsapp', 'site_visit']).optional(),
      }),
      req.body,
    );
    const lead = await getEntityScoped(auth, 'lead', req.params.id, 'leads:status');
    if (!lead.owner_id && !has(auth, 'leads:assign')) throw unprocessable('Assign the lead to an owner before working it', null, 'NOT_ASSIGNED');
    await changeLeadStatus(lead.id, { ...b, nextFollowUpAt: toDate(b.nextFollowUpAt) }, auth.userId, { canReopen: has(auth, 'leads:reopen') });
    await audit(auth, 'lead.status', 'lead', lead.id, { status: lead.status }, { status: b.status, reason: b.reason });
    res.json({ data: await leadDetail(auth, lead.id) });
  }),
);

leadsRouter.post(
  '/leads/:id/assign',
  requirePerm('leads:assign'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(z.object({ ownerId: z.number().int().positive().nullable(), note: z.string().max(255).optional() }), req.body);
    const lead = await getEntityScoped(auth, 'lead', req.params.id, 'leads:assign');
    if (b.ownerId === null) await unassignLead(lead.id, auth.userId);
    else {
      // managers can only hand leads to people inside their own scope
      const ids = await scopeUserIds(auth, 'leads:assign');
      if (ids !== null && !ids.includes(b.ownerId)) throw forbidden('You can only assign leads within your team');
      await assignLead(lead.id, b.ownerId, auth.userId, { note: b.note });
    }
    await audit(auth, 'lead.assign', 'lead', lead.id, { ownerId: lead.owner_id }, { ownerId: b.ownerId });
    res.json({ data: await leadDetail(auth, lead.id) });
  }),
);

leadsRouter.post(
  '/leads/:id/convert',
  requirePerm('leads:convert'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(
      z.object({
        dealTitle: z.string().trim().max(255).optional(),
        value: z.number().nonnegative().optional(),
        currency: z.string().length(3).optional(),
        pipelineId: z.number().int().positive().optional(),
        expectedCloseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
        companyName: z.string().trim().max(190).nullable().optional(),
      }),
      req.body ?? {},
    );
    const lead = await getEntityScoped(auth, 'lead', req.params.id, 'leads:convert');
    const out = await convertLead(lead.id, b, auth.userId); // idempotent: converting twice returns the same deal
    await audit(auth, 'lead.convert', 'lead', lead.id, null, { dealId: out.dealId });
    res.status(out.alreadyConverted ? 200 : 201).json({ data: { dealId: out.dealId, alreadyConverted: out.alreadyConverted, lead: await leadDetail(auth, lead.id) } });
  }),
);

leadsRouter.post(
  '/leads/:id/merge',
  requirePerm('leads:merge'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(z.object({ targetLeadId: z.number().int().positive() }), req.body);
    const source = await getEntityScoped(auth, 'lead', req.params.id, 'leads:merge');
    const target = await getEntityScoped(auth, 'lead', b.targetLeadId, 'leads:merge');
    await mergeLeads(source.id, target.id, auth.userId);
    await audit(auth, 'lead.merge', 'lead', source.id, null, { targetLeadId: target.id });
    res.json({ data: await leadDetail(auth, target.id) });
  }),
);

leadsRouter.get(
  '/leads/:id/timeline',
  requirePerm('leads:view'),
  asyncHandler(async (req, res) => {
    const lead = await getEntityScoped(getAuth(req), 'lead', req.params.id);
    res.json(await getTimeline('lead', lead.id, { ...pageParams(req), limit: Math.min(200, Number(req.query.limit) || 50) }, typesFilter(req.query.type)));
  }),
);

leadsRouter.get(
  '/leads/:id/history',
  requirePerm('leads:view'),
  asyncHandler(async (req, res) => {
    const lead = await getEntityScoped(getAuth(req), 'lead', req.params.id);
    res.json({
      data: await db('lead_status_history as h').leftJoin('users as u', 'u.id', 'h.changed_by').where('h.lead_id', lead.id).orderBy('h.id', 'desc')
        .select('h.id', 'h.from_status', 'h.to_status', 'h.reason', 'h.changed_at', 'u.name as changed_by_name'),
    });
  }),
);

leadsRouter.get(
  '/leads/:id/enquiries',
  requirePerm('leads:view'),
  asyncHandler(async (req, res) => {
    const lead = await getEntityScoped(getAuth(req), 'lead', req.params.id);
    res.json({ data: await db('enquiries').where({ lead_id: lead.id }).orderBy('id', 'desc').select('id', 'uuid', 'name', 'email', 'phone_raw', 'message', 'page_url', 'landing_page', 'referrer', 'utm_source', 'utm_medium', 'utm_campaign', 'budget_range', 'timeline', 'is_repeat', 'status', 'created_at') });
  }),
);

leadsRouter.put(
  '/leads/:id/tags',
  requirePerm('leads:update'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(z.object({ tagIds: z.array(z.number().int().positive()).max(30) }), req.body);
    const lead = await getEntityScoped(auth, 'lead', req.params.id, 'leads:update');
    await db.transaction(async (trx) => {
      await trx('taggables').where({ entity_type: 'lead', entity_id: lead.id }).del();
      if (b.tagIds.length) await trx('taggables').insert(b.tagIds.map((t) => ({ tag_id: t, entity_type: 'lead', entity_id: lead.id })));
    });
    res.json({ data: { ok: true } });
  }),
);

leadsRouter.delete(
  '/leads/:id',
  requirePerm('leads:delete'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const lead = await getEntityScoped(auth, 'lead', req.params.id, 'leads:delete');
    await db('leads').where({ id: lead.id }).update({ deleted_at: new Date(), updated_by: auth.userId });
    await audit(auth, 'lead.delete', 'lead', lead.id, lead, null);
    res.json({ data: { ok: true } });
  }),
);
