import { db, Tx } from '../db/knex';
import { AuthCtx } from './context';
import { toJson } from './util';
import { log } from './logger';

const REDACT = new Set(['password_hash', 'token_hash', 'key_hash', 'password']);

function redact(obj: unknown): unknown {
  if (!obj || typeof obj !== 'object') return obj;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) out[k] = REDACT.has(k) ? '[redacted]' : v;
  return out;
}

/** Records who did what, when. Never throws - auditing must not break the business action. */
export async function audit(
  actor: AuthCtx | { userId: number | null; ip?: string } | null,
  action: string,
  entityType: string,
  entityId: number | null,
  before?: unknown,
  after?: unknown,
  tx: Tx = db,
) {
  try {
    await tx('audit_logs').insert({
      user_id: actor?.userId ?? null,
      action,
      entity_type: entityType,
      entity_id: entityId,
      before_data: toJson(redact(before)),
      after_data: toJson(redact(after)),
      ip: actor && 'ip' in actor ? actor.ip ?? null : null,
    });
  } catch (err: any) {
    log.error('audit write failed', { action, entityType, entityId, error: err?.message });
  }
}
