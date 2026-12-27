import { Knex } from 'knex';
import { db } from '../db/knex';
import { AuthCtx, has, scopeUserIds, applyScope } from './context';
import { notFound } from './errors';
import { EntityType } from './activity';

/** Contacts are visible when they are yours, you created them, or they belong to a lead/deal you own. */
export function scopeContacts<T extends Knex.QueryBuilder>(qb: T, ids: number[] | null, alias = 'c'): T {
  if (ids === null) return qb;
  const list = ids.length ? ids : [0];
  qb.where(function () {
    this.whereIn(`${alias}.owner_id`, list)
      .orWhereIn(`${alias}.created_by`, list)
      .orWhereIn(`${alias}.id`, db('leads').select('contact_id').whereIn('owner_id', list).whereNull('deleted_at'))
      .orWhereIn(`${alias}.id`, db('deals').select('contact_id').whereIn('owner_id', list).whereNull('deleted_at'));
  });
  return qb;
}

export function scopeCompanies<T extends Knex.QueryBuilder>(qb: T, ids: number[] | null, alias = 'co'): T {
  if (ids === null) return qb;
  const list = ids.length ? ids : [0];
  qb.where(function () {
    this.whereIn(`${alias}.owner_id`, list)
      .orWhereIn(`${alias}.created_by`, list)
      .orWhereIn(`${alias}.id`, db('deals').select('company_id').whereIn('owner_id', list).whereNotNull('company_id').whereNull('deleted_at'))
      .orWhereIn(`${alias}.id`, db('leads').select('company_id').whereIn('owner_id', list).whereNotNull('company_id').whereNull('deleted_at'))
      .orWhereIn(`${alias}.id`, db('contacts').select('company_id').whereIn('owner_id', list).whereNotNull('company_id').whereNull('deleted_at'));
  });
  return qb;
}

const TABLE: Record<EntityType, { table: string; view: string }> = {
  lead: { table: 'leads', view: 'leads:view' },
  contact: { table: 'contacts', view: 'contacts:view' },
  company: { table: 'companies', view: 'companies:view' },
  deal: { table: 'deals', view: 'deals:view' },
};

export const isEntityType = (s: unknown): s is EntityType => typeof s === 'string' && s in TABLE;

/**
 * Load a record the caller may access under `perm` (defaults to the module's view permission),
 * or throw 404. Records outside the caller's data scope look exactly like missing ones.
 */
export async function getEntityScoped(auth: AuthCtx, type: EntityType, id: number | string, perm?: string) {
  const cfg = TABLE[type];
  const p = perm ?? cfg.view;
  const ids = await scopeUserIds(auth, p); // throws 403 when the permission itself is missing
  const qb = db(`${cfg.table} as t`).where('t.id', id).whereNull('t.deleted_at').select('t.*');
  if (type === 'contact') scopeContacts(qb, ids, 't');
  else if (type === 'company') scopeCompanies(qb, ids, 't');
  else applyScope(qb, ids, 't.owner_id', type === 'lead' && p === 'leads:view' && has(auth, 'leads:queue'));
  const row = await qb.first();
  if (!row) throw notFound(type[0].toUpperCase() + type.slice(1));
  return row;
}

/** Hide monetary values from roles without deals:value (e.g. Marketing). */
export function maskValues<T extends Record<string, any>>(auth: AuthCtx, row: T, fields = ['expected_value', 'value']): T {
  if (has(auth, 'deals:value')) return row;
  const out: Record<string, any> = { ...row };
  for (const f of fields) if (f in out) delete out[f];
  return out as T;
}
