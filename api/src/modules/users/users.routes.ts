import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { db } from '../../db/knex';
import {
  asyncHandler, getAuth, requirePerm, parse, pageParams, paginate, applySort, scopeUserIds, applyScope, has,
} from '../../core/context';
import { badRequest, conflict, forbidden, notFound } from '../../core/errors';
import { uuid, likeEscape, parseJson, toJson } from '../../core/util';
import { PAGE_KEYS, cleanPageAccess, extraPages, rolePages } from '../../core/pages';
import { audit } from '../../core/audit';
import { passwordSchema, BCRYPT_COST } from '../auth/auth.routes';
import { PERMISSIONS } from '../../core/permissions';
import { randomToken, sha256 } from '../../core/util';
import { issueResetOtp } from '../auth/otp.service';
import { CLOSED_STATUSES } from '../leads/leads.service';
import { queueEmail } from '../email/email.service';
import { config } from '../../config';
import { escapeHtml } from '../../core/util';

export const usersRouter = Router();

const userCols = [
  'u.id', 'u.uuid', 'u.name', 'u.email', 'u.phone', 'u.designation', 'u.role_id', 'u.team_id', 'u.is_active', 'u.receives_leads',
  'u.last_login_at', 'u.created_at', 'u.page_access', 'r.name as role_name', 't.name as team_name',
];

/** Turn the stored page_access text into a list (null = no limit) for the API. */
const withPages = (r: any) => { const { page_access, ...rest } = r; return { ...rest, pageAccess: cleanPageAccess(parseJson(page_access, null)) }; };

const baseQuery = () =>
  db('users as u').join('roles as r', 'r.id', 'u.role_id').leftJoin('teams as t', 't.id', 'u.team_id').whereNull('u.deleted_at');

/** Add each person's project list (serviceIds + serviceNames). Empty list = handles every project. */
async function withProjects(rows: any[]): Promise<any[]> {
  if (!rows.length) return [];
  const links = await db('user_services as us').join('services as s', 's.id', 'us.service_id')
    .whereIn('us.user_id', rows.map((r) => r.id)).whereNull('s.deleted_at').orderBy('s.name').select('us.user_id', 's.id', 's.name');
  return rows.map((row) => {
    const r = withPages(row);
    const mine = links.filter((l: any) => l.user_id === r.id);
    return { ...r, serviceIds: mine.map((l: any) => l.id as number), serviceNames: mine.map((l: any) => l.name as string) };
  });
}

async function setProjects(userId: number, serviceIds: number[]) {
  const ids = [...new Set(serviceIds)];
  if (ids.length) {
    const found = await db('services').whereIn('id', ids).whereNull('deleted_at').pluck('id');
    if (found.length !== ids.length) throw badRequest('One of the projects does not exist');
  }
  await db.transaction(async (trx) => {
    await trx('user_services').where({ user_id: userId }).delete();
    if (ids.length) await trx('user_services').insert(ids.map((service_id) => ({ user_id: userId, service_id })));
  });
}

/** Pages a role does not have by default are EXTRA access: only a Super Admin may give those (an Admin may keep ones already given).
 *  Returns what to store: the ticked list, or null when it is exactly the role's own pages. */
async function cleanExtras(auth: { roleName: string }, roleId: number, pageAccess: string[] | null | undefined, already: string[] | null): Promise<string[] | null> {
  const rows = await db('role_permissions as rp').join('permissions as p', 'p.id', 'rp.permission_id').where('rp.role_id', roleId).select('p.perm_key', 'rp.scope');
  const rolePerms = Object.fromEntries(rows.map((r: any) => [r.perm_key, r.scope]));
  const list = cleanPageAccess(pageAccess);
  if (!list) return null;
  const fresh = extraPages(rolePerms, list).filter((k) => !(already ?? []).includes(k));
  if (fresh.length && auth.roleName !== 'Super Admin') throw forbidden('Only a Super Admin can give a page that the role does not have');
  const own = rolePages(rolePerms);
  return list.length === own.length && own.every((k) => list.includes(k)) ? null : list;
}

async function isSuperAdmin(roleId: number) {
  const r = await db('roles').where({ id: roleId }).first();
  return r?.name === 'Super Admin';
}

usersRouter.get(
  '/users',
  requirePerm('users:view', 'users:manage', 'leads:assign'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const p = pageParams(req);
    const qb = baseQuery().select(userCols);
    // Without users:manage, a caller only sees their own team (enough to assign leads / pick owners).
    if (!has(auth, 'users:manage')) {
      const perm = has(auth, 'users:view') ? 'users:view' : 'leads:assign';
      const ids = await scopeUserIds(auth, perm);
      applyScope(qb, ids, 'u.id');
    }
    if (p.q) qb.where((b) => b.where('u.name', 'like', `%${likeEscape(p.q!)}%`).orWhere('u.email', 'like', `%${likeEscape(p.q!)}%`));
    if (req.query.active === 'true') qb.where('u.is_active', 1);
    if (req.query.roleId) qb.where('u.role_id', Number(req.query.roleId));
    if (req.query.teamId) qb.where('u.team_id', Number(req.query.teamId));
    applySort(qb, p.sort, { name: 'u.name', email: 'u.email', created_at: 'u.created_at', last_login_at: 'u.last_login_at' }, ['u.id', 'desc']);
    const page = await paginate(qb, p);
    res.json({ ...page, data: await withProjects(page.data as any[]) });
  }),
);

const createUser = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().toLowerCase().email(),
  /** Leave empty and the person gets a 6-digit code by email to choose their own password. */
  password: passwordSchema.optional(),
  phone: z.string().trim().max(32).nullable().optional(),
  designation: z.string().trim().max(80).nullable().optional(),
  roleId: z.number().int().positive(),
  teamId: z.number().int().positive().nullable().optional(),
  serviceIds: z.array(z.number().int().positive()).max(200).optional(),
  /** pages ticked for this person; empty or null = the role's own pages. Pages beyond the role (extra access) need a Super Admin */
  pageAccess: z.array(z.enum(PAGE_KEYS as [string, ...string[]])).max(50).nullable().optional(),
  receivesLeads: z.boolean().optional(),
  mustChangePassword: z.boolean().optional(),
});

usersRouter.post(
  '/users',
  requirePerm('users:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(createUser, req.body);
    if ((await isSuperAdmin(b.roleId)) && auth.roleName !== 'Super Admin') throw forbidden('Only a Super Admin can create Super Admins');
    if (!(await db('roles').where({ id: b.roleId }).first())) throw badRequest('Unknown role');
    const extras = await cleanExtras(auth, b.roleId, b.pageAccess, null);
    if (await db('users').where({ email: b.email }).first()) throw conflict('A user with this email already exists', null, 'EMAIL_TAKEN');
    const invite = !b.password; // no password given: random one nobody knows + emailed code
    const [id] = await db('users').insert({
      uuid: uuid(), name: b.name, email: b.email, password_hash: await bcrypt.hash(b.password ?? randomToken(24), BCRYPT_COST),
      phone: b.phone ?? null, designation: b.designation || null, role_id: b.roleId, team_id: b.teamId ?? null,
      receives_leads: b.receivesLeads ? 1 : 0,
      page_access: toJson(extras),
      must_change_password: b.mustChangePassword || invite ? 1 : 0,
      created_by: auth.userId, updated_by: auth.userId,
    });
    if (b.serviceIds?.length) await setProjects(id, b.serviceIds);
    await audit(auth, 'user.create', 'user', id, null, { email: b.email, roleId: b.roleId, serviceIds: b.serviceIds ?? [] });
    if (invite) await issueResetOtp({ id, name: b.name, email: b.email }, { minutes: 24 * 60, reason: 'invite' });
    res.status(201).json({ data: (await withProjects([await baseQuery().select(userCols).where('u.id', id).first()]))[0] });
  }),
);

usersRouter.get(
  '/users/:id',
  requirePerm('users:manage', 'users:view'),
  asyncHandler(async (req, res) => {
    const u = await baseQuery().select(userCols).where('u.id', req.params.id).first();
    if (!u) throw notFound('User');
    res.json({ data: (await withProjects([u]))[0] });
  }),
);

usersRouter.patch(
  '/users/:id',
  requirePerm('users:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(
      createUser.partial().omit({ password: true, email: true }).extend({ isActive: z.boolean().optional() }),
      req.body,
    );
    const existing = await db('users').where({ id: req.params.id }).whereNull('deleted_at').first();
    if (!existing) throw notFound('User');
    if ((await isSuperAdmin(existing.role_id)) && auth.roleName !== 'Super Admin') throw forbidden('Admins cannot edit Super Admins');
    if (b.roleId !== undefined) {
      if ((await isSuperAdmin(b.roleId)) && auth.roleName !== 'Super Admin') throw forbidden('Only a Super Admin can grant Super Admin');
      if (b.roleId !== existing.role_id && existing.id === auth.userId) throw badRequest('You cannot change your own role');
      if (!(await db('roles').where({ id: b.roleId }).first())) throw badRequest('Unknown role');
    }
    if (b.isActive === false && existing.id === auth.userId) throw badRequest('You cannot deactivate yourself');
    const patch: Record<string, unknown> = { updated_by: auth.userId };
    if (b.name !== undefined) patch.name = b.name;
    if (b.phone !== undefined) patch.phone = b.phone;
    if (b.designation !== undefined) patch.designation = b.designation || null;
    if (b.roleId !== undefined) patch.role_id = b.roleId;
    if (b.teamId !== undefined) patch.team_id = b.teamId;
    if (b.receivesLeads !== undefined) patch.receives_leads = b.receivesLeads ? 1 : 0;
    if (b.pageAccess !== undefined) patch.page_access = toJson(await cleanExtras(auth, b.roleId ?? existing.role_id, b.pageAccess, cleanPageAccess(parseJson(existing.page_access, null))));
    if (b.isActive !== undefined) patch.is_active = b.isActive ? 1 : 0;
    if (b.mustChangePassword !== undefined) patch.must_change_password = b.mustChangePassword ? 1 : 0;
    await db('users').where({ id: existing.id }).update(patch);
    if (b.serviceIds !== undefined) await setProjects(existing.id, b.serviceIds);
    if (b.isActive === false) await db('refresh_tokens').where({ user_id: existing.id }).whereNull('revoked_at').update({ revoked_at: new Date() });
    await audit(auth, b.roleId !== undefined && b.roleId !== existing.role_id ? 'user.role_change' : 'user.update', 'user', existing.id,
      { role_id: existing.role_id, team_id: existing.team_id, is_active: existing.is_active }, { ...patch, serviceIds: b.serviceIds });
    res.json({ data: (await withProjects([await baseQuery().select(userCols).where('u.id', existing.id).first()]))[0] });
  }),
);

usersRouter.post(
  '/users/:id/deactivate',
  requirePerm('users:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const existing = await db('users').where({ id: req.params.id }).whereNull('deleted_at').first();
    if (!existing) throw notFound('User');
    if (existing.id === auth.userId) throw badRequest('You cannot deactivate yourself');
    if ((await isSuperAdmin(existing.role_id)) && auth.roleName !== 'Super Admin') throw forbidden('Admins cannot edit Super Admins');
    await db('users').where({ id: existing.id }).update({ is_active: 0, updated_by: auth.userId });
    await db('refresh_tokens').where({ user_id: existing.id }).whereNull('revoked_at').update({ revoked_at: new Date() });
    await audit(auth, 'user.deactivate', 'user', existing.id);
    res.json({ data: { ok: true } });
  }),
);

/** Remove a person from the CRM. The row is kept (soft delete) so past leads, notes and bookings still show their name,
 *  and the email is freed so it can be used for a new account. Open leads must be given to someone else first. */
usersRouter.delete(
  '/users/:id',
  requirePerm('users:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const existing = await db('users').where({ id: req.params.id }).whereNull('deleted_at').first();
    if (!existing) throw notFound('User');
    if (existing.id === auth.userId) throw badRequest('You cannot delete yourself');
    if ((await isSuperAdmin(existing.role_id)) && auth.roleName !== 'Super Admin') throw forbidden('Admins cannot delete Super Admins');
    const open = await db('leads').where({ owner_id: existing.id }).whereNull('deleted_at').whereNotIn('status', CLOSED_STATUSES).count({ c: '*' }).first();
    const openCount = Number((open as any).c);
    if (openCount > 0) throw conflict(`This person still has ${openCount} open lead(s). Assign them to someone else first (All leads > Users filter > select their leads > Assign).`, null, 'USER_HAS_LEADS');
    await db.transaction(async (trx) => {
      await trx('users').where({ id: existing.id }).update({
        deleted_at: new Date(), is_active: 0, receives_leads: 0, team_id: null,
        email: `deleted-${existing.id}-${existing.email}`.slice(0, 190), updated_by: auth.userId,
      });
      await trx('teams').where({ manager_id: existing.id }).update({ manager_id: null });
      await trx('user_services').where({ user_id: existing.id }).delete();
      await trx('refresh_tokens').where({ user_id: existing.id }).whereNull('revoked_at').update({ revoked_at: new Date() });
    });
    await audit(auth, 'user.delete', 'user', existing.id, { name: existing.name, email: existing.email }, null);
    res.json({ data: { ok: true } });
  }),
);

usersRouter.post(
  '/users/:id/reset-password',
  requirePerm('users:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const existing = await db('users').where({ id: req.params.id }).whereNull('deleted_at').first();
    if (!existing) throw notFound('User');
    if ((await isSuperAdmin(existing.role_id)) && auth.roleName !== 'Super Admin') throw forbidden('Admins cannot edit Super Admins');
    await issueResetOtp(existing, { minutes: 60, reason: 'admin' });
    await audit(auth, 'user.reset_password', 'user', existing.id);
    res.json({ data: { ok: true } });
  }),
);

// ------------------------------------------------------------------ roles & permissions
usersRouter.get(
  '/permissions',
  requirePerm('roles:manage', 'users:manage'),
  asyncHandler(async (_req, res) => {
    res.json({ data: await db('permissions').orderBy('module').orderBy('perm_key').select() });
  }),
);

usersRouter.get(
  '/roles',
  requirePerm('roles:manage', 'users:manage', 'users:view'),
  asyncHandler(async (_req, res) => {
    const roles = await db('roles').orderBy('id').select();
    const grants = await db('role_permissions as rp')
      .join('permissions as p', 'p.id', 'rp.permission_id')
      .select('rp.role_id', 'p.perm_key', 'rp.scope');
    const counts = await db('users').whereNull('deleted_at').groupBy('role_id').select('role_id').count({ c: '*' });
    res.json({
      data: roles.map((r: any) => ({
        ...r,
        userCount: Number((counts.find((c: any) => c.role_id === r.id) as any)?.c ?? 0),
        permissions: Object.fromEntries(grants.filter((g: any) => g.role_id === r.id).map((g: any) => [g.perm_key, g.scope])),
      })),
    });
  }),
);

const roleBody = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(255).nullable().optional(),
  permissions: z.record(z.enum(['own', 'team', 'all'])),
});

async function writeGrants(trx: any, roleId: number, perms: Record<string, 'own' | 'team' | 'all'>) {
  const known = new Map<string, number>((await trx('permissions').select('id', 'perm_key')).map((p: any) => [p.perm_key, p.id]));
  const unknown = Object.keys(perms).filter((k) => !known.has(k));
  if (unknown.length) throw badRequest(`Unknown permissions: ${unknown.join(', ')}`);
  await trx('role_permissions').where({ role_id: roleId }).del();
  const rows = Object.entries(perms).map(([k, scope]) => ({ role_id: roleId, permission_id: known.get(k)!, scope }));
  if (rows.length) await trx('role_permissions').insert(rows);
}

usersRouter.post(
  '/roles',
  requirePerm('roles:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(roleBody, req.body);
    if (await db('roles').where({ name: b.name }).first()) throw conflict('A role with this name already exists');
    const id = await db.transaction(async (trx) => {
      const [rid] = await trx('roles').insert({ uuid: uuid(), name: b.name, description: b.description ?? null, is_system: 0 });
      await writeGrants(trx, rid, b.permissions);
      return rid;
    });
    await audit(auth, 'role.create', 'role', id, null, b);
    res.status(201).json({ data: { id } });
  }),
);

usersRouter.patch(
  '/roles/:id',
  requirePerm('roles:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(roleBody.partial(), req.body);
    const role = await db('roles').where({ id: req.params.id }).first();
    if (!role) throw notFound('Role');
    if (role.name === 'Super Admin') throw forbidden('The Super Admin role cannot be modified');
    if (b.name !== undefined && (await db('roles').where({ name: b.name }).whereNot({ id: role.id }).first())) throw conflict('A role with this name already exists');
    const before = Object.fromEntries(
      (await db('role_permissions as rp').join('permissions as p', 'p.id', 'rp.permission_id').where('rp.role_id', role.id).select('p.perm_key', 'rp.scope'))
        .map((g: any) => [g.perm_key, g.scope]),
    );
    await db.transaction(async (trx) => {
      const patch: Record<string, unknown> = {};
      if (b.name !== undefined && !role.is_system) patch.name = b.name;
      if (b.description !== undefined) patch.description = b.description;
      if (Object.keys(patch).length) await trx('roles').where({ id: role.id }).update(patch);
      if (b.permissions) await writeGrants(trx, role.id, b.permissions);
    });
    await audit(auth, 'role.update', 'role', role.id, { permissions: before }, b);
    res.json({ data: { ok: true } });
  }),
);

usersRouter.delete(
  '/roles/:id',
  requirePerm('roles:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const role = await db('roles').where({ id: req.params.id }).first();
    if (!role) throw notFound('Role');
    if (role.is_system) throw forbidden('System roles cannot be deleted');
    const inUse = await db('users').where({ role_id: role.id }).whereNull('deleted_at').count({ c: '*' }).first();
    if (Number((inUse as any).c) > 0) throw conflict('Reassign the users with this role first', null, 'ROLE_IN_USE');
    await db.transaction(async (trx) => {
      await trx('role_permissions').where({ role_id: role.id }).del();
      await trx('roles').where({ id: role.id }).del();
    });
    await audit(auth, 'role.delete', 'role', role.id, role, null);
    res.json({ data: { ok: true } });
  }),
);

// ------------------------------------------------------------------ teams
usersRouter.get(
  '/teams',
  asyncHandler(async (_req, res) => {
    const rows = await db('teams as t')
      .leftJoin('users as m', 'm.id', 't.manager_id')
      .whereNull('t.deleted_at')
      .orderBy('t.name')
      .select('t.id', 't.uuid', 't.name', 't.manager_id', 'm.name as manager_name');
    const counts = await db('users').whereNull('deleted_at').whereNotNull('team_id').groupBy('team_id').select('team_id').count({ c: '*' });
    res.json({ data: rows.map((t: any) => ({ ...t, memberCount: Number((counts.find((c: any) => c.team_id === t.id) as any)?.c ?? 0) })) });
  }),
);

const teamBody = z.object({ name: z.string().trim().min(1).max(120), managerId: z.number().int().positive().nullable().optional() });

usersRouter.post(
  '/teams',
  requirePerm('teams:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(teamBody, req.body);
    const [id] = await db('teams').insert({ uuid: uuid(), name: b.name, manager_id: b.managerId ?? null });
    await audit(auth, 'team.create', 'team', id, null, b);
    res.status(201).json({ data: { id } });
  }),
);

usersRouter.patch(
  '/teams/:id',
  requirePerm('teams:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(teamBody.partial(), req.body);
    const t = await db('teams').where({ id: req.params.id }).whereNull('deleted_at').first();
    if (!t) throw notFound('Team');
    const patch: Record<string, unknown> = {};
    if (b.name !== undefined) patch.name = b.name;
    if (b.managerId !== undefined) patch.manager_id = b.managerId;
    if (Object.keys(patch).length) await db('teams').where({ id: t.id }).update(patch);
    await audit(auth, 'team.update', 'team', t.id, t, patch);
    res.json({ data: { ok: true } });
  }),
);

usersRouter.delete(
  '/teams/:id',
  requirePerm('teams:manage'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const t = await db('teams').where({ id: req.params.id }).whereNull('deleted_at').first();
    if (!t) throw notFound('Team');
    const members = await db('users').where({ team_id: t.id }).whereNull('deleted_at').count({ c: '*' }).first();
    if (Number((members as any).c) > 0) throw conflict('Move the team members first', null, 'TEAM_IN_USE');
    await db('teams').where({ id: t.id }).update({ deleted_at: new Date() });
    await audit(auth, 'team.delete', 'team', t.id, t, null);
    res.json({ data: { ok: true } });
  }),
);

export { PERMISSIONS };
