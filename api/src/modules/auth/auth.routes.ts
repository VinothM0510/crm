import fs from 'fs';
import path from 'path';
import { Router, Request, Response } from 'express';
import multer from 'multer';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { db } from '../../db/knex';
import { config } from '../../config';
import { asyncHandler, getAuth, parse } from '../../core/context';
import { badRequest, notFound, unauthorized, AppError } from '../../core/errors';
import { authenticate, signAccessToken } from '../../middleware/auth';
import { randomToken, sha256, parseJson, toJson } from '../../core/util';
import { cleanPageAccess, effectivePages, withPageAccess } from '../../core/pages';
import { audit } from '../../core/audit';
import { queueEmail } from '../email/email.service';
import { issueResetOtp, checkResetOtp } from './otp.service';
import { escapeHtml } from '../../core/util';

export const authRouter = Router();

const COOKIE = 'crm_rt';
const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
export const BCRYPT_COST = config.isTest ? 4 : 12; // slower hashing = harder to crack stolen passwords

const passwordSchema = z
  .string()
  .min(10, 'Password must be at least 10 characters')
  .max(128)
  .regex(/[a-z]/, 'Password needs a small letter')
  .regex(/[A-Z]/, 'Password needs a capital letter')
  .regex(/\d/, 'Password needs a number')
  .refine((v) => !/^(.)\1+$/.test(v) && !/password|qwerty|123456|admin@|letmein/i.test(v), 'This password is too easy to guess');

function setRefreshCookie(res: Response, token: string) {
  res.cookie(COOKIE, token, {
    httpOnly: true,
    secure: config.COOKIE_SECURE,
    sameSite: config.COOKIE_SAMESITE,
    path: '/api/v1/auth',
    maxAge: config.REFRESH_TOKEN_TTL_DAYS * 86_400_000,
  });
}
const clearRefreshCookie = (res: Response) => res.clearCookie(COOKIE, { path: '/api/v1/auth' });

async function issueRefreshToken(userId: number, req: Request): Promise<{ token: string; id: number }> {
  const token = randomToken(48);
  const [id] = await db('refresh_tokens').insert({
    user_id: userId,
    token_hash: sha256(token),
    expires_at: new Date(Date.now() + config.REFRESH_TOKEN_TTL_DAYS * 86_400_000),
    ip: req.ip ?? null,
    user_agent: (req.headers['user-agent'] ?? '').slice(0, 255),
  });
  return { token, id };
}

export async function publicUser(userId: number) {
  const u = await db('users as u')
    .join('roles as r', 'r.id', 'u.role_id')
    .leftJoin('teams as t', 't.id', 'u.team_id')
    .where('u.id', userId)
    .select('u.uuid', 'u.id', 'u.name', 'u.email', 'u.phone', 'u.designation', 'u.photo_key', 'u.last_login_at', 'u.created_at', 'u.team_id', 'u.role_id', 'u.notification_prefs',
      'u.working_hours', 'u.must_change_password', 'u.page_access', 'r.name as role_name', 't.name as team_name')
    .first();
  return u;
}

async function profile(userId: number) {
  const u = await publicUser(userId);
  const perms = await db('role_permissions as rp')
    .join('permissions as p', 'p.id', 'rp.permission_id')
    .where('rp.role_id', u.role_id)
    .select('p.perm_key', 'rp.scope');
  const rolePerms = Object.fromEntries(perms.map((p: any) => [p.perm_key, p.scope]));
  const extras = u.role_name === 'Super Admin' ? null : cleanPageAccess(parseJson(u.page_access, null));
  return {
    id: u.id,
    uuid: u.uuid,
    name: u.name,
    email: u.email,
    phone: u.phone,
    designation: u.designation,
    hasPhoto: !!u.photo_key,
    lastLoginAt: u.last_login_at,
    memberSince: u.created_at,
    role: { id: u.role_id, name: u.role_name },
    team: u.team_id ? { id: u.team_id, name: u.team_name } : null,
    mustChangePassword: !!u.must_change_password,
    notificationPrefs: parseJson(u.notification_prefs, { email: true }),
    workingHours: parseJson(u.working_hours, null),
    pageAccess: extras,
    pages: effectivePages(rolePerms, extras, u.role_name),
    permissions: withPageAccess(rolePerms, extras, u.role_name),
  };
}

const loginLimiter = rateLimit({
  windowMs: 60_000,
  limit: config.isTest ? 1000 : 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many login attempts, try again shortly', details: null } },
});

authRouter.post(
  '/login',
  loginLimiter,
  asyncHandler(async (req, res) => {
    const { email, password } = parse(z.object({ email: z.string().email(), password: z.string().min(1) }), req.body);
    const user = await db('users').where({ email: email.trim().toLowerCase() }).whereNull('deleted_at').first();
    const invalid = () => unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');

    if (!user) {
      // keep timing similar to a real check
      await bcrypt.compare(password, '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidi');
      throw invalid();
    }
    if (user.locked_until && new Date(user.locked_until) > new Date()) {
      throw new AppError(423, 'ACCOUNT_LOCKED', 'Too many failed attempts. Try again in a few minutes.');
    }
    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) {
      const failed = user.failed_logins + 1;
      const patch: Record<string, unknown> = { failed_logins: failed };
      if (failed >= MAX_FAILED) {
        patch.locked_until = new Date(Date.now() + LOCK_MINUTES * 60_000);
        patch.failed_logins = 0;
      }
      await db('users').where({ id: user.id }).update(patch);
      await audit({ userId: user.id, ip: req.ip }, 'login.failed', 'user', user.id);
      throw invalid();
    }
    if (!user.is_active) throw unauthorized('This account has been disabled', 'ACCOUNT_DISABLED');

    await db('users').where({ id: user.id }).update({ failed_logins: 0, locked_until: null, last_login_at: new Date() });
    const rt = await issueRefreshToken(user.id, req);
    setRefreshCookie(res, rt.token);
    await audit({ userId: user.id, ip: req.ip }, 'login', 'user', user.id);
    res.json({ data: { accessToken: signAccessToken(user.id), user: await profile(user.id) } });
  }),
);

authRouter.post(
  '/refresh',
  asyncHandler(async (req, res) => {
    const token = req.cookies?.[COOKIE];
    if (!token) throw unauthorized('No session', 'NO_SESSION');
    const row = await db('refresh_tokens').where({ token_hash: sha256(token) }).first();
    if (!row) {
      clearRefreshCookie(res);
      throw unauthorized('Invalid session', 'NO_SESSION');
    }
    if (row.revoked_at) {
      // A rotated token was presented again: treat as theft and revoke the whole family.
      await db('refresh_tokens').where({ user_id: row.user_id }).whereNull('revoked_at').update({ revoked_at: new Date() });
      clearRefreshCookie(res);
      throw unauthorized('Session revoked', 'NO_SESSION');
    }
    if (new Date(row.expires_at) < new Date()) {
      clearRefreshCookie(res);
      throw unauthorized('Session expired', 'NO_SESSION');
    }
    const user = await db('users').where({ id: row.user_id, is_active: 1 }).whereNull('deleted_at').first();
    if (!user) {
      clearRefreshCookie(res);
      throw unauthorized('Account disabled', 'ACCOUNT_DISABLED');
    }
    const next = await issueRefreshToken(user.id, req);
    await db('refresh_tokens').where({ id: row.id }).update({ revoked_at: new Date(), replaced_by: next.id });
    setRefreshCookie(res, next.token);
    res.json({ data: { accessToken: signAccessToken(user.id), user: await profile(user.id) } });
  }),
);

authRouter.post(
  '/logout',
  asyncHandler(async (req, res) => {
    const token = req.cookies?.[COOKIE];
    if (token) await db('refresh_tokens').where({ token_hash: sha256(token) }).whereNull('revoked_at').update({ revoked_at: new Date() });
    clearRefreshCookie(res);
    res.json({ data: { ok: true } });
  }),
);

const forgotLimiter = rateLimit({ windowMs: 15 * 60_000, limit: config.isTest ? 1000 : 10, standardHeaders: true, legacyHeaders: false });

authRouter.post(
  '/forgot-password',
  forgotLimiter,
  asyncHandler(async (req, res) => {
    const { email } = parse(z.object({ email: z.string().email() }), req.body);
    const user = await db('users').where({ email: email.trim().toLowerCase(), is_active: 1 }).whereNull('deleted_at').first();
    if (user) await issueResetOtp(user, { minutes: 10, reason: 'forgot', cooldownSeconds: config.isTest ? 0 : 45 });
    // Same answer whether or not the account exists.
    res.json({ data: { ok: true } });
  }),
);

authRouter.post(
  '/reset-password',
  forgotLimiter,
  asyncHandler(async (req, res) => {
    const { email, otp, password } = parse(
      z.object({ email: z.string().email(), otp: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code'), password: passwordSchema }),
      req.body,
    );
    const user = await db('users').where({ email: email.trim().toLowerCase(), is_active: 1 }).whereNull('deleted_at').first();
    const rowId = user ? await checkResetOtp(user.id, otp) : null;
    if (!user || !rowId) throw badRequest('The code is wrong or has expired. Ask for a new code.', null, 'INVALID_TOKEN');
    const row = { id: rowId, user_id: user.id };
    const hash = await bcrypt.hash(password, BCRYPT_COST);
    await db.transaction(async (trx) => {
      await trx('users').where({ id: row.user_id }).update({ password_hash: hash, failed_logins: 0, locked_until: null, must_change_password: 0 });
      await trx('password_resets').where({ id: row.id }).update({ used_at: new Date() });
      await trx('refresh_tokens').where({ user_id: row.user_id }).whereNull('revoked_at').update({ revoked_at: new Date() });
    });
    await audit({ userId: row.user_id, ip: req.ip }, 'password.reset', 'user', row.user_id);
    res.json({ data: { ok: true } });
  }),
);

authRouter.get(
  '/me',
  authenticate,
  asyncHandler(async (req, res) => {
    res.json({ data: await profile(getAuth(req).userId) });
  }),
);

authRouter.patch(
  '/me',
  authenticate,
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const body = parse(
      z.object({
        name: z.string().trim().min(1).max(120).optional(),
        phone: z.string().trim().max(32).nullable().optional(),
        designation: z.string().trim().max(80).nullable().optional(),
        notificationPrefs: z.object({ email: z.boolean().optional(), inApp: z.boolean().optional() }).optional(),
        workingHours: z
          .object({ start: z.string().regex(/^\d{2}:\d{2}$/), end: z.string().regex(/^\d{2}:\d{2}$/), days: z.array(z.number().int().min(0).max(6)) })
          .nullable()
          .optional(),
      }),
      req.body,
    );
    const patch: Record<string, unknown> = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.phone !== undefined) patch.phone = body.phone;
    if (body.designation !== undefined) patch.designation = body.designation || null;
    if (body.notificationPrefs !== undefined) patch.notification_prefs = toJson(body.notificationPrefs);
    if (body.workingHours !== undefined) patch.working_hours = toJson(body.workingHours);
    if (Object.keys(patch).length) await db('users').where({ id: auth.userId }).update({ ...patch, updated_by: auth.userId });
    res.json({ data: await profile(auth.userId) });
  }),
);

// ------------------------------------------------------------------ profile photo
const photoDir = path.resolve(config.UPLOAD_DIR);
const photoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } });

/** The real type of an image from its first bytes (the browser's claim is not trusted). */
function sniffImage(b: Buffer): { mime: string; ext: string } | null {
  if (b.length > 8 && b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG') return { mime: 'image/png', ext: 'png' };
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (b.length > 6 && b.toString('latin1', 0, 4) === 'GIF8') return { mime: 'image/gif', ext: 'gif' };
  if (b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  return null;
}
const dropPhotoFile = (key?: string | null) => key ? fs.promises.unlink(path.join(photoDir, path.basename(key))).catch(() => undefined) : Promise.resolve();

authRouter.post(
  '/me/photo',
  authenticate,
  (req, res, next) => photoUpload.single('photo')(req, res, (err) => (err ? next(err.code === 'LIMIT_FILE_SIZE' ? badRequest('The photo is too big. Choose one under 2 MB.', null, 'FILE_TOO_BIG') : err) : next())),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    if (!req.file) throw badRequest('Choose a photo');
    const kind = sniffImage(req.file.buffer);
    if (!kind) throw badRequest('Use a PNG, JPG, GIF or WebP photo', null, 'FILE_TYPE_BLOCKED');
    fs.mkdirSync(photoDir, { recursive: true });
    const key = `avatar-${randomToken(12)}.${kind.ext}`;
    await fs.promises.writeFile(path.join(photoDir, key), req.file.buffer);
    const old = await db('users').where({ id: auth.userId }).first('photo_key');
    await db('users').where({ id: auth.userId }).update({ photo_key: key, photo_mime: kind.mime, updated_by: auth.userId });
    await dropPhotoFile(old?.photo_key);
    res.json({ data: await profile(auth.userId) });
  }),
);

authRouter.get(
  '/me/photo',
  authenticate,
  asyncHandler(async (req, res) => {
    const u = await db('users').where({ id: getAuth(req).userId }).first('photo_key', 'photo_mime');
    if (!u?.photo_key) throw notFound('Photo');
    const full = path.join(photoDir, path.basename(u.photo_key));
    if (!fs.existsSync(full)) throw notFound('Photo');
    res.setHeader('Content-Type', u.photo_mime || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, no-cache');
    fs.createReadStream(full).pipe(res);
  }),
);

authRouter.delete(
  '/me/photo',
  authenticate,
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const old = await db('users').where({ id: auth.userId }).first('photo_key');
    await db('users').where({ id: auth.userId }).update({ photo_key: null, photo_mime: null, updated_by: auth.userId });
    await dropPhotoFile(old?.photo_key);
    res.json({ data: await profile(auth.userId) });
  }),
);

authRouter.post(
  '/change-password',
  authenticate,
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const { currentPassword, newPassword } = parse(
      z.object({ currentPassword: z.string().min(1), newPassword: passwordSchema }),
      req.body,
    );
    const user = await db('users').where({ id: auth.userId }).first();
    if (!(await bcrypt.compare(currentPassword, user.password_hash))) {
      throw badRequest('Current password is incorrect', null, 'INVALID_CREDENTIALS');
    }
    await db('users').where({ id: auth.userId }).update({ password_hash: await bcrypt.hash(newPassword, BCRYPT_COST), must_change_password: 0 });
    await db('refresh_tokens').where({ user_id: auth.userId }).whereNull('revoked_at').update({ revoked_at: new Date() });
    await audit(auth, 'password.change', 'user', auth.userId);
    res.json({ data: { ok: true } });
  }),
);

export { passwordSchema };
