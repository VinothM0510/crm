import nodemailer, { Transporter } from 'nodemailer';
import { db } from '../../db/knex';
import { config } from '../../config';
import { log } from '../../core/logger';
import { enqueue, registerHandler } from '../../core/jobs';
import { escapeHtml } from '../../core/util';

/**
 * The Email module is the ONLY place that sends mail. Other modules emit events or call queueEmail();
 * every send is logged in email_logs and delivered by a background job with retries.
 */
let transport: Transporter | null = null;
let warnedIncomplete = false;
function getTransport(): Transporter | null {
  if (config.EMAIL_TRANSPORT !== 'smtp') return null;
  if (!config.SMTP_HOST || !config.SMTP_USER || !config.SMTP_PASS) {
    // Misconfigured: behave like test mode (recorded, not delivered) and say why, instead of failing every send.
    if (!warnedIncomplete) {
      warnedIncomplete = true;
      log.error('EMAIL_TRANSPORT=smtp but SMTP_HOST / SMTP_USER / SMTP_PASS are not all set in api/.env - emails are NOT being delivered');
    }
    return null;
  }
  if (!transport) {
    transport = nodemailer.createTransport({
      host: config.SMTP_HOST,
      port: config.SMTP_PORT,
      secure: config.SMTP_PORT === 465,
      auth: config.SMTP_USER ? { user: config.SMTP_USER, pass: config.SMTP_PASS } : undefined,
    });
  }
  return transport;
}

export function renderString(tpl: string, vars: Record<string, unknown>, html: boolean): string {
  return tpl.replace(/{{\s*([\w.]+)\s*}}/g, (_m, key: string) => {
    // "project" and "service" are the same thing (the real-estate project the customer asked about)
    const v = vars[key] ?? (key === 'project' ? vars.service : key === 'service' ? vars.project : undefined);
    const s = v === undefined || v === null ? '' : String(v);
    return html ? escapeHtml(s) : s;
  });
}

export interface QueueEmailInput {
  to: string;
  subject: string;
  bodyHtml: string;
  templateId?: number | null;
  entityType?: string | null;
  entityId?: number | null;
  kind?: string | null;
  sentBy?: number | null;
}

export async function queueEmail(input: QueueEmailInput): Promise<number> {
  const [id] = await db('email_logs').insert({
    template_id: input.templateId ?? null,
    to_email: input.to,
    subject: input.subject.slice(0, 255),
    body_html: input.bodyHtml,
    status: 'queued',
    entity_type: input.entityType ?? null,
    entity_id: input.entityId ?? null,
    kind: input.kind ?? null,
    sent_by: input.sentBy ?? null,
  });
  await enqueue('email.send', { logId: id });
  return id;
}

/** Find the best template: service-specific first, then generic (service_id NULL). */
export async function findTemplate(key: string, serviceId?: number | null) {
  if (serviceId) {
    const t = await db('email_templates')
      .where({ tpl_key: key, service_id: serviceId, is_active: 1 })
      .whereNull('deleted_at')
      .first();
    if (t) return t;
  }
  return db('email_templates').where({ tpl_key: key, is_active: 1 }).whereNull('service_id').whereNull('deleted_at').first();
}

export async function queueTemplatedEmail(opts: {
  template?: any | null;
  templateKey?: string;
  serviceId?: number | null;
  to: string;
  vars: Record<string, unknown>;
  entityType?: string;
  entityId?: number;
  kind?: string;
  sentBy?: number | null;
  fallbackSubject?: string;
  fallbackBody?: string;
}): Promise<number | null> {
  const tpl = opts.template ?? (opts.templateKey ? await findTemplate(opts.templateKey, opts.serviceId) : null);
  let subject: string;
  let body: string;
  if (tpl) {
    subject = renderString(tpl.subject, opts.vars, false);
    body = renderString(tpl.body_html, opts.vars, true);
  } else if (opts.fallbackSubject) {
    subject = renderString(opts.fallbackSubject, opts.vars, false);
    body = renderString(opts.fallbackBody ?? '', opts.vars, true);
  } else {
    log.warn('email template missing, nothing sent', { key: opts.templateKey });
    return null;
  }
  return queueEmail({
    to: opts.to,
    subject,
    bodyHtml: body,
    templateId: tpl?.id ?? null,
    entityType: opts.entityType,
    entityId: opts.entityId,
    kind: opts.kind ?? opts.templateKey,
    sentBy: opts.sentBy,
  });
}

async function deliver(logId: number) {
  const row = await db('email_logs').where({ id: logId }).first();
  if (!row) return;
  if (row.status === 'sent') return;
  const t = getTransport();
  try {
    if (!t) {
      // Test mode: nothing is delivered. Say so honestly instead of pretending it was sent.
      log.info('EMAIL (console transport - NOT delivered)', { to: row.to_email, subject: row.subject });
      await db('email_logs').where({ id: logId }).update({
        status: 'logged', sent_at: new Date(), provider_message_id: `console-${logId}`,
        error: 'Test mode: not delivered (EMAIL_TRANSPORT=console)',
      });
      return;
    }
    const info = await t.sendMail({
      from: config.EMAIL_FROM,
      to: row.to_email,
      subject: row.subject,
      html: row.body_html ?? '',
    });
    await db('email_logs').where({ id: logId }).update({
      status: 'sent', sent_at: new Date(), provider_message_id: info.messageId, error: null,
    });
  } catch (err: any) {
    await db('email_logs').where({ id: logId }).update({ status: 'failed', error: String(err?.message ?? err).slice(0, 500) });
    throw err; // let the job queue retry with backoff
  }
}

export function registerEmailJobs() {
  registerHandler('email.send', async (payload) => deliver(payload.logId));
}
