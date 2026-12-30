import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app, api, resetDatabase, login, adminLogin } from './helpers';
import { db } from '../src/db/knex';
import { drainJobs } from '../src/core/jobs';

const ROLES = ['super', 'admin', 'manager', 'sales', 'marketing', 'support', 'viewer'] as const;
type Role = (typeof ROLES)[number];
const users = {} as Record<Role, ReturnType<typeof api>>;

beforeAll(async () => {
  const { demoKey } = await resetDatabase();
  users.super = api(await adminLogin());
  users.manager = api(await login('manager@example.com'));
  users.sales = api(await login('rep1@example.com'));
  users.marketing = api(await login('marketing@example.com'));
  for (const [role, name] of [['admin', 'Admin'], ['support', 'Support / Account Manager'], ['viewer', 'Viewer']] as Array<[Role, string]>) {
    const roleId = (await db('roles').where({ name }).first()).id;
    const email = `rbac-${role}@example.com`; // admin@example.com is already the Super Admin
    expect((await users.super.post('/users', { name, email, password: 'Demo@12345', roleId })).status).toBe(201);
    users[role] = api(await login(email));
  }
  await request(app).post('/api/v1/public/enquiries').set('X-API-Key', demoKey).send({ formKey: 'contact-us', name: 'Buyer', email: 'buyer@example.com' });
  await drainJobs();
});
afterAll(async () => { await db.destroy(); });

const ADMINS: Role[] = ['super', 'admin'];
const SELLERS: Role[] = [...ADMINS, 'manager', 'sales'];
const BOSSES: Role[] = [...ADMINS, 'manager'];

// who may do what; everybody else must be refused with 403
const MATRIX: Array<['get' | 'post' | 'patch' | 'del', string, Role[]]> = [
  ['post', '/users', ADMINS],
  ['post', '/users/999999/deactivate', ADMINS],
  ['del', '/users/999999', ADMINS],
  ['post', '/roles', ['super']],
  ['patch', '/settings', ADMINS],
  ['post', '/services', ['super']], // products: Super Admin only
  ['post', '/forms', ADMINS],
  ['get', '/api-keys', ADMINS],
  ['post', '/campaigns', [...BOSSES, 'marketing']],
  ['post', '/email-templates', [...ADMINS, 'marketing']],
  ['post', '/emails/send', [...SELLERS, 'support']],
  ['post', '/leads', SELLERS],
  ['get', '/leads/export', BOSSES],
  ['del', '/leads/999999', ADMINS],
  ['post', '/leads/999999/assign', BOSSES],
  ['get', '/enquiries', [...BOSSES, 'marketing', 'viewer']],
  ['post', '/enquiries/999999/retry', BOSSES],
  ['post', '/follow-ups', [...SELLERS, 'support']],
  ['post', '/bookings', SELLERS],
  ['post', '/bookings/999999/payments', SELLERS],
  ['post', '/bookings/999999/cancel', BOSSES],
  ['del', '/bookings/999999/payments/1', BOSSES],
];

describe('role based access', () => {
  it.each(MATRIX)('%s %s', async (method, path, allowed) => {
    for (const role of ROLES) {
      const res = await users[role][method](path, method === 'get' || method === 'del' ? undefined : {});
      expect({ role, refused: res.status === 403 }).toEqual({ role, refused: !allowed.includes(role) });
    }
  });

  it('sales people share every lead and its extra fields (cover for each other)', async () => {
    const lead = await db('leads').orderBy('id', 'desc').first();
    const owner = await db('users').where({ id: lead.owner_id }).first();
    const colleague = owner.email === 'rep1@example.com' ? api(await login('rep2@example.com')) : users.sales;
    for (const path of [`/leads/${lead.id}`, `/custom-field-values?entityType=lead&entityId=${lead.id}`, `/activities?entityType=lead&entityId=${lead.id}`]) {
      expect((await users.super.get(path)).status).toBe(200);
      expect((await colleague.get(path)).status).toBe(200);
    }
  });

  it('roles limited to their own leads still do not get another person’s lead or its extra fields', async () => {
    const lead = await db('leads').orderBy('id', 'desc').first();
    expect(lead.owner_id).not.toBe((await db('users').where({ email: 'rbac-support@example.com' }).first()).id);
    for (const path of [`/leads/${lead.id}`, `/custom-field-values?entityType=lead&entityId=${lead.id}`, `/activities?entityType=lead&entityId=${lead.id}`]) {
      const res = await users.support.get(path);
      expect([403, 404]).toContain(res.status);
    }
  });
});
