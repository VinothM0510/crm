import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app, api, resetDatabase, adminLogin, login } from './helpers';
import { db } from '../src/db/knex';
import ExcelJS from 'exceljs';
import { listBackups } from '../src/modules/settings/backup.service';

let admin: ReturnType<typeof api>;
const made: string[] = [];
const madeEnq: string[] = [];

beforeAll(async () => {
  await resetDatabase();
  admin = api(await adminLogin());
});
afterAll(async () => {
  for (const n of made) await admin.del(`/backups/${n}`); // leave no test backups behind
  for (const n of madeEnq) await admin.del(`/enquiry-backups/${n}`);
  await db.destroy();
});

describe('database backup', () => {
  it('takes a full backup with the data counts, lists it and downloads a zip', async () => {
    const r = await admin.post('/backups');
    expect(r.status).toBe(201);
    made.push(r.body.data.name);
    expect(r.body.data.name).toMatch(/^crm-backup_.*\.zip$/);
    expect(r.body.data.size).toBeGreaterThan(1000);
    expect(r.body.data.counts).toHaveProperty('enquiries');
    expect(r.body.data.counts).toHaveProperty('leads');

    const list = (await admin.get('/backups')).body.data;
    expect(list.map((b: any) => b.name)).toContain(r.body.data.name);

    const dl = await request(app).get(`/api/v1/backups/${r.body.data.name}/download`).set('Authorization', `Bearer ${await adminLogin()}`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(dl.status).toBe(200);
    expect((dl.body as Buffer).subarray(0, 2).toString()).toBe('PK'); // a real zip
    expect(listBackups().length).toBeGreaterThan(0);
  });

  it('refuses names that try to leave the backup folder, and deletes a backup', async () => {
    expect((await admin.get('/backups/..%2F..%2Fapi%2F.env/download')).status).toBe(404);
    expect((await admin.get('/backups/crm-backup_x.zip/download')).status).toBe(404);
    const r = await admin.post('/backups');
    expect((await admin.del(`/backups/${r.body.data.name}`)).status).toBe(200);
    expect((await admin.get(`/backups/${r.body.data.name}/download`)).status).toBe(404);
  });

  it('downloads every enquiry as an Excel sheet', async () => {
    const key = (await resetDatabase()).demoKey;
    admin = api(await adminLogin());
    for (const n of ['Asha', 'Ravi']) {
      await request(app).post('/api/v1/public/enquiries').set('X-API-Key', key)
        .send({ formKey: 'contact-us', name: `${n} Test`, email: `${n.toLowerCase()}@example.com`, phone: '9876543210', message: `Hello from ${n}`, heardFrom: 'Instagram' });
    }
    const res = await request(app).get('/api/v1/backups/export/enquiries').set('Authorization', `Bearer ${await adminLogin()}`).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = []; r.on('data', (c: Buffer) => chunks.push(c)); r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/enquiries_\d{4}-\d{2}-\d{2}\.xlsx/);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body as Buffer);
    const ws = wb.getWorksheet('Enquiries')!;
    const header = (ws.getRow(1).values as any[]).slice(1);
    expect(header).toEqual(expect.arrayContaining(['Full name', 'Email', 'Phone', 'Project', 'Message', 'How they know us']));
    expect(ws.rowCount).toBe(3); // header + 2 enquiries
    const text = (ws.getRow(2).values as any[]).join('|');
    expect(text).toContain('Ravi Test');
    expect(text).toContain('Instagram');
    expect(text).toMatch(/\d{1,2}:\d{2} (AM|PM)/); // 12-hour time
  });

  it('saves enquiry backups as Excel files, lists, downloads and deletes them', async () => {
    const r = await admin.post('/enquiry-backups');
    expect(r.status).toBe(201);
    const name = r.body.data.name as string;
    madeEnq.push(name);
    expect(name).toMatch(/^enq-backup_.*\.xlsx$/);
    expect(r.body.data.count).toBe(2);

    const list = (await admin.get('/enquiry-backups')).body.data;
    const row = list.find((b: any) => b.name === name);
    expect(row).toMatchObject({ kind: 'manual', count: 2 });

    const dl = await request(app).get(`/api/v1/enquiry-backups/${name}/download`).set('Authorization', `Bearer ${await adminLogin()}`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(dl.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(dl.body as Buffer);
    expect(wb.getWorksheet('Enquiries')!.rowCount).toBe(3);

    expect((await admin.get('/enquiry-backups/..%2F..%2Fapi%2F.env/download')).status).toBe(404);
    expect((await admin.del(`/enquiry-backups/${name}`)).status).toBe(200);
    expect((await admin.get(`/enquiry-backups/${name}/download`)).status).toBe(404);
  });

  it('is only for people who manage settings', async () => {
    await admin.post('/users', { name: 'Rep Backup', email: 'rep-backup@example.com', password: 'Passw0rd!x', roleId: (await db('roles').where({ name: 'Sales Executive' }).first()).id });
    const rep = api(await login('rep-backup@example.com', 'Passw0rd!x'));
    expect((await rep.get('/backups')).status).toBe(403);
    expect((await rep.post('/backups')).status).toBe(403);
    expect((await rep.get('/backups/export/enquiries')).status).toBe(403);
    expect((await rep.get('/enquiry-backups')).status).toBe(403);
    expect((await rep.post('/enquiry-backups')).status).toBe(403);
  });
});
