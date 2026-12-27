import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/knex';
import { asyncHandler, getAuth, requirePerm, parse, pageParams, paginate, has, applyScope, scopeUserIds, qList } from '../../core/context';
import { badRequest, notFound, unprocessable } from '../../core/errors';
import { uuid, escapeHtml, fullName, toJson } from '../../core/util';
import { audit } from '../../core/audit';
import { logActivity } from '../../core/activity';
import { toDb } from '../../core/case';
import { getEntityScoped, isEntityType } from '../../core/access';
import { getSetting } from '../../core/settings';
import { queueEmail, renderString } from './email.service';
import { unsubscribeUrl } from './unsubscribe';

export const emailRouter = Router();

// ====================================================================== templates
const tplBody = z.object({
  tplKey: z.string().trim().min(1, 'Enter a key').max(80, 'Key is too long (80 characters at most)'), // any characters
  name: z.string().trim().min(1).max(120),
  category: z.enum(['general', 'campaign', 'system']).optional(),
  subject: z.string().trim().min(1).max(255),
  bodyHtml: z.string().min(1).max(100_000),
  serviceId: z.number().int().positive().nullable().optional(),
  isActive: z.boolean().optional(),
});

const SYSTEM_VARS = ['first_name', 'name', 'service', 'company_name', 'owner_name', 'message', 'unsubscribe_link'];

emailRouter.get(
  '/email-templates',
  requirePerm('templates:view', 'templates:manage', 'settings:manage'),
  asyncHandler(async (req, res) => {
    const qb = db('email_templates as t').leftJoin('services as s', 's.id', 't.service_id').whereNull('t.deleted_at').orderBy('t.name').select('t.*', 's.name as service_name');
    if (req.query.active === 'true') qb.where('t.is_active', 1);
    res.json({ data: await qb });
  }),
);

emailRouter.post(
  '/email-templates',
  requirePerm('templates:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(tplBody, req.body);
    const [id] = await db('email_templates').insert({ uuid: uuid(), ...toDb(b), variables: toJson(SYSTEM_VARS), created_by: auth.userId, updated_by: auth.userId });
    await audit(auth, 'email_template.create', 'email_template', id, null, { tplKey: b.tplKey });
    res.status(201).json({ data: await db('email_templates').where({ id }).first() });
  }),
);

emailRouter.patch(
  '/email-templates/:id',
  requirePerm('templates:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(tplBody.partial(), req.body);
    const t = await db('email_templates').where({ id: req.params.id }).whereNull('deleted_at').first();
    if (!t) throw notFound('Template');
    await db('email_templates').where({ id: t.id }).update({ ...toDb(b), updated_by: auth.userId });
    await audit(auth, 'email_template.update', 'email_template', t.id, { subject: t.subject }, { subject: b.subject });
    res.json({ data: await db('email_templates').where({ id: t.id }).first() });
  }),
);

emailRouter.delete(
  '/email-templates/:id',
  requirePerm('templates:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const t = await db('email_templates').where({ id: req.params.id }).whereNull('deleted_at').first();
    if (!t) throw notFound('Template');
    await db('email_templates').where({ id: t.id }).update({ deleted_at: new Date(), is_active: 0 });
    await audit(auth, 'email_template.delete', 'email_template', t.id, t, null);
    res.json({ data: { ok: true } });
  }),
);

const SAMPLE_VARS = { first_name: 'Asha', name: 'Asha Rao', service: 'Website Development', company_name: 'Your Company', owner_name: 'Sales Rep', message: 'We need a new company website.', unsubscribe_link: '#' };

emailRouter.post(
  '/email-templates/:id/preview',
  requirePerm('templates:view', 'templates:manage'),
  asyncHandler(async (req, res) => {
    const t = await db('email_templates').where({ id: req.params.id }).whereNull('deleted_at').first();
    if (!t) throw notFound('Template');
    // demo values, but with your own company and product names so the preview looks real
    const company = await getSetting<{ name: string }>('company');
    const product = t.service_id
      ? await db('services').where({ id: t.service_id }).first()
      : await db('services').where({ is_active: 1 }).whereNull('deleted_at').orderBy('id').first();
    const vars = {
      ...SAMPLE_VARS, company_name: company.name, owner_name: getAuth(req).name, service: product?.name ?? 'Your Product',
      ...(req.body?.variables ?? {}),
    };
    res.json({ data: { subject: renderString(t.subject, vars, false), bodyHtml: renderString(t.body_html, vars, true) } });
  }),
);

// ====================================================================== send to a record
async function contactFor(entityType: string, entity: any) {
  if (entityType === 'contact') return entity;
  if (entityType === 'company') return db('contacts').where({ company_id: entity.id }).whereNull('deleted_at').whereNotNull('email').orderBy('id').first();
  return db('contacts').where({ id: entity.contact_id }).first();
}

emailRouter.post(
  '/emails/send',
  requirePerm('emails:send'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(
      z.object({
        entityType: z.enum(['lead', 'contact', 'deal', 'company']),
        entityId: z.number().int().positive(),
        templateId: z.number().int().positive().optional(),
        subject: z.string().trim().min(1).max(255).optional(),
        body: z.string().trim().min(1).max(50_000).optional(), // plain text; line breaks are preserved
        to: z.string().email().optional(),
      }),
      req.body,
    );
    if (!b.templateId && !(b.subject && b.body)) throw badRequest('Choose a template or write a subject and message');
    const entity = await getEntityScoped(auth, b.entityType, b.entityId);
    const contact = await contactFor(b.entityType, entity);
    const to = b.to ?? contact?.email;
    if (!to) throw unprocessable('This record has no email address', null, 'NO_EMAIL');

    const company = await getSetting<{ name: string }>('company');
    const service = entity.service_id ? await db('services').where({ id: entity.service_id }).first() : null;
    const owner = entity.owner_id ? await db('users').where({ id: entity.owner_id }).first() : null;
    const vars = {
      first_name: contact?.first_name ?? '', name: contact ? fullName(contact) : '', service: service?.name ?? '', company_name: company.name,
      owner_name: owner?.name ?? auth.name, message: '', unsubscribe_link: contact ? unsubscribeUrl(contact.id) : '',
    };
    let subject: string;
    let html: string;
    let templateId: number | null = null;
    if (b.templateId) {
      const t = await db('email_templates').where({ id: b.templateId, is_active: 1 }).whereNull('deleted_at').first();
      if (!t) throw notFound('Template');
      templateId = t.id;
      subject = b.subject ?? renderString(t.subject, vars, false);
      html = b.body ? escapeHtml(renderString(b.body, vars, false)).replace(/\n/g, '<br>') : renderString(t.body_html, vars, true);
    } else {
      subject = renderString(b.subject!, vars, false);
      html = escapeHtml(renderString(b.body!, vars, false)).replace(/\n/g, '<br>');
    }
    const logId = await queueEmail({ to, subject, bodyHtml: html, templateId, entityType: b.entityType, entityId: b.entityId, kind: 'manual', sentBy: auth.userId });
    await db.transaction(async (trx) => {
      await logActivity({ entityType: b.entityType, entityId: b.entityId, actorId: auth.userId, type: 'email_sent', summary: `Email sent to ${to}: ${subject}`, metadata: { emailLogId: logId } }, trx);
      if (b.entityType === 'lead' && !entity.first_response_at) await trx('leads').where({ id: entity.id }).update({ first_response_at: new Date() });
    });
    res.status(202).json({ data: { id: logId, status: 'queued' } });
  }),
);

emailRouter.get(
  '/email-logs',
  requirePerm('emails:send', 'templates:manage', 'settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const p = pageParams(req);
    const qb = db('email_logs as e').leftJoin('users as u', 'u.id', 'e.sent_by').select('e.id', 'e.to_email', 'e.subject', 'e.status', 'e.error', 'e.kind', 'e.entity_type', 'e.entity_id', 'e.created_at', 'e.sent_at', 'u.name as sent_by_name');
    if (isEntityType(req.query.entityType) && req.query.entityId) {
      await getEntityScoped(auth, req.query.entityType, Number(req.query.entityId));
      qb.where({ 'e.entity_type': String(req.query.entityType), 'e.entity_id': Number(req.query.entityId) });
    } else if (!has(auth, 'settings:manage') && !has(auth, 'templates:manage')) {
      applyScope(qb, await scopeUserIds(auth, 'emails:send'), 'e.sent_by');
    }
    const status = qList(req.query.status);
    if (status.length) qb.whereIn('e.status', status);
    if (req.query.kind) qb.where('e.kind', String(req.query.kind));
    qb.orderBy('e.id', 'desc');
    res.json(await paginate(qb, p));
  }),
);

emailRouter.get(
  '/email-logs/:id',
  requirePerm('emails:send', 'templates:manage', 'settings:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const e = await db('email_logs').where({ id: req.params.id }).first();
    if (!e) throw notFound('Email');
    if (!has(auth, 'settings:manage') && !has(auth, 'templates:manage') && e.sent_by !== auth.userId) throw notFound('Email');
    res.json({ data: e });
  }),
);

// ====================================================================== notifications (in-app)
emailRouter.get(
  '/notifications',
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const limit = Math.min(100, Number(req.query.limit) || 30);
    const qb = db('notifications').where({ user_id: auth.userId }).orderBy('id', 'desc').limit(limit);
    if (req.query.unread === 'true') qb.whereNull('read_at');
    const [rows, unread] = await Promise.all([qb.select(), db('notifications').where({ user_id: auth.userId }).whereNull('read_at').count({ c: '*' }).first()]);
    res.json({ data: rows, meta: { unread: Number((unread as any).c) } });
  }),
);

emailRouter.post(
  '/notifications/read-all',
  asyncHandler(async (req, res) => {
    await db('notifications').where({ user_id: getAuth(req).userId }).whereNull('read_at').update({ read_at: new Date() });
    res.json({ data: { ok: true } });
  }),
);

emailRouter.patch(
  '/notifications/:id/read',
  asyncHandler(async (req, res) => {
    const n = await db('notifications').where({ id: req.params.id, user_id: getAuth(req).userId }).first();
    if (!n) throw notFound('Notification');
    await db('notifications').where({ id: n.id }).update({ read_at: new Date() });
    res.json({ data: { ok: true } });
  }),
);
