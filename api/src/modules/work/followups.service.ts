import { db, Tx } from '../../db/knex';
import { uuid } from '../../core/util';
import { logActivity, EntityType } from '../../core/activity';
import { getSetting } from '../../core/settings';

/** "19 Dec 2026, 10:00 am" in the company time zone: 12-hour clock with am / pm. */
export async function friendlyTime(d: Date): Promise<string> {
  const tz = (await getSetting<{ timezone?: string }>('company'))?.timezone || 'Asia/Kolkata';
  try {
    return new Intl.DateTimeFormat('en-IN', { timeZone: tz, day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).format(d).replace(/\b(am|pm)\b/, (m) => m.toUpperCase());
  } catch {
    return d.toISOString();
  }
}

export interface NewFollowUp {
  entityType: 'lead' | 'deal';
  entityId: number;
  assignedTo: number;
  dueAt: Date;
  type?: 'call' | 'email' | 'meeting' | 'whatsapp' | 'site_visit';
  notes?: string | null;
  createdBy?: number | null;
}

const table = (t: string) => (t === 'lead' ? 'leads' : 'deals');

/** Keep leads/deals.next_follow_up_at equal to the earliest pending follow-up. */
export async function recomputeNextFollowUp(tx: Tx, entityType: 'lead' | 'deal', entityId: number) {
  const row = await tx('follow_ups')
    .where({ entity_type: entityType, entity_id: entityId, status: 'pending' })
    .whereNull('deleted_at')
    .min({ next: 'due_at' })
    .first();
  await tx(table(entityType)).where({ id: entityId }).update({ next_follow_up_at: (row as any)?.next ?? null });
}

export async function createFollowUp(tx: Tx, f: NewFollowUp): Promise<number> {
  const [id] = await tx('follow_ups').insert({
    uuid: uuid(),
    entity_type: f.entityType,
    entity_id: f.entityId,
    assigned_to: f.assignedTo,
    due_at: f.dueAt,
    type: f.type ?? 'call',
    notes: f.notes ?? null,
    status: 'pending',
    created_by: f.createdBy ?? null,
    updated_by: f.createdBy ?? null,
  });
  await recomputeNextFollowUp(tx, f.entityType, f.entityId);
  await logActivity(
    {
      entityType: f.entityType as EntityType,
      entityId: f.entityId,
      actorId: f.createdBy ?? null,
      type: 'followup_scheduled',
      summary: `Follow-up scheduled (${f.type ?? 'call'}) for ${await friendlyTime(f.dueAt)}`,
      metadata: { followUpId: id, dueAt: f.dueAt.toISOString() },
    },
    tx,
  );
  return id;
}

/** Remove pending follow-ups when a lead/deal reaches a closed state. */
export async function clearPendingFollowUps(tx: Tx, entityType: 'lead' | 'deal', entityId: number) {
  await tx('follow_ups')
    .where({ entity_type: entityType, entity_id: entityId, status: 'pending' })
    .whereNull('deleted_at')
    .update({ deleted_at: new Date() });
  await tx(table(entityType)).where({ id: entityId }).update({ next_follow_up_at: null });
}
