import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/knex';
import {
  asyncHandler, getAuth, requirePerm, parse, pageParams, paginate, applySort, scopeUserIds, applyScope, qList,
} from '../../core/context';
import { badRequest, notFound } from '../../core/errors';
import { uuid, randomToken, sha256, likeEscape, toJson } from '../../core/util';
import { audit } from '../../core/audit';
import { logActivity } from '../../core/activity';
import { toDb } from '../../core/case';
import { enqueue } from '../../core/jobs';

export const intakeAdminRouter = Router();

// ------------------------------------------------------------------ enquiry inbox
const enquiryList = [
  'e.id', 'e.uuid', 'e.form_id', 'f.name as form_name', 'e.contact_id', 'e.lead_id', 'e.name', 'e.email', 'e.phone_raw', 'e.company',
  'e.message', 'e.service_id', 's.name as service_name', 'e.source_id', 'src.name as source_name', 'e.utm_source', 'e.utm_medium',
  'e.utm_campaign', 'e.page_url', 'e.spam_score', 'e.spam_reason', 'e.status', 'e.processing_error', 'e.is_repeat', 'e.created_at',
];

intakeAdminRouter.get(
  '/enquiries',
  requirePerm('enquiries:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const p = pageParams(req);
    const ids = await scopeUserIds(auth, 'enquiries:view');
    const qb = db('enquiries as e')
      .leftJoin('forms as f', 'f.id', 'e.form_id')
      .leftJoin('services as s', 's.id', 'e.service_id')
      .leftJoin('lead_sources as src', 'src.id', 'e.source_id')
      .leftJoin('leads as l', 'l.id', 'e.lead_id')
      .select(enquiryList);
    if (ids !== null) {
      qb.where(function () {
        this.whereIn('l.owner_id', ids.length ? ids : [0]).orWhereNull('l.owner_id');
      });
    }
    const status = qList(req.query.status);
    // Spam lives in its own queue: hidden from the default inbox
    if (status.length) qb.whereIn('e.status', status);
    else qb.whereNot('e.status', 'spam');
    if (req.query.formId) qb.where('e.form_id', Number(req.query.formId));
    if (req.query.serviceId) qb.where('e.service_id', Number(req.query.serviceId));
    if (req.query.sourceId) qb.where('e.source_id', Number(req.query.sourceId));
    if (req.query.unlinked === 'true') qb.whereNull('e.lead_id');
    if (req.query.from) qb.where('e.created_at', '>=', new Date(String(req.query.from)));
    if (req.query.to) qb.where('e.created_at', '<=', new Date(String(req.query.to)));
    if (p.q) {
      const like = `%${likeEscape(p.q)}%`;
      qb.where((b) => b.where('e.name', 'like', like).orWhere('e.email', 'like', like).orWhere('e.phone_raw', 'like', like).orWhere('e.message', 'like', like).orWhere('e.company', 'like', like));
    }
    applySort(qb, p.sort, { created_at: 'e.created_at', name: 'e.name', status: 'e.status' }, ['e.id', 'desc']);
    res.json(await paginate(qb, p));
  }),
);

async function loadEnquiry(req: any) {
  const auth = getAuth(req);
  const ids = await scopeUserIds(auth, 'enquiries:view');
  const row = await db('enquiries as e')
    .leftJoin('forms as f', 'f.id', 'e.form_id')
    .leftJoin('services as s', 's.id', 'e.service_id')
    .leftJoin('lead_sources as src', 'src.id', 'e.source_id')
    .leftJoin('leads as l', 'l.id', 'e.lead_id')
    .where('e.id', req.params.id)
    .select('e.*', 'f.name as form_name', 's.name as service_name', 'src.name as source_name', 'l.title as lead_title', 'l.owner_id as lead_owner_id')
    .first();
  if (!row) throw notFound('Enquiry');
  if (ids !== null && row.lead_owner_id && !ids.includes(row.lead_owner_id)) throw notFound('Enquiry');
  return row;
}

intakeAdminRouter.get(
  '/enquiries/:id',
  requirePerm('enquiries:view'),
  asyncHandler(async (req, res) => {
    res.json({ data: await loadEnquiry(req) });
  }),
);

intakeAdminRouter.post(
  '/enquiries/:id/retry',
  requirePerm('enquiries:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const e = await loadEnquiry(req);
    if (e.status === 'processed' || e.status === 'spam') throw badRequest(`Enquiry is already ${e.status}`);
    await db('enquiries').where({ id: e.id }).update({ status: 'received', processing_error: null });
    await enqueue('enquiry.process', { enquiryId: e.id }, { maxAttempts: 8 });
    await audit(auth, 'enquiry.retry', 'enquiry', e.id);
    res.json({ data: { ok: true } });
  }),
);

intakeAdminRouter.post(
  '/enquiries/:id/link',
  requirePerm('enquiries:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(z.object({ leadId: z.number().int().positive() }), req.body);
    const e = await loadEnquiry(req);
    const lead = await db('leads').where({ id: b.leadId }).whereNull('deleted_at').first();
    if (!lead) throw notFound('Lead');
    await db.transaction(async (trx) => {
      await trx('enquiries').where({ id: e.id }).update({ lead_id: lead.id, contact_id: lead.contact_id, status: 'processed', is_repeat: 1 });
      await logActivity({ entityType: 'lead', entityId: lead.id, actorId: auth.userId, type: 'enquiry_linked', summary: `Enquiry from ${e.name ?? e.email ?? 'visitor'} linked manually`, metadata: { enquiryId: e.id } }, trx);
    });
    await audit(auth, 'enquiry.link', 'enquiry', e.id, { leadId: e.lead_id }, { leadId: lead.id });
    res.json({ data: { ok: true } });
  }),
);

intakeAdminRouter.post(
  '/enquiries/:id/spam',
  requirePerm('enquiries:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(z.object({ block: z.boolean().optional(), reason: z.string().max(255).optional() }), req.body ?? {});
    const e = await loadEnquiry(req);
    await db('enquiries').where({ id: e.id }).update({ status: 'spam', spam_reason: b.reason ?? 'Marked as spam by staff', spam_score: 10 });
    if (b.block && e.email) {
      const exists = await db('blocked_senders').where({ email: e.email }).first();
      if (!exists) await db('blocked_senders').insert({ email: e.email, reason: b.reason ?? 'Marked as spam', created_by: auth.userId });
    }
    await audit(auth, b.block ? 'enquiry.spam_block' : 'enquiry.spam', 'enquiry', e.id);
    res.json({ data: { ok: true } });
  }),
);

intakeAdminRouter.get(
  '/blocked-senders',
  requirePerm('enquiries:manage'),
  asyncHandler(async (_req, res) => {
    res.json({ data: await db('blocked_senders').orderBy('id', 'desc').limit(500).select() });
  }),
);

intakeAdminRouter.delete(
  '/blocked-senders/:id',
  requirePerm('enquiries:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    await db('blocked_senders').where({ id: req.params.id }).del();
    await audit(auth, 'blocked_sender.remove', 'blocked_sender', Number(req.params.id));
    res.json({ data: { ok: true } });
  }),
);

// ------------------------------------------------------------------ forms
const formBody = z.object({
  name: z.string().trim().min(1).max(120),
  site: z.string().trim().max(190).nullable().optional(),
  formKey: z.string().trim().regex(/^[a-z0-9][a-z0-9-_]{1,78}$/, 'Use lowercase letters, numbers, - or _').optional(),
  defaultSourceId: z.number().int().positive().nullable().optional(),
  defaultServiceId: z.number().int().positive().nullable().optional(),
  autoReplyTemplateId: z.number().int().positive().nullable().optional(),
  isActive: z.boolean().optional(),
});

intakeAdminRouter.get(
  '/forms',
  requirePerm('settings:manage', 'enquiries:view'),
  asyncHandler(async (_req, res) => {
    const rows = await db('forms as f')
      .leftJoin('lead_sources as s', 's.id', 'f.default_source_id')
      .leftJoin('services as sv', 'sv.id', 'f.default_service_id')
      .whereNull('f.deleted_at')
      .orderBy('f.name')
      .select('f.*', 's.name as default_source_name', 'sv.name as default_service_name');
    const counts = await db('enquiries').groupBy('form_id').select('form_id').count({ c: '*' }).max({ last: 'created_at' });
    res.json({
      data: rows.map((f: any) => {
        const c: any = counts.find((x: any) => x.form_id === f.id);
        return { ...f, enquiryCount: Number(c?.c ?? 0), lastEnquiryAt: c?.last ?? null };
      }),
    });
  }),
);

intakeAdminRouter.post(
  '/forms',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(formBody, req.body);
    const slug = (b.formKey ?? b.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')) || 'form';
    let key = slug;
    if (await db('forms').where({ form_key: key }).first()) {
      if (b.formKey) throw badRequest('That form key is already in use', { field: 'formKey' }, 'DUPLICATE');
      key = `${slug}-${randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, 'x')}`;
    }
    const { formKey: _k, ...rest } = b;
    void _k;
    const [id] = await db('forms').insert({ uuid: uuid(), form_key: key, ...toDb(rest), created_by: auth.userId, updated_by: auth.userId });
    await audit(auth, 'form.create', 'form', id, null, { ...rest, formKey: key });
    res.status(201).json({ data: await db('forms').where({ id }).first() });
  }),
);

intakeAdminRouter.patch(
  '/forms/:id',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(formBody.partial().omit({ formKey: true }), req.body);
    const f = await db('forms').where({ id: req.params.id }).whereNull('deleted_at').first();
    if (!f) throw notFound('Form');
    const patch = { ...toDb(b), updated_by: auth.userId };
    await db('forms').where({ id: f.id }).update(patch);
    await audit(auth, 'form.update', 'form', f.id, f, patch);
    res.json({ data: await db('forms').where({ id: f.id }).first() });
  }),
);

intakeAdminRouter.delete(
  '/forms/:id',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const f = await db('forms').where({ id: req.params.id }).whereNull('deleted_at').first();
    if (!f) throw notFound('Form');
    await db('forms').where({ id: f.id }).update({ deleted_at: new Date(), is_active: 0 });
    await audit(auth, 'form.delete', 'form', f.id, f, null);
    res.json({ data: { ok: true } });
  }),
);

// ------------------------------------------------------------------ API keys
intakeAdminRouter.get(
  '/api-keys',
  requirePerm('settings:manage'),
  asyncHandler(async (_req, res) => {
    res.json({
      data: await db('api_keys').orderBy('id', 'desc').select('id', 'uuid', 'name', 'key_prefix', 'allowed_origins', 'last_used_at', 'revoked_at', 'created_at'),
    });
  }),
);

intakeAdminRouter.post(
  '/api-keys',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(z.object({ name: z.string().trim().min(1).max(120), allowedOrigins: z.array(z.string().trim().min(1).max(190)).max(20).optional() }), req.body);
    const key = `crm_live_${randomToken(32)}`;
    const [id] = await db('api_keys').insert({
      uuid: uuid(), name: b.name, key_prefix: key.slice(0, 12), key_hash: sha256(key),
      allowed_origins: toJson(b.allowedOrigins ?? []), created_by: auth.userId,
    });
    await audit(auth, 'api_key.create', 'api_key', id, null, { name: b.name, allowedOrigins: b.allowedOrigins });
    // The plaintext key is shown exactly once.
    res.status(201).json({ data: { id, name: b.name, key } });
  }),
);

intakeAdminRouter.delete(
  '/api-keys/:id',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const k = await db('api_keys').where({ id: req.params.id }).whereNull('revoked_at').first();
    if (!k) throw notFound('API key');
    await db('api_keys').where({ id: k.id }).update({ revoked_at: new Date() });
    await audit(auth, 'api_key.revoke', 'api_key', k.id, { name: k.name }, null);
    res.json({ data: { ok: true } });
  }),
);
