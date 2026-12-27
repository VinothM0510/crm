import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app, api, resetDatabase, login, adminLogin } from './helpers';
import { db } from '../src/db/knex';
import { drainJobs } from '../src/core/jobs';

let demoKey: string;
let admin: ReturnType<typeof api>;
const products: Record<string, number> = {};

const submit = (body: Record<string, unknown>) =>
  request(app).post('/api/v1/public/enquiries').set('X-API-Key', demoKey).send({ formKey: 'contact-us', ...body });
const person = { name: 'Meena S', email: 'meena.s@example.com' };

beforeAll(async () => {
  ({ demoKey } = await resetDatabase());
  admin = api(await adminLogin());
});
afterAll(async () => { await db.destroy(); });

describe('products and Product IDs', () => {
  it('lets an admin set a Product ID, generates one if empty, and refuses duplicates and bad values', async () => {
    const a = await admin.post('/services', { name: 'Product A', productCode: 'PRD-A' });
    expect(a.status).toBe(201);
    expect(a.body.data.productCode).toBe('PRD-A');
    products.a = a.body.data.id;
    const b = await admin.post('/services', { name: 'Product B' });
    expect(b.body.data.productCode).toBe(`P${String(b.body.data.id).padStart(3, '0')}`);
    products.b = b.body.data.id;
    expect((await admin.post('/services', { name: 'Product C', productCode: 'prd-a' })).status).toBe(409);
    expect((await admin.post('/services', { name: 'Product D', productCode: 'has space' })).status).toBe(400);
    expect((await admin.patch(`/services/${products.b}`, { productCode: 'PRD-A' })).status).toBe(409);
    const rep = api(await login('rep1@example.com'));
    expect((await rep.post('/services', { name: 'Nope' })).status).toBe(403);
  });

  it('stores each website enquiry against the product named by productId', async () => {
    expect((await submit({ ...person, productId: 'PRD-A', message: 'About A' })).status).toBe(202);
    await drainJobs();
    const inbox = (await admin.get(`/enquiries?serviceId=${products.a}`)).body.data;
    expect(inbox).toHaveLength(1);
    expect(inbox[0].serviceName).toBe('Product A');
  });

  it('keeps one lead per product for the same person, and groups repeats of the same product', async () => {
    const code = (await db('services').where({ id: products.b }).first()).product_code;
    await submit({ ...person, productId: code, message: 'About B' });
    await drainJobs();
    await submit({ ...person, productId: 'PRD-A', message: 'About A again' });
    await drainJobs();
    const leads = await db('leads').orderBy('id').select('service_id', 'contact_id');
    expect(leads.map((l: any) => l.service_id)).toEqual([products.a, products.b]);
    expect(new Set(leads.map((l: any) => l.contact_id)).size).toBe(1);
    expect((await admin.get(`/enquiries?serviceId=${products.a}`)).body.data).toHaveLength(2);
  });

  it('never loses an enquiry with an unknown Product ID', async () => {
    const res = await submit({ name: 'Unknown Product', email: 'unknown@example.com', productId: 'DOES-NOT-EXIST' });
    expect(res.status).toBe(202);
    await drainJobs();
    const e = await db('enquiries').where({ email: 'unknown@example.com' }).first();
    expect(e.status).toBe('processed');
    expect(e.service_id).toBeNull();
  });

  it('frees the Product ID when a product is removed', async () => {
    expect((await admin.del(`/services/${products.a}`)).status).toBe(200);
    expect((await admin.post('/services', { name: 'Product A2', productCode: 'PRD-A' })).status).toBe(201);
  });
});
