import { db, Tx } from '../db/knex';
import { toJson } from './util';

export type EntityType = 'lead' | 'contact' | 'company' | 'deal';

export interface ActivityInput {
  entityType: EntityType;
  entityId: number;
  actorId?: number | null;
  type: string;
  summary: string;
  metadata?: Record<string, unknown> | null;
  occurredAt?: Date;
}

/**
 * Everything is an activity: status changes, notes, calls, emails, follow-ups and assignments all write
 * one row here. The timeline, the audit trail and the reports read from it.
 */
export async function logActivity(a: ActivityInput, tx: Tx = db) {
  const occurred = a.occurredAt ?? new Date();
  await tx('activities').insert({
    entity_type: a.entityType,
    entity_id: a.entityId,
    actor_id: a.actorId ?? null,
    type: a.type,
    summary: a.summary.slice(0, 500),
    metadata: toJson(a.metadata ?? null),
    occurred_at: occurred,
  });
  if (a.entityType === 'lead') {
    await tx('leads').where({ id: a.entityId }).update({ last_activity_at: occurred });
  }
}
