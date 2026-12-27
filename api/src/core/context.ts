import { Request, Response, NextFunction, RequestHandler } from 'express';
import { z, ZodTypeAny } from 'zod';
import { Knex } from 'knex';
import { Scope } from './permissions';

import { forbidden, unauthorized, badRequest } from './errors';
import { db } from '../db/knex';

export interface AuthCtx {
  userId: number;
  uuid: string;
  name: string;
  email: string;
  roleId: number;
  roleName: string;
  teamId: number | null;
  perms: Record<string, Scope>;
  /** every page this person can open: the role's pages plus extra pages given on the Users screen */
  pages: string[];
  ip?: string;
  /** cached per request */
  _teamUserIds?: number[];
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthCtx;
    }
  }
}

export const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) =>
    fn(req, res, next).catch(next);

export const getAuth = (req: Request): AuthCtx => {
  if (!req.auth) throw unauthorized();
  return req.auth;
};

export const has = (auth: AuthCtx, perm: string) => perm in auth.perms;

export function requirePerm(...perms: string[]): RequestHandler {
  return (req, _res, next) => {
    const auth = req.auth;
    if (!auth) return next(unauthorized());
    // any-of semantics
    if (!perms.some((p) => p in auth.perms)) return next(forbidden());
    next();
  };
}

/** Blocks a whole page's API for people who were not given that page (on top of the role's permissions). */
export function requirePage(page: string): RequestHandler {
  return (req, _res, next) => {
    const auth = req.auth;
    if (!auth) return next(unauthorized());
    if (!auth.pages.includes(page)) return next(forbidden());
    next();
  };
}

export function assertPerm(auth: AuthCtx, perm: string) {
  if (!(perm in auth.perms)) throw forbidden();
}

/**
 * Returns the user ids whose records the caller may see for a permission,
 * or null when the scope is "all". Throws 403 if the permission is missing.
 */
export async function scopeUserIds(auth: AuthCtx, perm: string): Promise<number[] | null> {
  const scope = auth.perms[perm];
  if (!scope) throw forbidden();
  if (scope === 'all') return null;
  if (scope === 'own' || !auth.teamId) return [auth.userId];
  if (!auth._teamUserIds) {
    const rows = await db('users').where({ team_id: auth.teamId }).whereNull('deleted_at').select('id');
    auth._teamUserIds = rows.map((r: any) => r.id as number);
    if (!auth._teamUserIds.includes(auth.userId)) auth._teamUserIds.push(auth.userId);
  }
  return auth._teamUserIds;
}

/** Add the owner-scope filter to a query. `ids === null` means unrestricted. */
export function applyScope<T extends Knex.QueryBuilder>(
  qb: T,
  ids: number[] | null,
  ownerColumn: string,
  includeUnassigned = false,
): T {
  if (ids === null) return qb;
  qb.where(function () {
    this.whereIn(ownerColumn, ids.length ? ids : [0]);
    if (includeUnassigned) this.orWhereNull(ownerColumn);
  });
  return qb;
}

// ---------------------------------------------------------------- validation & paging
export function parse<S extends ZodTypeAny>(schema: S, data: unknown): z.infer<S> {
  return schema.parse(data);
}

export interface PageParams {
  page: number;
  limit: number;
  offset: number;
  sort: string | null;
  q: string | null;
}

export function pageParams(req: Request): PageParams {
  const page = Math.max(1, parseInt(String(req.query.page ?? '1'), 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(String(req.query.limit ?? '25'), 10) || 25));
  const sort = typeof req.query.sort === 'string' && req.query.sort ? req.query.sort : null;
  const q = typeof req.query.q === 'string' && req.query.q.trim() ? req.query.q.trim() : null;
  return { page, limit, offset: (page - 1) * limit, sort, q };
}

/** Apply `sort=-created_at` style ordering against a whitelist of public names -> columns. */
export function applySort<T extends Knex.QueryBuilder>(
  qb: T,
  sort: string | null,
  allowed: Record<string, string>,
  fallback: [string, 'asc' | 'desc'],
): T {
  let col = fallback[0];
  let dir: 'asc' | 'desc' = fallback[1];
  if (sort) {
    const desc = sort.startsWith('-');
    const key = sort.replace(/^[-+]/, '');
    if (allowed[key]) {
      col = allowed[key];
      dir = desc ? 'desc' : 'asc';
    }
  }
  qb.orderBy(col, dir);
  // stable pagination
  qb.orderBy(fallback[0], 'desc');
  return qb;
}

export async function paginate(
  qb: Knex.QueryBuilder,
  p: PageParams,
  mapRow?: (r: any) => any,
): Promise<{ data: any[]; meta: { page: number; limit: number; total: number } }> {
  const countQb = qb.clone().clearSelect().clearOrder().count({ c: '*' }).first();
  const [totalRow, rows] = await Promise.all([countQb, qb.clone().limit(p.limit).offset(p.offset)]);
  const total = Number((totalRow as any)?.c ?? 0);
  return { data: mapRow ? rows.map(mapRow) : rows, meta: { page: p.page, limit: p.limit, total } };
}

export function idParam(req: Request, name = 'id'): string {
  const v = req.params[name];
  if (!v) throw badRequest(`Missing ${name}`);
  return v;
}

/** Parse a comma separated or repeated query value into an array of strings. */
export function qList(v: unknown): string[] {
  if (v === undefined || v === null || v === '') return [];
  const arr = Array.isArray(v) ? v : String(v).split(',');
  return arr.map((s) => String(s).trim()).filter(Boolean);
}
