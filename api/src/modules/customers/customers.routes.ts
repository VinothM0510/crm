import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/knex';
import { asyncHandler, getAuth, requirePerm, parse, pageParams, paginate, applySort, scopeUserIds, has } from '../../core/context';
import { conflict, forbidden } from '../../core/errors';
import { likeEscape, normalizeEmail, toE164, uuid } from '../../core/util';
import { audit } from '../../core/audit';
import { logActivity } from '../../core/activity';
import { getEntityScoped, scopeContacts, scopeCompanies, maskValues } from '../../core/access';
import { toDb } from '../../core/case';
import { getSetting } from '../../core/settings';
import { getTimeline, typesFilter } from '../work/timeline';

export const customersRouter = Router();

// ====================================================================== contacts
const CONTACT_COLS = [
  'c.id', 'c.uuid', 'c.first_name', 'c.last_name', 'c.email', 'c.phone_e164', 'c.phone_raw', 'c.alternate_number', 'c.second_contact_name', 'c.second_contact_number', 'c.location', 'c.email_opt_out', 'c.designation', 'c.city', 'c.country',
  'c.company_id', 'co.name as company_name', 'c.owner_id', 'o.name as owner_name', 'c.is_customer', 'c.consent_at', 'c.created_at',
];

const contactQuery = () =>
  db('contacts as c').leftJoin('companies as co', 'co.id', 'c.company_id').leftJoin('users as o', 'o.id', 'c.owner_id').whereNull('c.deleted_at');

customersRouter.get(
  '/contacts',
  requirePerm('contacts:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const p = pageParams(req);
    const qb = contactQuery().select(CONTACT_COLS);
    scopeContacts(qb, await scopeUserIds(auth, 'contacts:view'), 'c');
    if (req.query.companyId) qb.where('c.company_id', Number(req.query.companyId));
    if (req.query.isCustomer === 'true') qb.where('c.is_customer', 1);
    if (req.query.isCustomer === 'false') qb.where('c.is_customer', 0);
    if (req.query.owner) qb.where('c.owner_id', req.query.owner === 'me' ? auth.userId : Number(req.query.owner));
    if (p.q) {
      const like = `%${likeEscape(p.q)}%`;
      qb.where((b) => b.where('c.first_name', 'like', like).orWhere('c.last_name', 'like', like).orWhere('c.email', 'like', like).orWhere('c.phone_e164', 'like', like).orWhere('co.name', 'like', like)
        .orWhereRaw("CONCAT(c.first_name, ' ', COALESCE(c.last_name, '')) LIKE ?", [like]));
    }
    applySort(qb, p.sort, { created_at: 'c.created_at', name: 'c.first_name', email: 'c.email', company: 'co.name' }, ['c.id', 'desc']);
    res.json(await paginate(qb, p));
  }),
);

const contactBody = z.object({
  firstName: z.string().trim().min(1).max(120),
  lastName: z.string().trim().max(120).nullable().optional(),
  email: z.string().trim().email().max(190).nullable().optional().or(z.literal('')),
  phone: z.string().trim().max(40).nullable().optional(),
  countryCode: z.string().length(2).optional(),
  designation: z.string().trim().max(120).nullable().optional(),
  alternateNumber: z.string().trim().max(40).nullable().optional(),
  secondContactName: z.string().trim().max(120).nullable().optional(),
  secondContactNumber: z.string().trim().max(40).nullable().optional(),
  location: z.string().trim().max(255).nullable().optional(),
  emailOptOut: z.boolean().optional(),
  city: z.string().trim().max(120).nullable().optional(),
  country: z.string().trim().max(80).nullable().optional(),
  companyId: z.number().int().positive().nullable().optional(),
  ownerId: z.number().int().positive().nullable().optional(),
});

async function contactPatch(b: z.infer<typeof contactBody> | Partial<z.infer<typeof contactBody>>) {
  const settings = await getSetting<{ defaultCountry: string }>('leads');
  const { phone, countryCode, email, ...rest } = b as any;
  const patch: Record<string, unknown> = toDb(rest);
  if (email !== undefined) patch.email = normalizeEmail(email);
  if (phone !== undefined) {
    patch.phone_raw = phone || null;
    patch.phone_e164 = toE164(phone, countryCode ?? settings.defaultCountry);
  }
  return patch;
}

customersRouter.post(
  '/contacts',
  requirePerm('contacts:create'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(contactBody, req.body);
    const patch = await contactPatch(b);
    if (patch.email && (await db('contacts').where({ email: patch.email }).whereNull('deleted_at').first())) {
      throw conflict('A contact with this email already exists', null, 'DUPLICATE_CONTACT');
    }
    const [id] = await db('contacts').insert({ uuid: uuid(), ...patch, owner_id: patch.owner_id ?? auth.userId, created_by: auth.userId, updated_by: auth.userId });
    await logActivity({ entityType: 'contact', entityId: id, actorId: auth.userId, type: 'created', summary: 'Contact created' });
    await audit(auth, 'contact.create', 'contact', id);
    res.status(201).json({ data: await contactQuery().select(CONTACT_COLS).where('c.id', id).first() });
  }),
);

customersRouter.get(
  '/contacts/:id',
  requirePerm('contacts:view'),
  asyncHandler(async (req, res) => {
    const c = await getEntityScoped(getAuth(req), 'contact', req.params.id);
    const row = await contactQuery().select(...CONTACT_COLS, 'c.consent_policy_version').where('c.id', c.id).first();
    const [leads, deals] = await Promise.all([
      db('leads').where({ contact_id: c.id }).whereNull('deleted_at').count({ c: '*' }).first(),
      db('deals').where({ contact_id: c.id }).whereNull('deleted_at').count({ c: '*' }).first(),
    ]);
    res.json({ data: { ...row, counts: { leads: Number((leads as any).c), deals: Number((deals as any).c) } } });
  }),
);

customersRouter.patch(
  '/contacts/:id',
  requirePerm('contacts:update'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const c = await getEntityScoped(auth, 'contact', req.params.id, 'contacts:update');
    const b = parse(contactBody.partial(), req.body);
    const patch: Record<string, any> = { ...(await contactPatch(b)), updated_by: auth.userId };
    if (patch.email && patch.email !== c.email && (await db('contacts').where({ email: patch.email }).whereNot({ id: c.id }).whereNull('deleted_at').first())) {
      throw conflict('Another contact already uses this email', null, 'DUPLICATE_CONTACT');
    }
    if (b.ownerId !== undefined && !has(auth, 'leads:assign') && b.ownerId !== auth.userId) throw forbidden('You cannot reassign contacts');
    await db('contacts').where({ id: c.id }).update(patch);
    await audit(auth, 'contact.update', 'contact', c.id, c, patch);
    res.json({ data: await contactQuery().select(CONTACT_COLS).where('c.id', c.id).first() });
  }),
);

customersRouter.delete(
  '/contacts/:id',
  requirePerm('contacts:delete'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const c = await getEntityScoped(auth, 'contact', req.params.id, 'contacts:delete');
    const open = await db('leads').where({ contact_id: c.id }).whereNull('deleted_at').whereNotIn('status', ['Lost', 'Converted', 'Unqualified', 'Duplicate']).count({ n: '*' }).first();
    const deals = await db('deals').where({ contact_id: c.id }).whereNull('deleted_at').count({ n: '*' }).first();
    if (Number((open as any).n) > 0 || Number((deals as any).n) > 0) throw conflict('This contact has open leads or deals', null, 'CONTACT_IN_USE');
    await db('contacts').where({ id: c.id }).update({ deleted_at: new Date(), updated_by: auth.userId });
    await audit(auth, 'contact.delete', 'contact', c.id, c, null);
    res.json({ data: { ok: true } });
  }),
);

customersRouter.get(
  '/contacts/:id/leads',
  requirePerm('contacts:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const c = await getEntityScoped(auth, 'contact', req.params.id);
    const rows = await db('leads as l').leftJoin('users as o', 'o.id', 'l.owner_id').where('l.contact_id', c.id).whereNull('l.deleted_at').orderBy('l.id', 'desc')
      .select('l.id', 'l.title', 'l.status', 'l.owner_id', 'o.name as owner_name', 'l.created_at');
    // leads outside the caller's lead scope are hidden
    const ids = has(auth, 'leads:view') ? await scopeUserIds(auth, 'leads:view') : [];
    res.json({ data: ids === null ? rows : rows.filter((r: any) => (r.owner_id ? ids.includes(r.owner_id) : has(auth, 'leads:queue'))) });
  }),
);

customersRouter.get(
  '/contacts/:id/deals',
  requirePerm('contacts:view', 'deals:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const c = await getEntityScoped(auth, 'contact', req.params.id);
    const rows = await db('deals as d').join('pipeline_stages as s', 's.id', 'd.stage_id').where('d.contact_id', c.id).whereNull('d.deleted_at').orderBy('d.id', 'desc')
      .select('d.id', 'd.title', 'd.value', 'd.currency', 'd.owner_id', 's.name as stage_name', 'd.won_at', 'd.lost_at', 'd.created_at');
    const ids = has(auth, 'deals:view') ? await scopeUserIds(auth, 'deals:view') : [];
    res.json({ data: (ids === null ? rows : rows.filter((r: any) => r.owner_id && ids.includes(r.owner_id))).map((r: any) => maskValues(auth, r)) });
  }),
);

customersRouter.get(
  '/contacts/:id/communications',
  requirePerm('contacts:view'),
  asyncHandler(async (req, res) => {
    const c = await getEntityScoped(getAuth(req), 'contact', req.params.id);
    const comm = await db('communications as m').leftJoin('users as u', 'u.id', 'm.user_id').whereNull('m.deleted_at')
      .where(function () {
        this.where({ 'm.entity_type': 'contact', 'm.entity_id': c.id })
          .orWhere(function () { this.where('m.entity_type', 'lead').whereIn('m.entity_id', db('leads').select('id').where({ contact_id: c.id })); })
          .orWhere(function () { this.where('m.entity_type', 'deal').whereIn('m.entity_id', db('deals').select('id').where({ contact_id: c.id })); });
      })
      .orderBy('m.occurred_at', 'desc').limit(200).select('m.*', 'u.name as user_name');
    const emails = await db('email_logs').where(function () {
      this.where({ entity_type: 'contact', entity_id: c.id })
        .orWhere(function () { this.where('entity_type', 'lead').whereIn('entity_id', db('leads').select('id').where({ contact_id: c.id })); });
    }).orderBy('id', 'desc').limit(100).select('id', 'to_email', 'subject', 'status', 'kind', 'created_at', 'sent_at');
    res.json({ data: { communications: comm, emails } });
  }),
);

customersRouter.get(
  '/contacts/:id/timeline',
  requirePerm('contacts:view'),
  asyncHandler(async (req, res) => {
    const c = await getEntityScoped(getAuth(req), 'contact', req.params.id);
    res.json(await getTimeline('contact', c.id, { ...pageParams(req), limit: Math.min(200, Number(req.query.limit) || 50) }, typesFilter(req.query.type)));
  }),
);

/** Privacy: export everything we hold about a person (DPDP / GDPR access request). */
customersRouter.get(
  '/contacts/:id/export-data',
  requirePerm('contacts:delete'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const c = await getEntityScoped(auth, 'contact', req.params.id, 'contacts:delete');
    const leadIds = (await db('leads').where({ contact_id: c.id }).select('id')).map((r: any) => r.id);
    const dealIds = (await db('deals').where({ contact_id: c.id }).select('id')).map((r: any) => r.id);
    const data = {
      exportedAt: new Date().toISOString(),
      contact: { ...c, uuid: undefined },
      leads: await db('leads').where({ contact_id: c.id }).select('id', 'title', 'status', 'created_at'),
      deals: await db('deals').where({ contact_id: c.id }).select('id', 'title', 'value', 'currency', 'created_at'),
      enquiries: await db('enquiries').where({ contact_id: c.id }).select('name', 'email', 'phone_raw', 'company', 'message', 'consent_given', 'consent_at', 'consent_policy_version', 'created_at'),
      notes: await db('notes').where(function () { this.where('entity_type', 'contact').where('entity_id', c.id); if (leadIds.length) this.orWhere(function () { this.where('entity_type', 'lead').whereIn('entity_id', leadIds); }); if (dealIds.length) this.orWhere(function () { this.where('entity_type', 'deal').whereIn('entity_id', dealIds); }); }).whereNull('deleted_at').select('entity_type', 'body', 'created_at'),
    };
    await audit(auth, 'contact.export_data', 'contact', c.id);
    res.setHeader('Content-Disposition', `attachment; filename="contact-${c.id}-data.json"`);
    res.json({ data });
  }),
);

/** Privacy: erase a person's personal data on request while keeping the business records. */
customersRouter.post(
  '/contacts/:id/anonymize',
  requirePerm('contacts:delete'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const c = await getEntityScoped(auth, 'contact', req.params.id, 'contacts:delete');
    await db.transaction(async (trx) => {
      await trx('contacts').where({ id: c.id }).update({
        first_name: 'Erased', last_name: null, email: null, phone_e164: null, phone_raw: null, designation: null, city: null, consent_at: null, updated_by: auth.userId,
      });
      await trx('enquiries').where({ contact_id: c.id }).update({ name: 'Erased', email: null, phone_raw: null, phone_e164: null, message: null, ip: null, user_agent: null, raw_payload: null });
      await logActivity({ entityType: 'contact', entityId: c.id, actorId: auth.userId, type: 'anonymized', summary: 'Personal data erased on request' }, trx);
    });
    await audit(auth, 'contact.anonymize', 'contact', c.id);
    res.json({ data: { ok: true } });
  }),
);

// ====================================================================== companies
const COMPANY_COLS = [
  'co.id', 'co.uuid', 'co.name', 'co.domain', 'co.industry', 'co.size', 'co.website', 'co.gst_no', 'co.address_line', 'co.city',
  'co.state', 'co.country', 'co.postal_code', 'co.owner_id', 'o.name as owner_name', 'co.created_at',
];
const companyQuery = () => db('companies as co').leftJoin('users as o', 'o.id', 'co.owner_id').whereNull('co.deleted_at');

customersRouter.get(
  '/companies',
  requirePerm('companies:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const p = pageParams(req);
    const qb = companyQuery().select(COMPANY_COLS)
      .select(db('contacts').count('*').whereRaw('contacts.company_id = co.id').whereNull('contacts.deleted_at').as('contact_count'));
    scopeCompanies(qb, await scopeUserIds(auth, 'companies:view'), 'co');
    if (p.q) {
      const like = `%${likeEscape(p.q)}%`;
      qb.where((b) => b.where('co.name', 'like', like).orWhere('co.domain', 'like', like).orWhere('co.city', 'like', like));
    }
    applySort(qb, p.sort, { created_at: 'co.created_at', name: 'co.name' }, ['co.id', 'desc']);
    res.json(await paginate(qb, p));
  }),
);

const companyBody = z.object({
  name: z.string().trim().min(1).max(190),
  domain: z.string().trim().toLowerCase().max(190).nullable().optional(),
  industry: z.string().trim().max(120).nullable().optional(),
  size: z.string().trim().max(40).nullable().optional(),
  website: z.string().trim().max(255).nullable().optional(),
  gstNo: z.string().trim().max(32).nullable().optional(),
  addressLine: z.string().trim().max(255).nullable().optional(),
  city: z.string().trim().max(120).nullable().optional(),
  state: z.string().trim().max(120).nullable().optional(),
  country: z.string().trim().max(80).nullable().optional(),
  postalCode: z.string().trim().max(20).nullable().optional(),
  ownerId: z.number().int().positive().nullable().optional(),
});

customersRouter.post(
  '/companies',
  requirePerm('companies:create'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(companyBody, req.body);
    if (b.domain && (await db('companies').where({ domain: b.domain }).whereNull('deleted_at').first())) throw conflict('A company with this domain already exists', null, 'DUPLICATE_COMPANY');
    const [id] = await db('companies').insert({ uuid: uuid(), ...toDb(b), owner_id: b.ownerId ?? auth.userId, created_by: auth.userId, updated_by: auth.userId });
    await logActivity({ entityType: 'company', entityId: id, actorId: auth.userId, type: 'created', summary: 'Company created' });
    await audit(auth, 'company.create', 'company', id);
    res.status(201).json({ data: await companyQuery().select(COMPANY_COLS).where('co.id', id).first() });
  }),
);

customersRouter.get(
  '/companies/:id',
  requirePerm('companies:view'),
  asyncHandler(async (req, res) => {
    const co = await getEntityScoped(getAuth(req), 'company', req.params.id);
    const row = await companyQuery().select(COMPANY_COLS).where('co.id', co.id).first();
    const [contacts, deals] = await Promise.all([
      db('contacts').where({ company_id: co.id }).whereNull('deleted_at').count({ c: '*' }).first(),
      db('deals').where({ company_id: co.id }).whereNull('deleted_at').count({ c: '*' }).first(),
    ]);
    res.json({ data: { ...row, counts: { contacts: Number((contacts as any).c), deals: Number((deals as any).c) } } });
  }),
);

customersRouter.patch(
  '/companies/:id',
  requirePerm('companies:update'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const co = await getEntityScoped(auth, 'company', req.params.id, 'companies:update');
    const b = parse(companyBody.partial(), req.body);
    if (b.domain && b.domain !== co.domain && (await db('companies').where({ domain: b.domain }).whereNot({ id: co.id }).whereNull('deleted_at').first())) {
      throw conflict('A company with this domain already exists', null, 'DUPLICATE_COMPANY');
    }
    const patch = { ...toDb(b), updated_by: auth.userId };
    await db('companies').where({ id: co.id }).update(patch);
    await audit(auth, 'company.update', 'company', co.id, co, patch);
    res.json({ data: await companyQuery().select(COMPANY_COLS).where('co.id', co.id).first() });
  }),
);

customersRouter.delete(
  '/companies/:id',
  requirePerm('companies:delete'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const co = await getEntityScoped(auth, 'company', req.params.id, 'companies:delete');
    const inUse = await db('contacts').where({ company_id: co.id }).whereNull('deleted_at').count({ n: '*' }).first();
    if (Number((inUse as any).n) > 0) throw conflict('Move or delete the contacts of this company first', null, 'COMPANY_IN_USE');
    await db('companies').where({ id: co.id }).update({ deleted_at: new Date(), updated_by: auth.userId });
    await audit(auth, 'company.delete', 'company', co.id, co, null);
    res.json({ data: { ok: true } });
  }),
);

customersRouter.get(
  '/companies/:id/contacts',
  requirePerm('companies:view'),
  asyncHandler(async (req, res) => {
    const co = await getEntityScoped(getAuth(req), 'company', req.params.id);
    res.json({ data: await db('contacts').where({ company_id: co.id }).whereNull('deleted_at').orderBy('id', 'desc').select('id', 'first_name', 'last_name', 'email', 'phone_e164', 'designation', 'is_customer') });
  }),
);

customersRouter.get(
  '/companies/:id/deals',
  requirePerm('companies:view', 'deals:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const co = await getEntityScoped(auth, 'company', req.params.id);
    const rows = await db('deals as d').join('pipeline_stages as s', 's.id', 'd.stage_id').where('d.company_id', co.id).whereNull('d.deleted_at').orderBy('d.id', 'desc')
      .select('d.id', 'd.title', 'd.value', 'd.currency', 'd.owner_id', 's.name as stage_name', 'd.won_at', 'd.lost_at', 'd.created_at');
    const ids = has(auth, 'deals:view') ? await scopeUserIds(auth, 'deals:view') : [];
    res.json({ data: (ids === null ? rows : rows.filter((r: any) => r.owner_id && ids.includes(r.owner_id))).map((r: any) => maskValues(auth, r)) });
  }),
);

customersRouter.get(
  '/companies/:id/timeline',
  requirePerm('companies:view'),
  asyncHandler(async (req, res) => {
    const co = await getEntityScoped(getAuth(req), 'company', req.params.id);
    res.json(await getTimeline('company', co.id, { ...pageParams(req), limit: Math.min(200, Number(req.query.limit) || 50) }, typesFilter(req.query.type)));
  }),
);
