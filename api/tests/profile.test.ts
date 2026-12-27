import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, api, resetDatabase, adminLogin } from './helpers';
import { db } from '../src/db/knex';
import { config } from '../src/config';

let admin: ReturnType<typeof api>;
let token: string;

// 1x1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

beforeAll(async () => {
  await resetDatabase();
  token = await adminLogin();
  admin = api(token);
});
afterAll(async () => {
  const u = await db('users').where({ email: 'admin@example.com' }).first('photo_key');
  if (u?.photo_key) fs.rmSync(path.join(path.resolve(config.UPLOAD_DIR), u.photo_key), { force: true });
  await db.destroy();
});

describe('my profile', () => {
  it('saves a designation and returns the profile details', async () => {
    const r = await admin.patch('/auth/me', { designation: 'Sales Manager', phone: '8050690520' });
    expect(r.status).toBe(200);
    const me = (await admin.get('/auth/me')).body.data;
    expect(me.designation).toBe('Sales Manager');
    expect(me.hasPhoto).toBe(false);
    expect(me.memberSince).toBeTruthy();
    expect(Object.keys(me)).not.toContain('photoKey');
  });

  it('uploads, serves and removes a profile photo', async () => {
    const up = await request(app).post('/api/v1/auth/me/photo').set('Authorization', `Bearer ${token}`).attach('photo', PNG, { filename: 'me.png', contentType: 'image/png' });
    expect(up.status).toBe(200);
    expect(up.body.data.hasPhoto).toBe(true);

    const get = await request(app).get('/api/v1/auth/me/photo').set('Authorization', `Bearer ${token}`);
    expect(get.status).toBe(200);
    expect(get.headers['content-type']).toContain('image/png');
    expect(get.headers['x-content-type-options']).toBe('nosniff');

    expect((await request(app).get('/api/v1/auth/me/photo')).status).toBe(401);

    const del = await admin.del('/auth/me/photo');
    expect(del.status).toBe(200);
    expect(del.body.data.hasPhoto).toBe(false);
    expect((await request(app).get('/api/v1/auth/me/photo').set('Authorization', `Bearer ${token}`)).status).toBe(404);
  });

  it('refuses files that are not real images, even if they claim to be', async () => {
    const r = await request(app).post('/api/v1/auth/me/photo').set('Authorization', `Bearer ${token}`)
      .attach('photo', Buffer.from('<script>alert(1)</script>'), { filename: 'x.png', contentType: 'image/png' });
    expect(r.status).toBe(400);
    expect((await admin.get('/auth/me')).body.data.hasPhoto).toBe(false);
  });

  it('refuses a photo over 2 MB', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024 + 10)]);
    const r = await request(app).post('/api/v1/auth/me/photo').set('Authorization', `Bearer ${token}`).attach('photo', big, { filename: 'big.png', contentType: 'image/png' });
    expect(r.status).toBe(400);
  });
});
