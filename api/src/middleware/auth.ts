import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { db } from '../db/knex';
import { AuthCtx } from '../core/context';
import { unauthorized } from '../core/errors';
import { Scope } from '../core/permissions';
import { cleanPageAccess, effectivePages, withPageAccess } from '../core/pages';
import { parseJson } from '../core/util';

export interface AccessTokenPayload {
  sub: string; // user id
}

export function signAccessToken(userId: number): string {
  return jwt.sign({ sub: String(userId) } satisfies AccessTokenPayload, config.JWT_ACCESS_SECRET, {
    algorithm: 'HS256',
    expiresIn: config.ACCESS_TOKEN_TTL as jwt.SignOptions['expiresIn'],
  });
}

export async function loadAuthContext(userId: number, ip?: string): Promise<AuthCtx | null> {
  const user = await db('users as u')
    .join('roles as r', 'r.id', 'u.role_id')
    .where('u.id', userId)
    .where('u.is_active', 1)
    .whereNull('u.deleted_at')
    .select('u.id', 'u.uuid', 'u.name', 'u.email', 'u.role_id', 'u.team_id', 'u.page_access', 'r.name as role_name')
    .first();
  if (!user) return null;
  const rows = await db('role_permissions as rp')
    .join('permissions as p', 'p.id', 'rp.permission_id')
    .where('rp.role_id', user.role_id)
    .select('p.perm_key', 'rp.scope');
  const all: Record<string, Scope> = {};
  for (const r of rows) all[r.perm_key] = r.scope;
  const pageAccess = cleanPageAccess(parseJson(user.page_access, null));
  const perms = withPageAccess(all, pageAccess, user.role_name);
  return {
    userId: user.id,
    uuid: user.uuid,
    name: user.name,
    email: user.email,
    roleId: user.role_id,
    roleName: user.role_name,
    teamId: user.team_id,
    perms,
    pages: effectivePages(all, pageAccess, user.role_name),
    ip,
  };
}

/** Verifies the bearer token and loads the user's permissions once per request. */
export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  try {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw unauthorized();
    let payload: AccessTokenPayload;
    try {
      payload = jwt.verify(header.slice(7), config.JWT_ACCESS_SECRET, { algorithms: ['HS256'] }) as AccessTokenPayload;
    } catch (e: any) {
      throw unauthorized(e?.name === 'TokenExpiredError' ? 'Access token expired' : 'Invalid token', 'TOKEN_INVALID');
    }
    const ctx = await loadAuthContext(Number(payload.sub), req.ip);
    if (!ctx) throw unauthorized('Account is disabled or no longer exists', 'ACCOUNT_DISABLED');
    req.auth = ctx;
    next();
  } catch (err) {
    next(err);
  }
}
