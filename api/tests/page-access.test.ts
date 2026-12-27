import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { api, resetDatabase, adminLogin, login } from './helpers';
import { db } from '../src/db/knex';

let admin: ReturnType<typeof api>;
let viewer: number, adminRole: number, salesExec: number;

beforeAll(async () => {
  await resetDatabase();
  admin = api(await adminLogin()); // a Super Admin
  const role = async (name: string) => (await db('roles').where({ name }).first()).id as number;
  viewer = await role('Viewer'); adminRole = await role('Admin'); salesExec = await role('Sales Executive');
});
afterAll(async () => { await db.destroy(); });

describe('pages per user', () => {
  it('stores the ticked pages; unknown names are refused; exactly the role\'s own pages = role default', async () => {
    expect((await admin.post('/users', { name: 'Pat', email: 'pat@example.com', password: 'Temp@12345', roleId: salesExec, pageAccess: ['bogus'] })).status).toBe(400);
    const ok = await admin.post('/users', { name: 'Pat', email: 'pat@example.com', password: 'Temp@12345', roleId: salesExec, pageAccess: ['leads', 'sales', 'backup'] });
    expect(ok.status).toBe(201);
    expect(ok.body.data.pageAccess).toEqual(['leads', 'sales', 'backup']);
    const own = await admin.post('/users', { name: 'Nia', email: 'nia@example.com', password: 'Temp@12345', roleId: salesExec, pageAccess: ['dashboard', 'leads', 'sales', 'products', 'emailLog', 'templates'] });
    expect(own.body.data.pageAccess).toBeNull(); // same as the role: nothing to store
  });

  it('hides unticked role pages, adds the extra page, on the menu data and on the server', async () => {
    const pat = api(await login('pat@example.com', 'Temp@12345'));
    const me = (await pat.get('/auth/me')).body.data;
    expect(me.pages).toEqual(['leads', 'sales', 'backup']);
    expect(me.permissions).toHaveProperty('leads:view');
    expect(me.permissions).toHaveProperty('settings:manage'); // came with the backup page
    expect(me.permissions).not.toHaveProperty('dashboard:view'); // dashboard was unticked
    expect((await pat.get('/backups')).status).toBe(200);
    expect((await pat.get('/campaigns')).status).toBe(403);

    const nia = api(await login('nia@example.com', 'Temp@12345'));
    expect((await nia.get('/auth/me')).body.data.pages).toEqual(['dashboard', 'leads', 'sales', 'products', 'emailLog', 'templates']);
    expect((await nia.get('/backups')).status).toBe(403);
  });

  it('settings rights through another extra page do not open the backup page', async () => {
    const u = await admin.post('/users', { name: 'Quin', email: 'quin@example.com', password: 'Temp@12345', roleId: viewer, pageAccess: ['leads', 'forms'] });
    expect(u.status).toBe(201);
    const quin = api(await login('quin@example.com', 'Temp@12345'));
    expect((await quin.get('/auth/me')).body.data.pages).toEqual(['leads', 'forms']);
    expect((await quin.get('/backups')).status).toBe(403);
  });

  it('lets only a Super Admin give extra pages, but an Admin may untick pages and keep extras already given', async () => {
    await admin.post('/users', { name: 'Ada', email: 'ada@example.com', password: 'Temp@12345', roleId: adminRole });
    const ada = api(await login('ada@example.com', 'Temp@12345'));
    expect((await ada.post('/users', { name: 'Wes', email: 'wes@example.com', password: 'Temp@12345', roleId: viewer, pageAccess: ['leads', 'backup'] })).status).toBe(403);
    const patId = (await db('users').where({ email: 'pat@example.com' }).first()).id;
    expect((await ada.patch(`/users/${patId}`, { name: 'Pat K', pageAccess: ['sales', 'backup'] })).status).toBe(200);
    expect((await ada.patch(`/users/${patId}`, { pageAccess: ['sales', 'backup', 'users'] })).status).toBe(403);
  });

  it('never limits a Super Admin', async () => {
    const sa = (await db('roles').where({ name: 'Super Admin' }).first()).id;
    expect((await admin.post('/users', { name: 'Root', email: 'root@example.com', password: 'Temp@12345', roleId: sa, pageAccess: ['leads'] })).status).toBe(201);
    const me = (await api(await login('root@example.com', 'Temp@12345')).get('/auth/me')).body.data;
    expect(me.pages).toContain('backup');
    expect(me.pages).toContain('dashboard');
  });
});