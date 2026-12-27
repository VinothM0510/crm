import { db } from '../../db/knex';
import { parseJson } from '../../core/util';
import { getSetting } from '../../core/settings';

export interface AssignContext {
  sourceId?: number | null;
  sourceType?: string | null;
  serviceId?: number | null;
  country?: string | null;
  expectedValue?: number | null;
}

interface Conditions {
  sourceIds?: number[];
  sourceTypes?: string[];
  serviceIds?: number[];
  countries?: string[];
  minValue?: number;
}

function matches(c: Conditions | null, ctx: AssignContext): boolean {
  if (!c) return true;
  if (c.sourceIds?.length && !(ctx.sourceId && c.sourceIds.includes(ctx.sourceId))) return false;
  if (c.sourceTypes?.length && !(ctx.sourceType && c.sourceTypes.includes(ctx.sourceType))) return false;
  if (c.serviceIds?.length && !(ctx.serviceId && c.serviceIds.includes(ctx.serviceId))) return false;
  if (c.countries?.length && !(ctx.country && c.countries.map((x) => x.toLowerCase()).includes(ctx.country.toLowerCase()))) return false;
  if (c.minValue && !((ctx.expectedValue ?? 0) >= c.minValue)) return false;
  return true;
}

/** Is `now` inside the user's own working hours (or the company's, if the user has none)? */
export async function isAvailable(user: { working_hours?: unknown }, now = new Date()): Promise<boolean> {
  const company = await getSetting<{ timezone: string }>('company');
  const hours = parseJson<{ start: string; end: string; days: number[] }>(user.working_hours, null);
  if (!hours) return true; // no personal hours configured -> always available
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: company.timezone || 'UTC', hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short' });
  const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
  const dayIdx = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  const hhmm = `${parts.hour === '24' ? '00' : parts.hour}:${parts.minute}`;
  return hours.days.includes(dayIdx) && hhmm >= hours.start && hhmm <= hours.end;
}

async function candidatePool(teamId?: number | null, serviceId?: number | null) {
  const q = db('users').where({ is_active: 1, receives_leads: 1 }).whereNull('deleted_at');
  if (teamId) q.where('team_id', teamId);
  const users = await q.select('id', 'working_hours');
  if (!serviceId || !users.length) return users;
  // Project rule: people assigned to this project get it. If nobody is, people with no project list (they handle all projects) get it.
  const rows = await db('user_services').whereIn('user_id', users.map((u: any) => u.id)).select('user_id', 'service_id');
  const hasAny = new Set(rows.map((r: any) => r.user_id));
  const forProject = new Set(rows.filter((r: any) => r.service_id === serviceId).map((r: any) => r.user_id));
  const assigned = users.filter((u: any) => forProject.has(u.id));
  return assigned.length ? assigned : users.filter((u: any) => !hasAny.has(u.id));
}

async function openLeadCounts(ids: number[]): Promise<Map<number, number>> {
  if (!ids.length) return new Map();
  const rows = await db('leads')
    .whereIn('owner_id', ids)
    .whereNull('deleted_at')
    .whereNotIn('status', ['Lost', 'Converted', 'Unqualified', 'Duplicate'])
    .groupBy('owner_id')
    .select('owner_id')
    .count({ c: '*' });
  return new Map(rows.map((r: any) => [r.owner_id, Number(r.c)]));
}

async function lastAssignedAt(ids: number[]): Promise<Map<number, number>> {
  if (!ids.length) return new Map();
  const rows = await db('leads').whereIn('owner_id', ids).groupBy('owner_id').select('owner_id').max({ last: 'assigned_at' });
  return new Map(rows.map((r: any) => [r.owner_id, r.last ? new Date(r.last).getTime() : 0]));
}

/** Prefer people who are on shift, but never leave a lead unassigned just because everyone is off hours. */
async function preferAvailable<T extends { working_hours?: unknown }>(users: T[]): Promise<T[]> {
  const flags = await Promise.all(users.map((u) => isAvailable(u)));
  const on = users.filter((_, i) => flags[i]);
  return on.length ? on : users;
}

async function pickRoundRobin(teamId?: number | null, serviceId?: number | null): Promise<number | null> {
  const pool = await preferAvailable(await candidatePool(teamId, serviceId));
  if (!pool.length) return null;
  const ids = pool.map((u: any) => u.id as number);
  const last = await lastAssignedAt(ids);
  ids.sort((a, b) => (last.get(a) ?? 0) - (last.get(b) ?? 0) || a - b); // least recently assigned first
  return ids[0];
}

async function pickLeastLoaded(teamId?: number | null, serviceId?: number | null): Promise<number | null> {
  const pool = await preferAvailable(await candidatePool(teamId, serviceId));
  if (!pool.length) return null;
  const ids = pool.map((u: any) => u.id as number);
  const [load, last] = await Promise.all([openLeadCounts(ids), lastAssignedAt(ids)]);
  ids.sort((a, b) => (load.get(a) ?? 0) - (load.get(b) ?? 0) || (last.get(a) ?? 0) - (last.get(b) ?? 0) || a - b);
  return ids[0];
}

/**
 * Pick an owner: first matching active rule (by priority), then the service's default team,
 * then round-robin across everyone who receives leads. Returns null -> goes to the unassigned queue.
 */
export async function pickOwner(ctx: AssignContext): Promise<{ ownerId: number | null; via: string }> {
  const rules = await db('assignment_rules').where({ is_active: 1 }).whereNull('deleted_at').orderBy('priority', 'asc').orderBy('id', 'asc');
  for (const r of rules) {
    if (!matches(parseJson<Conditions>(r.conditions, null), ctx)) continue;
    let owner: number | null = null;
    if (r.strategy === 'fixed') {
      const u = r.target_user_id ? await db('users').where({ id: r.target_user_id, is_active: 1 }).whereNull('deleted_at').first() : null;
      owner = u?.id ?? null;
    } else if (r.strategy === 'least_loaded') owner = await pickLeastLoaded(r.target_team_id, ctx.serviceId);
    else owner = await pickRoundRobin(r.target_team_id, ctx.serviceId);
    if (owner) return { ownerId: owner, via: `rule:${r.name}` };
  }
  if (ctx.serviceId) {
    const svc = await db('services').where({ id: ctx.serviceId }).first();
    if (svc?.default_owner_team) {
      const owner = await pickRoundRobin(svc.default_owner_team, ctx.serviceId);
      if (owner) return { ownerId: owner, via: 'service-team' };
    }
  }
  const owner = await pickRoundRobin(null, ctx.serviceId);
  return { ownerId: owner, via: owner ? 'round-robin' : 'unassigned' };
}
