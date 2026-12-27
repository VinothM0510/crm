import mysql from 'mysql2/promise';
import request from 'supertest';
import { config } from '../src/config';
import { migrate } from '../src/db/migrate';
import { seed } from '../src/db/seed';
import { createApp } from '../src/app';
import { bootstrap } from '../src/bootstrap';

export const app = createApp();

export async function resetDatabase(): Promise<{ demoKey: string }> {
  const admin = await mysql.createConnection({ host: config.DB_HOST, port: config.DB_PORT, user: config.DB_USER, password: config.DB_PASSWORD });
  if (config.DB_NAME !== 'crm_test') throw new Error('Refusing to reset a database that is not crm_test');
  await admin.query('DROP DATABASE IF EXISTS crm_test');
  await admin.end();
  await migrate('crm_test', true);
  bootstrap();
  const { demoKey } = await seed({ demo: true, silent: true });
  return { demoKey: demoKey! };
}

export async function login(email: string, password = 'Demo@12345'): Promise<string> {
  const res = await request(app).post('/api/v1/auth/login').send({ email, password });
  if (res.status !== 200) throw new Error(`login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken;
}

export const adminLogin = () => login('admin@example.com', 'Admin@12345');

export function api(token: string) {
  const r = (m: 'get' | 'post' | 'patch' | 'put' | 'delete') => (path: string, body?: unknown) => {
    const req = request(app)[m](`/api/v1${path}`).set('Authorization', `Bearer ${token}`);
    return body === undefined ? req : req.send(body as object);
  };
  return { get: r('get'), post: r('post'), patch: r('patch'), put: r('put'), del: r('delete') };
}

/** Domain-event subscribers run asynchronously after the action; give them a moment before asserting on their effects. */
export const settle = (ms = 250) => new Promise<void>((r) => setTimeout(r, ms));

export const future =(hours = 24) => new Date(Date.now() + hours * 3600_000).toISOString();
