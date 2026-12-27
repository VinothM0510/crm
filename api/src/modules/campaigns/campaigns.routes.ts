import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/knex';
import { asyncHandler, getAuth, requirePerm, parse, pageParams, paginate } from '../../core/context';
import { badRequest, notFound, unprocessable } from '../../core/errors';
import { uuid, toJson, normalizeEmail } from '../../core/util';
import { audit } from '../../core/audit';
import { enqueue } from '../../core/jobs';
import { queueEmail } from '../email/email.service';
import { cleanFilters, previewAudience, eligibleRecipients, renderCampaign, refreshCounts } from './campaigns.service';

export const campaignsRouter = Router();

const filtersSchema = z.record(z.any()).optional();
const body = z.object({
  name: z.string().trim().min(1).max(190),
  templateId: z.number().int().positive().nullable().optional(),
  subject: z.string().trim().min(1).max(255).optional(),
  bodyHtml: z.string().min(1).max(200_000).optional(),
  filters: filtersSchema,
});

async function loadCampaign(auth: ReturnType<typeof getAuth>, id: string | number) {
  const c = await db('campaigns').where({ id }).whereNull('deleted_at').first();
  if (!c) throw notFound('Campaign');
  // "own" scope: only campaigns you created
  if (auth.perms['campaigns:manage'] === 'own' && c.created_by !== auth.userId) throw notFound('Campaign');
  return c;
}

async function resolveContent(b: { templateId?: number | null; subject?: string; bodyHtml?: string }) {
  let subject = b.subject;
  let html = b.bodyHtml;
  if (b.templateId) {
    const t = await db('email_templates').where({ id: b.templateId }).whereNull('deleted_at').first();
    if (!t) throw badRequest('Unknown template', { field: 'templateId' });
    subject = subject ?? t.subject;
    html = html ?? t.body_html;
  }
  if (!subject || !html) throw badRequest('Choose a template, or write a subject and message', null, 'VALIDATION_ERROR');
  return { subject, html };
}

// ------------------------------------------------------------------ audience preview (live recipient count)
campaignsRouter.post(
  '/campaigns/preview',
  requirePerm('campaigns:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(z.object({ filters: filtersSchema, templateId: z.number().int().positive().nullable().optional(), subject: z.string().optional(), bodyHtml: z.string().optional() }), req.body);
    const audience = await previewAudience(auth, cleanFilters(b.filters));
    let rendered: { subject: string; html: string } | null = null;
    if ((b.templateId || (b.subject && b.bodyHtml))) {
      const content = await resolveContent({ templateId: b.templateId, subject: b.subject, bodyHtml: b.bodyHtml });
      const s = audience.sample[0];
      rendered = await renderCampaign({ subject: content.subject, body_html: content.html }, {
        contactId: s?.contactId ?? 0, firstName: s?.name.split(' ')[0] ?? 'Asha', name: s?.name ?? 'Asha Rao', project: s?.project ?? 'Software Solution', ownerName: auth.name,
      });
    }
    res.json({ data: { audience, rendered } });
  }),
);

// ------------------------------------------------------------------ CRUD
campaignsRouter.get(
  '/campaigns',
  requirePerm('campaigns:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const p = pageParams(req);
    const qb = db('campaigns as c').leftJoin('users as u', 'u.id', 'c.created_by').leftJoin('email_templates as t', 't.id', 'c.template_id').whereNull('c.deleted_at')
      .select('c.id', 'c.uuid', 'c.name', 'c.subject', 'c.status', 'c.total_recipients', 'c.sent_count', 'c.failed_count', 'c.skipped_count', 'c.started_at', 'c.finished_at', 'c.created_at', 'u.name as created_by_name', 't.name as template_name')
      .orderBy('c.id', 'desc');
    if (auth.perms['campaigns:manage'] === 'own') qb.where('c.created_by', auth.userId);
    res.json(await paginate(qb, p));
  }),
);

campaignsRouter.post(
  '/campaigns',
  requirePerm('campaigns:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(body, req.body);
    const content = await resolveContent(b);
    const [id] = await db('campaigns').insert({
      uuid: uuid(), name: b.name, template_id: b.templateId ?? null, subject: content.subject, body_html: content.html,
      filters: toJson(cleanFilters(b.filters)), status: 'draft', created_by: auth.userId, updated_by: auth.userId,
    });
    await audit(auth, 'campaign.create', 'campaign', id, null, { name: b.name });
    res.status(201).json({ data: await db('campaigns').where({ id }).first() });
  }),
);

campaignsRouter.get(
  '/campaigns/:id',
  requirePerm('campaigns:manage'),
  asyncHandler(async (req, res) => {
    const c = await loadCampaign(getAuth(req), req.params.id);
    // real delivery results live in the email log (sent / failed / test mode)
    const delivery = await db('campaign_recipients as r').join('email_logs as e', 'e.id', 'r.email_log_id').where('r.campaign_id', c.id).groupBy('e.status').select('e.status').count({ n: '*' });
    res.json({ data: { ...c, delivery: Object.fromEntries(delivery.map((d: any) => [d.status, Number(d.n)])) } });
  }),
);

campaignsRouter.get(
  '/campaigns/:id/recipients',
  requirePerm('campaigns:manage'),
  asyncHandler(async (req, res) => {
    const c = await loadCampaign(getAuth(req), req.params.id);
    const p = pageParams(req);
    const qb = db('campaign_recipients as r').join('contacts as k', 'k.id', 'r.contact_id').leftJoin('email_logs as e', 'e.id', 'r.email_log_id').where('r.campaign_id', c.id)
      .select('r.id', 'r.lead_id', 'k.first_name', 'k.last_name', 'r.email', 'r.status', 'r.error', 'r.sent_at', 'e.status as delivery_status').orderBy('r.id');
    if (req.query.status) qb.where('r.status', String(req.query.status));
    res.json(await paginate(qb, p));
  }),
);

campaignsRouter.patch(
  '/campaigns/:id',
  requirePerm('campaigns:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const c = await loadCampaign(auth, req.params.id);
    if (c.status !== 'draft') throw unprocessable('Only a draft campaign can be edited', null, 'NOT_DRAFT');
    const b = parse(body.partial(), req.body);
    const patch: Record<string, unknown> = { updated_by: auth.userId };
    if (b.name !== undefined) patch.name = b.name;
    if (b.filters !== undefined) patch.filters = toJson(cleanFilters(b.filters));
    if (b.templateId !== undefined) patch.template_id = b.templateId;
    if (b.subject !== undefined) patch.subject = b.subject;
    if (b.bodyHtml !== undefined) patch.body_html = b.bodyHtml;
    if (b.templateId && b.subject === undefined && b.bodyHtml === undefined) {
      const content = await resolveContent({ templateId: b.templateId });
      patch.subject = content.subject; patch.body_html = content.html;
    }
    await db('campaigns').where({ id: c.id }).update(patch);
    res.json({ data: await db('campaigns').where({ id: c.id }).first() });
  }),
);

campaignsRouter.delete(
  '/campaigns/:id',
  requirePerm('campaigns:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const c = await loadCampaign(auth, req.params.id);
    if (c.status === 'sending') throw unprocessable('Cancel the campaign before deleting it', null, 'SENDING');
    await db('campaigns').where({ id: c.id }).update({ deleted_at: new Date() });
    await audit(auth, 'campaign.delete', 'campaign', c.id, { name: c.name }, null);
    res.json({ data: { ok: true } });
  }),
);

// ------------------------------------------------------------------ test + send + cancel
campaignsRouter.post(
  '/campaigns/:id/test',
  requirePerm('campaigns:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const c = await loadCampaign(auth, req.params.id);
    const to = normalizeEmail(parse(z.object({ to: z.string().email() }), req.body).to)!;
    const me = await db('users').where({ id: auth.userId }).first();
    const mail = await renderCampaign(c, { contactId: 0, firstName: me.name.split(' ')[0], name: me.name, project: 'Software Solution', ownerName: me.name });
    const id = await queueEmail({ to, subject: `[TEST] ${mail.subject}`, bodyHtml: mail.html, templateId: c.template_id, kind: 'campaign_test', sentBy: auth.userId });
    res.status(202).json({ data: { emailLogId: id } });
  }),
);

campaignsRouter.post(
  '/campaigns/:id/send',
  requirePerm('campaigns:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const c = await loadCampaign(auth, req.params.id);
    if (c.status !== 'draft') throw unprocessable(`This campaign is already ${c.status}`, null, 'NOT_DRAFT');
    const filters = cleanFilters(typeof c.filters === 'string' ? JSON.parse(c.filters) : c.filters);
    const recipients = await eligibleRecipients(auth, filters);
    if (!recipients.length) throw unprocessable('No leads match this audience (or none has an email / all unsubscribed)', null, 'EMPTY_AUDIENCE');
    // Safety: a mass email is outward-facing and cannot be recalled, so require the explicit confirmation count.
    const confirm = parse(z.object({ confirmRecipients: z.number().int() }), req.body);
    if (confirm.confirmRecipients !== recipients.length) {
      throw unprocessable(`The audience changed (now ${recipients.length} people). Review and confirm again.`, { recipients: recipients.length }, 'AUDIENCE_CHANGED');
    }
    await db.transaction(async (trx) => {
      const rows = recipients.map((r: any) => ({ campaign_id: c.id, contact_id: r.contact_id, lead_id: r.lead_id, email: r.email, status: 'queued' }));
      for (let i = 0; i < rows.length; i += 500) await trx('campaign_recipients').insert(rows.slice(i, i + 500));
      await trx('campaigns').where({ id: c.id }).update({ status: 'sending', total_recipients: rows.length, started_at: new Date() });
    });
    await enqueue('campaign.send', { campaignId: c.id });
    await audit(auth, 'campaign.send', 'campaign', c.id, null, { recipients: recipients.length });
    res.status(202).json({ data: { id: c.id, status: 'sending', recipients: recipients.length } });
  }),
);

campaignsRouter.post(
  '/campaigns/:id/cancel',
  requirePerm('campaigns:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const c = await loadCampaign(auth, req.params.id);
    if (c.status !== 'sending') throw unprocessable('Only a sending campaign can be cancelled', null, 'NOT_SENDING');
    await db('campaign_recipients').where({ campaign_id: c.id, status: 'queued' }).update({ status: 'skipped', error: 'Campaign cancelled' });
    await db('campaigns').where({ id: c.id }).update({ status: 'cancelled', finished_at: new Date() });
    await refreshCounts(c.id);
    await audit(auth, 'campaign.cancel', 'campaign', c.id);
    res.json({ data: { ok: true } });
  }),
);

