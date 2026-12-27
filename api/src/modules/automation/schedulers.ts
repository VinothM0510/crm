import { db } from '../../db/knex';
import { registerRecurring, enqueue } from '../../core/jobs';
import { bus } from '../../core/events';
import { logActivity } from '../../core/activity';
import { getSetting } from '../../core/settings';
import { log } from '../../core/logger';
import { assignLead, changeLeadStatus } from '../leads/leads.service';
import { pickOwner } from './assignment.service';
import { managerIds, notify } from '../email/notifications.service';

// ---------------------------------------------------------------------------------------------
// business-hours maths (company timezone + business_hours setting)
// ---------------------------------------------------------------------------------------------
function tzOffsetMinutes(tz: string, at: Date): number {
  const dtf = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(dtf.formatToParts(at).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return Math.round((asUtc - at.getTime()) / 60_000);
}

const hm = (s: string) => {
  const [h, m] = s.split(':').map(Number);
  return h * 60 + m;
};

/** Minutes between two instants that fall inside business hours, in the company's timezone. */
export function businessMinutesBetween(from: Date, to: Date, hours: { start: string; end: string; days: number[] }, tz: string): number {
  if (to <= from) return 0;
  const offset = tzOffsetMinutes(tz, to) * 60_000;
  const a = from.getTime() + offset;
  const b = to.getTime() + offset;
  const startM = hm(hours.start);
  const endM = hm(hours.end);
  let total = 0;
  let day = Math.floor(a / 86_400_000) * 86_400_000; // local midnight (as UTC-shifted)
  for (let guard = 0; day < b && guard < 400; guard++, day += 86_400_000) {
    const dow = new Date(day).getUTCDay();
    if (!hours.days.includes(dow)) continue;
    const winStart = day + startM * 60_000;
    const winEnd = day + endM * 60_000;
    const overlap = Math.min(b, winEnd) - Math.max(a, winStart);
    if (overlap > 0) total += overlap / 60_000;
  }
  return Math.floor(total);
}

// ---------------------------------------------------------------------------------------------
async function slaCheck() {
  const policy = await db('sla_policies').where({ is_active: 1 }).orderBy('id').first();
  if (!policy) return;
  const hours = await getSetting<{ start: string; end: string; days: number[] }>('business_hours');
  const company = await getSetting<{ timezone: string }>('company');
  const candidates = await db('leads')
    .whereNull('deleted_at').whereNull('first_response_at').whereNull('sla_breached_at').whereIn('status', ['New', 'Assigned'])
    .where('created_at', '<', new Date(Date.now() - policy.first_response_minutes * 60_000))
    .orderBy('id').limit(200);

  for (const lead of candidates) {
    const reference = new Date(Math.max(new Date(lead.created_at).getTime(), lead.assigned_at ? new Date(lead.assigned_at).getTime() : 0));
    const elapsed = businessMinutesBetween(reference, new Date(), hours, company.timezone);
    if (elapsed < policy.first_response_minutes) continue;
    await db('leads').where({ id: lead.id }).update({ sla_breached_at: new Date() });
    await logActivity({ entityType: 'lead', entityId: lead.id, type: 'sla_breached', summary: `First-response SLA of ${policy.first_response_minutes} minutes breached` });
    bus.emit('lead.sla_breached', { leadId: lead.id });

    if (policy.auto_reassign && lead.owner_id) {
      // hand it to someone else; the SLA clock restarts from the new assignment
      const picked = await pickOwner({ sourceId: lead.source_id, serviceId: lead.service_id });
      if (picked.ownerId && picked.ownerId !== lead.owner_id) await assignLead(lead.id, picked.ownerId, null, { auto: true, note: 'SLA auto-reassign' });
    }
  }
}

async function followUpReminders() {
  const due = await db('follow_ups').where({ status: 'pending' }).whereNull('deleted_at').whereNull('reminded_at').where('due_at', '<=', new Date()).limit(200).select('id');
  for (const f of due) {
    const n = await db('follow_ups').where({ id: f.id }).whereNull('reminded_at').update({ reminded_at: new Date() });
    if (n) bus.emit('followup.due', { followUpId: f.id });
  }
  const tasks = await db('tasks').whereIn('status', ['open', 'in_progress']).whereNull('deleted_at').whereNull('reminded_at').whereNotNull('due_at').where('due_at', '<=', new Date()).limit(200).select('id');
  for (const t of tasks) {
    const n = await db('tasks').where({ id: t.id }).whereNull('reminded_at').update({ reminded_at: new Date() });
    if (n) bus.emit('task.due', { taskId: t.id });
  }
}

/** A nurtured lead returns to sales on its follow-up date. */
async function nurtureResurface() {
  const leads = await db('leads').where({ status: 'Nurturing' }).whereNull('deleted_at').whereNotNull('next_follow_up_at').where('next_follow_up_at', '<=', new Date()).limit(100);
  for (const lead of leads) {
    try {
      await changeLeadStatus(lead.id, { status: 'Contacted', reason: 'Nurture date reached - back with sales' }, null, {});
      const targets = lead.owner_id ? [lead.owner_id] : await managerIds();
      for (const u of targets) await notify({ userId: u, type: 'nurture_resurfaced', title: `Nurtured lead is back: ${lead.title}`, link: `/leads/${lead.id}`, email: true });
    } catch (e: any) {
      log.warn('nurture resurface failed', { leadId: lead.id, error: e?.message });
    }
  }
}

/** Safety net: an enquiry whose processing job never ran (crash between insert and enqueue) is re-queued. */
async function enquirySweep() {
  const stuck = await db('enquiries').where({ status: 'received' }).where('created_at', '<', new Date(Date.now() - 5 * 60_000)).limit(100).select('id');
  for (const e of stuck) await enqueue('enquiry.process', { enquiryId: e.id }, { uniqueKey: `enquiry.sweep:${e.id}`, maxAttempts: 8 });
}

async function cleanup() {
  await db('jobs').where({ status: 'done' }).whereNull('unique_key').where('updated_at', '<', new Date(Date.now() - 7 * 86_400_000)).del();
  await db('refresh_tokens').where('expires_at', '<', new Date(Date.now() - 7 * 86_400_000)).del();
  await db('password_resets').where('expires_at', '<', new Date(Date.now() - 7 * 86_400_000)).del();
}

export function registerSchedulers() {
  registerRecurring('sla.check', 60, slaCheck);
  registerRecurring('followup.reminders', 60, followUpReminders);
  registerRecurring('nurture.resurface', 300, nurtureResurface);
  registerRecurring('enquiry.sweep', 120, enquirySweep);
  registerRecurring('jobs.cleanup', 3600, cleanup);
}

// exported for tests
export const _internal = { slaCheck, followUpReminders, nurtureResurface, enquirySweep };
