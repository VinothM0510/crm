import { db } from '../../db/knex';
import { bus } from '../../core/events';
import { fullName } from '../../core/util';
import { getSetting } from '../../core/settings';
import { notify, managerIds } from '../email/notifications.service';

/**
 * Event subscribers: new features hook in here instead of editing core code.
 * Notifications are in-app; owners also get an email copy (respecting their preferences).
 */
async function leadInfo(leadId: number) {
  return db('leads as l').join('contacts as c', 'c.id', 'l.contact_id').where('l.id', leadId)
    .select('l.id', 'l.title', 'l.owner_id', 'l.priority', 'l.expected_value', 'l.status', 'c.first_name', 'c.last_name', 'c.email', 'c.phone_e164').first();
}

export function registerSubscribers() {
  bus.on('lead.assigned', async ({ leadId, ownerId, actorId }) => {
    const lead = await leadInfo(leadId);
    if (!lead) return;
    if (ownerId !== actorId) {
      await notify({
        userId: ownerId, type: 'lead_assigned', title: `New lead assigned: ${lead.title}`,
        body: `${fullName(lead)}${lead.email ? ` · ${lead.email}` : ''}${lead.phone_e164 ? ` · ${lead.phone_e164}` : ''}`, link: `/leads/${leadId}`, email: true,
      });
    }
    // managers are copied for high-value or urgent leads
    const { highValueThreshold } = await getSetting<{ highValueThreshold: number }>('leads');
    if (lead.priority === 'urgent' || (lead.expected_value && Number(lead.expected_value) >= highValueThreshold)) {
      for (const m of await managerIds()) if (m !== ownerId && m !== actorId) await notify({ userId: m, type: 'high_value_lead', title: `High-value lead: ${lead.title}`, link: `/leads/${leadId}` });
    }
  });

  bus.on('lead.unassigned', async ({ leadId }) => {
    const lead = await leadInfo(leadId);
    if (!lead) return;
    for (const m of await managerIds()) {
      await notify({ userId: m, type: 'lead_unassigned', title: `Unassigned lead: ${lead.title}`, body: 'No one matched the assignment rules. Please assign an owner.', link: `/leads/${leadId}`, email: true });
    }
  });

  bus.on('lead.returning_visitor', async ({ leadId }) => {
    const lead = await leadInfo(leadId);
    if (!lead) return;
    const targets = lead.owner_id ? [lead.owner_id] : await managerIds();
    for (const u of targets) {
      await notify({ userId: u, type: 'returning_visitor', title: `Returning visitor: ${fullName(lead)}`, body: 'They submitted another enquiry. See the latest message on the lead.', link: `/leads/${leadId}`, email: true });
    }
  });

  bus.on('lead.sla_breached', async ({ leadId }) => {
    const lead = await leadInfo(leadId);
    if (!lead) return;
    const policy = await db('sla_policies').where({ is_active: 1 }).orderBy('id').first();
    const targets = new Set<number>(await managerIds());
    if (lead.owner_id) targets.add(lead.owner_id);
    if (policy?.escalate_to) targets.add(policy.escalate_to);
    for (const u of targets) {
      await notify({ userId: u, type: 'sla_breach', title: `First-response SLA breached: ${lead.title}`, body: 'This lead has not been contacted within the SLA.', link: `/leads/${leadId}`, email: true });
    }
  });

  bus.on('deal.won', async ({ dealId, actorId }) => {
    const deal = await db('deals').where({ id: dealId }).first();
    if (!deal) return;
    // Phase 4 hook: project/onboarding handoff subscribes here. For now managers are told.
    for (const m of await managerIds()) if (m !== actorId) await notify({ userId: m, type: 'deal_won', title: `Deal won: ${deal.title}`, link: `/deals/${dealId}` });
  });

  bus.on('followup.due', async ({ followUpId }) => {
    const f = await db('follow_ups').where({ id: followUpId }).first();
    if (!f || f.status !== 'pending') return;
    const label =
      f.entity_type === 'lead'
        ? (await db('leads').where({ id: f.entity_id }).first())?.title
        : (await db('deals').where({ id: f.entity_id }).first())?.title;
    await notify({
      userId: f.assigned_to, type: 'followup_due', title: `Follow-up due (${f.type}): ${label ?? 'record'}`, body: f.notes ?? undefined,
      link: f.entity_type === 'lead' ? `/leads/${f.entity_id}` : `/deals/${f.entity_id}`, email: true,
    });
  });

  bus.on('task.due', async ({ taskId }) => {
    const t = await db('tasks').where({ id: taskId }).first();
    if (!t || ['done', 'cancelled'].includes(t.status)) return;
    await notify({ userId: t.assigned_to, type: 'task_due', title: `Task due: ${t.title}`, link: '/tasks', email: true });
  });
}
