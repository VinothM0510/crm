import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { api, resetDatabase, adminLogin } from './helpers';
import { db } from '../src/db/knex';
import { pickOwner } from '../src/modules/automation/assignment.service';

let admin: ReturnType<typeof api>;
let roleId: number;
let p1: number, p2: number, p3: number;
const ids: Record<string, number> = {};

async function newUser(name: string, serviceIds?: number[]) {
  const r = await admin.post('/users', { name, email: `${name.toLowerCase()}@example.com`, password: 'Temp@12345', roleId, receivesLeads: true, serviceIds });
  expect(r.status, name).toBe(201);
  ids[name] = r.body.data.id;
  return r.body.data;
}

beforeAll(async () => {
  await resetDatabase();
  admin = api(await adminLogin());
  roleId = (await db('roles').where({ name: 'Sales Executive' }).first()).id;
  // only the test people below should receive leads
  await db('users').update({ receives_leads: 0 });
  const mk = async (name: string, code: string) => (await admin.post('/services', { name, productId: code })).body.data.id as number;
  p1 = await mk('Project One', 'PA01'); p2 = await mk('Project Two', 'PA02'); p3 = await mk('Project Three', 'PA03');
});
afterAll(async () => { await db.destroy(); });

describe('projects per sales person', () => {
  it('saves several projects on a user and returns them', async () => {
    const u = await newUser('Anil', [p1, p2]);
    expect(u.serviceIds.sort()).toEqual([p1, p2].sort());
    expect(u.serviceNames).toEqual(['Project One', 'Project Two']);
    const list = (await admin.get('/users')).body.data.find((x: any) => x.id === u.id);
    expect(list.serviceNames).toEqual(['Project One', 'Project Two']);
  });

  it('shows the sales team on each product', async () => {
    const list = (await admin.get('/services')).body.data;
    expect(list.find((s: any) => s.id === p1).salesTeam.map((u: any) => u.name)).toEqual(['Anil']);
    expect(list.find((s: any) => s.id === p3).salesTeam).toEqual([]);
  });

  it('assigns sales people from the product side too', async () => {
    const made = await admin.post('/services', { name: 'Project Five', productId: 'PA05', productCode: 'PA05', salesTeamIds: [ids.Anil] });
    expect(made.status).toBe(201);
    const five = made.body.data.id as number;
    const names = async () => (await admin.get('/services')).body.data.find((s: any) => s.id === five).salesTeam.map((u: any) => u.name);
    expect(await names()).toEqual(['Anil']);
    expect((await admin.patch(`/services/${five}`, { salesTeamIds: [ids.Anil, ids.Bina ?? ids.Anil] })).status).toBe(200);
    expect((await admin.patch(`/services/${five}`, { name: 'Project Five' })).status).toBe(200); // not sending the list leaves it alone
    expect((await names()).length).toBeGreaterThan(0);
    expect((await admin.patch(`/services/${five}`, { salesTeamIds: [] })).status).toBe(200);
    expect(await names()).toEqual([]);
    expect((await admin.patch(`/services/${five}`, { salesTeamIds: [999999] })).status).toBe(404);
  });

  it('can change the list, empty the list, and refuses an unknown project', async () => {
    expect((await admin.patch(`/users/${ids.Anil}`, { serviceIds: [p3] })).body.data.serviceNames).toEqual(['Project Three']);
    expect((await admin.patch(`/users/${ids.Anil}`, { serviceIds: [] })).body.data.serviceIds).toEqual([]);
    expect((await admin.patch(`/users/${ids.Anil}`, { serviceIds: [999999] })).status).toBe(400);
    await admin.patch(`/users/${ids.Anil}`, { serviceIds: [p1, p2] });
  });

  it('gives a new lead only to people who handle that project', async () => {
    await newUser('Bina', [p3]);
    await newUser('Chetan'); // no list = handles every project
    for (let i = 0; i < 4; i++) expect((await pickOwner({ serviceId: p1 })).ownerId, 'project one').toBe(ids.Anil);
    for (let i = 0; i < 4; i++) expect((await pickOwner({ serviceId: p3 })).ownerId, 'project three').toBe(ids.Bina);
  });

  it('falls back to people with no list when nobody is assigned to the project, and leaves it unassigned if there are none', async () => {
    const p4 = (await admin.post('/services', { name: 'Project Four', productId: 'PA04' })).body.data.id as number;
    expect((await pickOwner({ serviceId: p4 })).ownerId).toBe(ids.Chetan);
    await admin.patch(`/users/${ids.Chetan}`, { receivesLeads: false });
    expect((await pickOwner({ serviceId: p4 })).ownerId).toBeNull();
    // a lead with no project still goes to anyone who receives leads
    expect((await pickOwner({})).ownerId).not.toBeNull();
  });
});
