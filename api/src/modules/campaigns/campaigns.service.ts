import { db } from '../../db/knex';
import { unsubscribeToken, verifyUnsubscribeToken, unsubscribeUrl } from '../email/unsubscribe';
import { AuthCtx } from '../../core/context';
import { registerHandler, enqueue } from '../../core/jobs';
import { log } from '../../core/logger';
import { escapeHtml, fullName } from '../../core/util';
import { getSetting } from '../../core/settings';
import { logActivity } from '../../core/activity';
import { baseLeadQuery, applyLeadFilters } from '../leads/leads.routes';
import { queueEmail, renderString } from '../email/email.service';

/** Whitelisted lead filters a campaign audience may use (same names as the Leads page filters). */
export const AUDIENCE_KEYS = ['mainSource', 'source', 'service', 'status', 'owner', 'from', 'to', 'tag', 'campaign', 'priority', 'q', 'open'] as const;

export function cleanFilters(input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (input && typeof input === 'object') {
    for (const k of AUDIENCE_KEYS) {
      const v = (input as any)[k];
      if (v !== undefined && v !== null && String(v) !== '') out[k] = Array.isArray(v) ? v.join(',') : String(v);
    }
  }
  return out;
}

export { unsubscribeToken, verifyUnsubscribeToken, unsubscribeUrl };

// ---------------------------------------------------------------- audience
export interface Audience {
  matching: number; // contacts matching the filters
  eligible: number; // ...that have an email and have not unsubscribed
  noEmail: number;
  optedOut: number;
  sample: Array<{ contactId: number; leadId: number; name: string; email: string; project: string | null }>;
}

/** One row per contact (their latest matching lead), scoped to what the sender may see. */
async function audienceRows(auth: AuthCtx, filters: Record<string, string>) {
  const qb = baseLeadQuery()
    .whereNot('l.status', 'Duplicate')
    .groupBy('l.contact_id', 'c.email', 'c.first_name', 'c.last_name', 'c.email_opt_out', 'sv.name')
    .select('l.contact_id', 'c.email', 'c.first_name', 'c.last_name', 'c.email_opt_out', 'sv.name as project')
    .max({ lead_id: 'l.id' });
  await applyLeadFilters(qb as any, { query: filters }, auth);
  return (await qb) as any[];
}

export async function previewAudience(auth: AuthCtx, filters: Record<string, string>): Promise<Audience> {
  const rows = await audienceRows(auth, filters);
  // a contact can appear once per project; keep the latest lead
  const byContact = new Map<number, any>();
  for (const r of rows) if (!byContact.has(r.contact_id) || r.lead_id > byContact.get(r.contact_id).lead_id) byContact.set(r.contact_id, r);
  const all = [...byContact.values()];
  const noEmail = all.filter((r) => !r.email).length;
  const optedOut = all.filter((r) => r.email && r.email_opt_out).length;
  const eligible = all.filter((r) => r.email && !r.email_opt_out);
  return {
    matching: all.length, eligible: eligible.length, noEmail, optedOut,
    sample: eligible.slice(0, 8).map((r) => ({ contactId: r.contact_id, leadId: r.lead_id, name: fullName(r), email: r.email, project: r.project })),
  };
}

export async function eligibleRecipients(auth: AuthCtx, filters: Record<string, string>) {
  const rows = await audienceRows(auth, filters);
  const byContact = new Map<number, any>();
  for (const r of rows) if (!byContact.has(r.contact_id) || r.lead_id > byContact.get(r.contact_id).lead_id) byContact.set(r.contact_id, r);
  return [...byContact.values()].filter((r) => r.email && !r.email_opt_out);
}

// ---------------------------------------------------------------- rendering
export async function renderCampaign(campaign: { subject: string; body_html: string }, ctx: { contactId: number; leadId?: number | null; ownerName?: string | null; project?: string | null; firstName: string; name: string }) {
  const company = await getSetting<{ name: string }>('company');
  const unsub = unsubscribeUrl(ctx.contactId);
  const vars = { first_name: ctx.firstName, name: ctx.name, project: ctx.project ?? '', company_name: company.name, owner_name: ctx.ownerName ?? '', unsubscribe_link: unsub };
  const footer =
    `<hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px">` +
    `<p style="font-size:12px;color:#6b7280;line-height:1.5">You are receiving this email because you enquired with ${escapeHtml(company.name)}. ` +
    `If you no longer wish to receive such emails, <a href="${escapeHtml(unsub)}">unsubscribe here</a>.</p>`;
  // A design with its own {{unsubscribe_link}} keeps its own footer; otherwise ours goes inside the page.
  let html = renderString(campaign.body_html, vars, true);
  if (!/\{\{\s*unsubscribe_link\s*\}\}/.test(campaign.body_html)) {
    html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, () => `${footer}</body>`) : html + footer;
  }
  return { subject: renderString(campaign.subject, vars, false), html };
}

// ---------------------------------------------------------------- sending (background, in small batches)
const BATCH = 40;
const BATCH_DELAY_SECONDS = 20;

async function sendBatch(campaignId: number) {
  const c = await db('campaigns').where({ id: campaignId }).first();
  if (!c || c.status !== 'sending') return;
  const rows = await db('campaign_recipients').where({ campaign_id: campaignId, status: 'queued' }).orderBy('id').limit(BATCH);

  for (const r of rows) {
    try {
      const contact = await db('contacts').where({ id: r.contact_id }).first();
      // honour unsubscribes that happened after the campaign was started
      if (!contact || contact.email_opt_out || !contact.email) {
        await db('campaign_recipients').where({ id: r.id }).update({ status: 'skipped', error: 'Unsubscribed or no email' });
        continue;
      }
      const lead = r.lead_id ? await db('leads as l').leftJoin('services as s', 's.id', 'l.service_id').leftJoin('users as o', 'o.id', 'l.owner_id').where('l.id', r.lead_id).select('l.id', 's.name as project', 'o.name as owner_name').first() : null;
      const mail = await renderCampaign(c, { contactId: contact.id, leadId: lead?.id, ownerName: lead?.owner_name, project: lead?.project, firstName: contact.first_name, name: fullName(contact) });
      const logId = await queueEmail({ to: contact.email, subject: mail.subject, bodyHtml: mail.html, templateId: c.template_id, entityType: lead ? 'lead' : 'contact', entityId: lead?.id ?? contact.id, kind: 'campaign', sentBy: c.created_by });
      await db('campaign_recipients').where({ id: r.id }).update({ status: 'sent', email_log_id: logId, sent_at: new Date() });
      if (lead) await logActivity({ entityType: 'lead', entityId: lead.id, actorId: c.created_by, type: 'campaign_email', summary: `Campaign "${c.name}": ${mail.subject}`, metadata: { campaignId, emailLogId: logId } });
    } catch (e: any) {
      await db('campaign_recipients').where({ id: r.id }).update({ status: 'failed', error: String(e?.message ?? e).slice(0, 500) });
    }
  }
  await refreshCounts(campaignId);
  const left = await db('campaign_recipients').where({ campaign_id: campaignId, status: 'queued' }).count({ n: '*' }).first();
  if (Number((left as any).n) > 0) {
    await enqueue('campaign.send', { campaignId }, { runAt: new Date(Date.now() + BATCH_DELAY_SECONDS * 1000) });
  } else {
    await db('campaigns').where({ id: campaignId }).update({ status: 'sent', finished_at: new Date() });
    log.info('campaign finished', { campaignId });
  }
}

export async function refreshCounts(campaignId: number) {
  const rows = await db('campaign_recipients').where({ campaign_id: campaignId }).groupBy('status').select('status').count({ n: '*' });
  const m = Object.fromEntries(rows.map((r: any) => [r.status, Number(r.n)]));
  await db('campaigns').where({ id: campaignId }).update({ sent_count: m.sent ?? 0, failed_count: m.failed ?? 0, skipped_count: m.skipped ?? 0 });
}

export function registerCampaignJobs() {
  registerHandler('campaign.send', async (payload) => sendBatch(payload.campaignId));
}
