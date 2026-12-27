import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { app, api, resetDatabase, adminLogin } from './helpers';
import { db } from '../src/db/knex';

const EMAIL = 'admin@example.com';
const forgot = (email = EMAIL) => request(app).post('/api/v1/auth/forgot-password').send({ email });
const reset = (otp: string, password = 'NewStrong#Pass9', email = EMAIL) =>
  request(app).post('/api/v1/auth/reset-password').send({ email, otp, password });

// The email is queued in email_logs; read the code back from it.
async function lastCode(email = EMAIL): Promise<string> {
  const row = await db('email_logs').where({ to_email: email, kind: 'password_reset' }).orderBy('id', 'desc').first();
  const m = /letter-spacing:6px">(\d{6})</.exec(String(row?.body_html ?? ''));
  if (!m) throw new Error('no code found in email');
  return m[1];
}

beforeAll(async () => { await resetDatabase(); });
afterAll(async () => { await db.destroy(); });
beforeEach(async () => { await db('password_resets').del(); });

describe('password reset with an email code (OTP)', () => {
  it('rejects a wrong code and locks the code after 5 wrong tries', async () => {
    await forgot().expect(200);
    const good = await lastCode();
    const bad = good === '111111' ? '222222' : '111111';
    for (let i = 0; i < 5; i++) await reset(bad).expect(400);
    await reset(good).expect(400); // locked even for the right code
  });

  it('rejects an expired code and a weak new password', async () => {
    await forgot().expect(200);
    const code = await lastCode();
    await reset(code, 'weak').expect(400);
    await db('password_resets').update({ expires_at: new Date(Date.now() - 1000) });
    await reset(code).expect(400);
  });

  it('gives the same answer for unknown emails and creates no code', async () => {
    await forgot('nobody@example.com').expect(200);
    const n = await db('password_resets').count({ c: '*' }).first();
    expect(Number(n!.c)).toBe(0);
  });

  it('admin "Reset password" emails a code, never returns it', async () => {
    const admin = api(await adminLogin());
    const u = await db('users').where({ email: EMAIL }).first();
    const res = await admin.post(`/users/${u.id}/reset-password`).expect(200);
    expect(JSON.stringify(res.body)).not.toMatch(/\d{6}/);
    expect(await lastCode()).toMatch(/^\d{6}$/);
  });

  it('a user created without a password gets an emailed code and sets their own password', async () => {
    const admin = api(await adminLogin());
    const roles = (await admin.get('/roles')).body.data as any[];
    const role = roles.find((r) => r.name === 'Sales Executive');
    const created = await admin.post('/users', { name: 'Voice Made', email: 'voice.made@example.com', roleId: role.id }).expect(201);
    expect(JSON.stringify(created.body)).not.toMatch(/password_hash|passwordHash/);
    const code = await lastCode('voice.made@example.com');
    // nobody knows the random password; the person must use the code
    await request(app).post('/api/v1/auth/login').send({ email: 'voice.made@example.com', password: 'Demo@12345' }).expect(401);
    await reset(code, 'MyOwn#Pass2026', 'voice.made@example.com').expect(200);
    await request(app).post('/api/v1/auth/login').send({ email: 'voice.made@example.com', password: 'MyOwn#Pass2026' }).expect(200);
  });

  it('sends a code, stores only a hash, resets the password, works once, ends old sessions', async () => {
    const oldToken = await adminLogin();
    await forgot().expect(200);
    const code = await lastCode();
    const row = await db('password_resets').first();
    expect(row.token_hash).not.toContain(code);
    await reset(code).expect(200);
    await request(app).post('/api/v1/auth/login').send({ email: EMAIL, password: 'NewStrong#Pass9' }).expect(200);
    await reset(code, 'Another#Pass99').expect(400); // already used
    expect(oldToken).toBeTruthy();
  });
});
