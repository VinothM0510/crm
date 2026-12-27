import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app, api, resetDatabase, adminLogin, login } from './helpers';
import { db } from '../src/db/knex';

let admin: ReturnType<typeof api>;
beforeAll(async () => { await resetDatabase(); admin = api(await adminLogin()); });
afterAll(async () => { await db.destroy(); });

describe('security', () => {
  it('sends protection headers and never caches private data', async () => {
    const r = await request(app).get('/api/v1/auth/me');
    expect(r.status).toBe(401);
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['x-frame-options']).toBeDefined();
    expect(r.headers['content-security-policy']).toContain("default-src 'none'");
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['x-powered-by']).toBeUndefined();
  });

  it('refuses sign-in and refresh that come from another website', async () => {
    const bad = await request(app).post('/api/v1/auth/login').set('Origin', 'https://evil.example').send({ email: 'admin@example.com', password: 'Admin@12345' });
    expect(bad.status).toBe(403);
    const refresh = await request(app).post('/api/v1/auth/refresh').set('Origin', 'https://evil.example');
    expect(refresh.status).toBe(403);
    const good = await request(app).post('/api/v1/auth/login').set('Origin', 'http://localhost:3000').send({ email: 'admin@example.com', password: 'Admin@12345' });
    expect(good.status).toBe(200);
  });

  it('requires strong passwords for new users', async () => {
    const roleId = (await db('roles').where({ name: 'Viewer' }).first()).id;
    for (const weak of ['short1A', 'alllowercase123', 'ALLUPPERCASE123', 'NoNumbersHere', 'Password123456']) {
      const r = await admin.post('/users', { name: 'W', email: `w${Math.random()}@example.com`, password: weak, roleId });
      expect(r.status, weak).toBe(400);
    }
    expect((await admin.post('/users', { name: 'Strong', email: 'strong@example.com', password: 'Str0ng!Pass99', roleId })).status).toBe(201);
  });

  it('rejects a token signed with a different algorithm or secret', async () => {
    const jwt = await import('jsonwebtoken');
    const forged = jwt.sign({ sub: '1' }, 'not-the-real-secret-not-the-real-secret');
    expect((await request(app).get('/api/v1/users').set('Authorization', `Bearer ${forged}`)).status).toBe(401);
    const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from('{"sub":"1"}').toString('base64url')}.`;
    expect((await request(app).get('/api/v1/users').set('Authorization', `Bearer ${none}`)).status).toBe(401);
  });

  it('lets only a Super Admin add, change or remove products', async () => {
    const adminRole = (await db('roles').where({ name: 'Admin' }).first()).id;
    await admin.post('/users', { name: 'Ada', email: 'ada@example.com', password: 'Str0ng!Pass99', roleId: adminRole });
    const ada = api(await login('ada@example.com', 'Str0ng!Pass99'));
    const made = await admin.post('/services', { name: 'Project X', productCode: 'PX01' });
    expect(made.status).toBe(201);
    expect((await ada.post('/services', { name: 'Project Y', productCode: 'PY01' })).status).toBe(403);
    expect((await ada.patch('/services/' + made.body.data.id, { name: 'Renamed' })).status).toBe(403);
    expect((await ada.del('/services/' + made.body.data.id)).status).toBe(403);
    expect((await ada.get('/services')).status).toBe(200); // everyone can still read the list
    expect((await ada.post('/lead-sources', { name: 'Hoarding' })).status).toBe(201); // other lists are unchanged
    expect((await admin.patch('/services/' + made.body.data.id, { name: 'Renamed' })).status).toBe(200);
  });
});
