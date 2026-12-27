import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/knex';
import { asyncHandler, getAuth, requirePerm, parse, pageParams, paginate, applySort, qList } from '../../core/context';
import { badRequest, notFound } from '../../core/errors';
import { uuid } from '../../core/util';
import { audit } from '../../core/audit';
import { toDb } from '../../core/case';
import { getSetting, setSetting, SETTING_DEFAULTS } from '../../core/settings';
import { getEntityScoped, isEntityType } from '../../core/access';

export const settingsRouter = Router();

// ====================================================================== company settings
const SETTING_SCHEMAS: Record<string, z.ZodTypeAny> = {
  company: z.object({ name: z.string().trim().min(1).max(120), website: z.string().max(255).optional(), supportEmail: z.string().email().or(z.literal('')).optional(), timezone: z.string().max(60), currency: z.string().length(3), address: z.string().max(500), phone: z.string().max(60), gstNo: z.string().max(32), reraNo: z.string().max(80) }).partial(),
  business_hours: z.object({ start: z.string().regex(/^\d{2}:\d{2}$/), end: z.string().regex(/^\d{2}:\d{2}$/), days: z.array(z.number().int().min(0).max(6)) }).partial(),
  email: z.object({ fromName: z.string().max(120), replyTo: z.string().email().or(z.literal('')) }).partial(),
  leads: z.object({ highValueThreshold: z.number().nonnegative(), defaultCountry: z.string().length(2), privacyPolicyVersion: z.string().max(32) }).partial(),
};

settingsRouter.get(
  '/settings',
  asyncHandler(async (_req, res) => {
    // Non-sensitive configuration the UI needs everywhere (timezone, currency, company name)
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(SETTING_DEFAULTS)) out[key] = await getSetting(key);
    res.json({ data: out });
  }),
);

settingsRouter.patch(
  '/settings',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const body = z.record(z.any()).parse(req.body);
    for (const [key, value] of Object.entries(body)) {
      const schema = SETTING_SCHEMAS[key];
      if (!schema) throw badRequest(`Unknown setting "${key}"`);
      const parsed = schema.parse(value);
      const before = await getSetting(key);
      await setSetting(key, { ...(before as object), ...parsed }, auth.userId);
      await audit(auth, 'settings.update', 'setting', null, { [key]: before }, { [key]: parsed });
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(SETTING_DEFAULTS)) out[key] = await getSetting(key);
    res.json({ data: out });
  }),
);

// ====================================================================== assignment rules
const ruleBody = z.object({
  name: z.string().trim().min(1).max(120),
  priority: z.number().int().min(1).max(10_000).optional(),
  conditions: z.object({
    sourceIds: z.array(z.number().int()).optional(), sourceTypes: z.array(z.string()).optional(), serviceIds: z.array(z.number().int()).optional(),
    countries: z.array(z.string()).optional(), minValue: z.number().nonnegative().optional(),
  }).nullable().optional(),
  strategy: z.enum(['round_robin', 'fixed', 'least_loaded']),
  targetUserId: z.number().int().positive().nullable().optional(),
  targetTeamId: z.number().int().positive().nullable().optional(),
  isActive: z.boolean().optional(),
});

function validateRule(b: z.infer<typeof ruleBody>) {
  if (b.strategy === 'fixed' && !b.targetUserId) throw badRequest('Choose the user this rule assigns to', { field: 'targetUserId' });
}

settingsRouter.get(
  '/assignment-rules',
  requirePerm('settings:manage'),
  asyncHandler(async (_req, res) => {
    res.json({
      data: await db('assignment_rules as r').leftJoin('users as u', 'u.id', 'r.target_user_id').leftJoin('teams as t', 't.id', 'r.target_team_id').whereNull('r.deleted_at')
        .orderBy('r.priority').orderBy('r.id').select('r.*', 'u.name as target_user_name', 't.name as target_team_name'),
    });
  }),
);

settingsRouter.post(
  '/assignment-rules',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(ruleBody, req.body);
    validateRule(b);
    const [id] = await db('assignment_rules').insert({ uuid: uuid(), ...toDb(b, ['conditions']), priority: b.priority ?? 100, created_by: auth.userId, updated_by: auth.userId });
    await audit(auth, 'assignment_rule.create', 'assignment_rule', id, null, b);
    res.status(201).json({ data: await db('assignment_rules').where({ id }).first() });
  }),
);

settingsRouter.post(
  '/assignment-rules/reorder',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(z.object({ ruleIds: z.array(z.number().int().positive()).min(1) }), req.body);
    await db.transaction(async (trx) => {
      for (let i = 0; i < b.ruleIds.length; i++) await trx('assignment_rules').where({ id: b.ruleIds[i] }).update({ priority: (i + 1) * 10 });
    });
    await audit(auth, 'assignment_rule.reorder', 'assignment_rule', null, null, b);
    res.json({ data: { ok: true } });
  }),
);

settingsRouter.patch(
  '/assignment-rules/:id',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(ruleBody.partial(), req.body);
    const r = await db('assignment_rules').where({ id: req.params.id }).whereNull('deleted_at').first();
    if (!r) throw notFound('Rule');
    await db('assignment_rules').where({ id: r.id }).update({ ...toDb(b, ['conditions']), updated_by: auth.userId });
    await audit(auth, 'assignment_rule.update', 'assignment_rule', r.id, r, b);
    res.json({ data: await db('assignment_rules').where({ id: r.id }).first() });
  }),
);

settingsRouter.delete(
  '/assignment-rules/:id',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const r = await db('assignment_rules').where({ id: req.params.id }).whereNull('deleted_at').first();
    if (!r) throw notFound('Rule');
    await db('assignment_rules').where({ id: r.id }).update({ deleted_at: new Date(), is_active: 0 });
    await audit(auth, 'assignment_rule.delete', 'assignment_rule', r.id, r, null);
    res.json({ data: { ok: true } });
  }),
);

// ====================================================================== SLA policies
const slaBody = z.object({
  name: z.string().trim().min(1).max(120),
  firstResponseMinutes: z.number().int().min(1).max(10_080),
  escalateTo: z.number().int().positive().nullable().optional(),
  autoReassign: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

settingsRouter.get(
  '/sla-policies',
  requirePerm('settings:manage'),
  asyncHandler(async (_req, res) => {
    res.json({ data: await db('sla_policies as p').leftJoin('users as u', 'u.id', 'p.escalate_to').orderBy('p.id').select('p.*', 'u.name as escalate_to_name') });
  }),
);

settingsRouter.post(
  '/sla-policies',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(slaBody, req.body);
    const [id] = await db('sla_policies').insert({ uuid: uuid(), ...toDb(b) });
    await audit(auth, 'sla_policy.create', 'sla_policy', id, null, b);
    res.status(201).json({ data: await db('sla_policies').where({ id }).first() });
  }),
);

settingsRouter.patch(
  '/sla-policies/:id',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(slaBody.partial(), req.body);
    const p = await db('sla_policies').where({ id: req.params.id }).first();
    if (!p) throw notFound('SLA policy');
    await db('sla_policies').where({ id: p.id }).update(toDb(b));
    await audit(auth, 'sla_policy.update', 'sla_policy', p.id, p, b);
    res.json({ data: await db('sla_policies').where({ id: p.id }).first() });
  }),
);

// ====================================================================== custom fields (definitions)
const cfBody = z.object({
  entityType: z.enum(['lead', 'contact', 'company', 'deal']),
  fieldKey: z.string().trim().regex(/^[a-z][a-z0-9_]{1,59}$/, 'Use lowercase letters, numbers and _'),
  label: z.string().trim().min(1).max(120),
  type: z.enum(['text', 'number', 'date', 'select', 'boolean']),
  options: z.array(z.string().trim().min(1).max(120)).max(50).nullable().optional(),
  isRequired: z.boolean().optional(),
  position: z.number().int().optional(),
});

settingsRouter.get(
  '/custom-fields',
  asyncHandler(async (req, res) => {
    const qb = db('custom_fields').whereNull('deleted_at').orderBy('entity_type').orderBy('position').orderBy('id');
    if (req.query.entityType) qb.where('entity_type', String(req.query.entityType));
    res.json({ data: await qb });
  }),
);

settingsRouter.post(
  '/custom-fields',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(cfBody, req.body);
    if (b.type === 'select' && !b.options?.length) throw badRequest('Add at least one option', { field: 'options' });
    if (await db('custom_fields').where({ entity_type: b.entityType, field_key: b.fieldKey }).first()) throw badRequest('That key is already used for this record type', { field: 'fieldKey' }, 'DUPLICATE');
    const [id] = await db('custom_fields').insert({ uuid: uuid(), ...toDb(b, ['options']) });
    await audit(auth, 'custom_field.create', 'custom_field', id, null, b);
    res.status(201).json({ data: await db('custom_fields').where({ id }).first() });
  }),
);

settingsRouter.patch(
  '/custom-fields/:id',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(cfBody.partial().omit({ entityType: true, fieldKey: true, type: true }), req.body);
    const f = await db('custom_fields').where({ id: req.params.id }).whereNull('deleted_at').first();
    if (!f) throw notFound('Custom field');
    await db('custom_fields').where({ id: f.id }).update(toDb(b, ['options']));
    await audit(auth, 'custom_field.update', 'custom_field', f.id, f, b);
    res.json({ data: await db('custom_fields').where({ id: f.id }).first() });
  }),
);

settingsRouter.delete(
  '/custom-fields/:id',
  requirePerm('settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const f = await db('custom_fields').where({ id: req.params.id }).whereNull('deleted_at').first();
    if (!f) throw notFound('Custom field');
    await db('custom_fields').where({ id: f.id }).update({ deleted_at: new Date() });
    await audit(auth, 'custom_field.delete', 'custom_field', f.id, f, null);
    res.json({ data: { ok: true } });
  }),
);

// values: GET /custom-field-values?entityType=lead&entityId=1  /  PUT same with {values:{key:value}}
settingsRouter.get(
  '/custom-field-values',
  asyncHandler(async (req, res) => {
    const type = String(req.query.entityType ?? '');
    const id = Number(req.query.entityId);
    if (!isEntityType(type)) throw badRequest('Unknown record type');
    await getEntityScoped(getAuth(req), type, id); // 404 for a record outside the caller's scope
    const rows = await db('custom_fields as f').leftJoin('custom_field_values as v', function () { this.on('v.field_id', 'f.id').andOn('v.entity_id', db.raw('?', [id])); })
      .where('f.entity_type', type).whereNull('f.deleted_at').orderBy('f.position').select('f.id', 'f.field_key', 'f.label', 'f.type', 'f.options', 'f.is_required', 'v.value');
    res.json({ data: rows });
  }),
);

settingsRouter.put(
  '/custom-field-values',
  requirePerm('leads:update', 'contacts:update', 'companies:update', 'deals:update'),
  asyncHandler(async (req, res) => {
    const b = parse(z.object({ entityType: z.enum(['lead', 'contact', 'company', 'deal']), entityId: z.number().int().positive(), values: z.record(z.union([z.string(), z.number(), z.boolean(), z.null()])) }), req.body);
    const auth = getAuth(req);
    await getEntityScoped(auth, b.entityType, b.entityId, `${b.entityType === 'company' ? 'companies' : b.entityType + 's'}:update`);
    const fields = await db('custom_fields').where({ entity_type: b.entityType }).whereNull('deleted_at');
    await db.transaction(async (trx) => {
      for (const f of fields) {
        if (!(f.field_key in b.values)) continue;
        const v = b.values[f.field_key];
        await trx('custom_field_values').where({ field_id: f.id, entity_id: b.entityId }).del();
        if (v !== null && v !== '') await trx('custom_field_values').insert({ field_id: f.id, entity_id: b.entityId, value: String(v) });
      }
    });
    res.json({ data: { ok: true } });
  }),
);

// ====================================================================== saved views (per user)
settingsRouter.get(
  '/saved-views',
  asyncHandler(async (req, res) => {
    const qb = db('saved_views').where({ user_id: getAuth(req).userId }).orderBy('name');
    if (req.query.entityType) qb.where('entity_type', String(req.query.entityType));
    res.json({ data: await qb });
  }),
);

const viewBody = z.object({
  name: z.string().trim().min(1).max(120),
  entityType: z.enum(['lead', 'deal', 'contact', 'follow_up', 'task']),
  filters: z.record(z.any()).optional(),
  columns: z.array(z.string()).optional(),
  sort: z.string().max(80).nullable().optional(),
  isPinned: z.boolean().optional(),
});

settingsRouter.post(
  '/saved-views',
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(viewBody, req.body);
    const [id] = await db('saved_views').insert({ uuid: uuid(), user_id: auth.userId, ...toDb(b, ['filters', 'columns']) });
    res.status(201).json({ data: await db('saved_views').where({ id }).first() });
  }),
);

settingsRouter.patch(
  '/saved-views/:id',
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(viewBody.partial(), req.body);
    const v = await db('saved_views').where({ id: req.params.id, user_id: auth.userId }).first();
    if (!v) throw notFound('View');
    await db('saved_views').where({ id: v.id }).update(toDb(b, ['filters', 'columns']));
    res.json({ data: await db('saved_views').where({ id: v.id }).first() });
  }),
);

settingsRouter.delete(
  '/saved-views/:id',
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const n = await db('saved_views').where({ id: req.params.id, user_id: auth.userId }).del();
    if (!n) throw notFound('View');
    res.json({ data: { ok: true } });
  }),
);

// ====================================================================== audit log
settingsRouter.get(
  '/audit-logs',
  requirePerm('audit:view'),
  asyncHandler(async (req, res) => {
    const p = pageParams(req);
    const qb = db('audit_logs as a').leftJoin('users as u', 'u.id', 'a.user_id').select('a.id', 'a.user_id', 'u.name as user_name', 'a.action', 'a.entity_type', 'a.entity_id', 'a.before_data', 'a.after_data', 'a.ip', 'a.created_at');
    if (req.query.user) qb.where('a.user_id', Number(req.query.user));
    const entity = qList(req.query.entity);
    if (entity.length) qb.whereIn('a.entity_type', entity);
    if (req.query.entityId) qb.where('a.entity_id', Number(req.query.entityId));
    if (req.query.action) qb.where('a.action', 'like', `${String(req.query.action).replace(/[%_]/g, '')}%`);
    if (req.query.from) qb.where('a.created_at', '>=', new Date(String(req.query.from)));
    if (req.query.to) qb.where('a.created_at', '<=', new Date(String(req.query.to)));
    applySort(qb, p.sort, { created_at: 'a.created_at', action: 'a.action' }, ['a.id', 'desc']);
    res.json(await paginate(qb, p));
  }),
);

// ====================================================================== background jobs: visibility + retry (dead-letter list)
settingsRouter.get(
  '/admin/jobs',
  requirePerm('jobs:manage'),
  asyncHandler(async (req, res) => {
    const p = pageParams(req);
    const qb = db('jobs').select('id', 'type', 'status', 'attempts', 'max_attempts', 'run_at', 'last_error', 'created_at', 'updated_at');
    const status = qList(req.query.status);
    if (status.length) qb.whereIn('status', status);
    else qb.whereIn('status', ['failed', 'dead', 'running', 'pending']).whereRaw("(unique_key IS NULL OR unique_key NOT LIKE 'recurring:%')");
    qb.orderBy('id', 'desc');
    const counts = await db('jobs').groupBy('status').select('status').count({ c: '*' });
    const out = await paginate(qb, p);
    res.json({ ...out, meta: { ...out.meta, counts: Object.fromEntries(counts.map((c: any) => [c.status, Number(c.c)])) } });
  }),
);

settingsRouter.post(
  '/admin/jobs/:id/retry',
  requirePerm('jobs:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const j = await db('jobs').where({ id: req.params.id }).first();
    if (!j) throw notFound('Job');
    if (!['dead', 'failed'].includes(j.status)) throw badRequest(`Job is ${j.status}`);
    await db('jobs').where({ id: j.id }).update({ status: 'pending', attempts: 0, run_at: new Date(), last_error: null, locked_at: null });
    await audit(auth, 'job.retry', 'job', j.id);
    res.json({ data: { ok: true } });
  }),
);
