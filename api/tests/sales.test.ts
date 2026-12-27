import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app, api, resetDatabase, login, adminLogin, future } from './helpers';
import { db } from '../src/db/knex';
import { drainJobs } from '../src/core/jobs';

let demoKey: string;
let admin: ReturnType<typeof api>;
let owner: ReturnType<typeof api>;
let other: ReturnType<typeof api>;
let marketing: ReturnType<typeof api>;
let productId: number;
const leads: number[] = [];
const today = new Date().toISOString().slice(0, 10);
const range = `from=${today.slice(0, 8)}01&to=${today}`;

beforeAll(async () => {
  ({ demoKey } = await resetDatabase());
  admin = api(await adminLogin());
  marketing = api(await login('marketing@example.com'));
  productId = (await admin.post('/services', { name: 'JR OneEast', productCode: 'JRE' })).body.data.id;
  for (const email of ['buyer1@example.com', 'buyer2@example.com']) {
    await request(app).post('/api/v1/public/enquiries').set('X-API-Key', demoKey).send({ formKey: 'contact-us', name: email.split('@')[0], email, productId: 'JRE' });
    await drainJobs();
    leads.push((await db('leads').orderBy('id', 'desc').first()).id);
  }
  const reps = await db('users').whereIn('email', ['rep1@example.com', 'rep2@example.com']).select('id', 'email');
  const ownerId = (await db('leads').where({ id: leads[0] }).first()).owner_id;
  const ownerEmail = reps.find((r: any) => r.id === ownerId).email;
  owner = api(await login(ownerEmail));
  other = api(await login(ownerEmail === 'rep1@example.com' ? 'rep2@example.com' : 'rep1@example.com'));
});
afterAll(async () => { await db.destroy(); });

describe('site visits', () => {
  it('are scheduled, listed on the Sales page and counted when done', async () => {
    const f = await owner.post('/follow-ups', { entityType: 'lead', entityId: leads[0], dueAt: future(2), type: 'site_visit', notes: 'Pick up from Whitefield' });
    expect(f.status).toBe(201);
    let s = (await owner.get(`/sales/summary?${range}`)).body.data;
    expect(s.upcomingVisits.map((v: any) => v.leadId)).toContain(leads[0]);
    expect((await owner.post(`/follow-ups/${f.body.data.id}/complete`, { outcome: 'Liked the villa', next: { dueAt: future(24), type: 'call' } })).status).toBe(200);
    s = (await owner.get(`/sales/summary?${range}`)).body.data;
    expect(s.cards.siteVisitsDone).toBe(1);
    expect(s.byProduct.find((p: any) => p.name === 'JR OneEast')).toMatchObject({ siteVisits: 1, bookings: 0 });
  });
});

describe('dashboard', () => {
  it('counts today and the last 14 days for the whole company', async () => {
    const d = (await admin.get('/dashboard/overview')).body.data;
    expect(d.newToday).toBe(2);
    expect(d.perDay).toHaveLength(14);
    expect(d.perDay[13]).toEqual({ day: today, count: 2 });
    expect(d.latestLeads).toHaveLength(2);
    expect(d.leadStatus.reduce((a: number, r: any) => a + r.count, 0)).toBe(2);
    expect(typeof d.unassigned).toBe('number');
    expect(d.todayLeads.map((l: any) => l.id).sort()).toEqual([...leads].sort());
  });

  it('can be limited to one product', async () => {
    const mine = (await admin.get(`/dashboard/overview?serviceId=${productId}`)).body.data;
    expect(mine.newToday).toBe(2);
    expect(mine.todayLeads).toHaveLength(2);
    const none = (await admin.get('/dashboard/overview?serviceId=999999')).body.data;
    expect(none).toMatchObject({ newToday: 0, todayLeads: [], latestLeads: [] });
    const s = (await admin.get(`/sales/summary?${range}&serviceId=${productId}`)).body.data;
    expect(s.byProduct).toHaveLength(1);
    expect(s.byProduct[0]).toMatchObject({ name: 'JR OneEast', enquiries: 2, enquiriesToday: 2 });
    expect((await admin.get(`/sales/summary?${range}&serviceId=999999`)).body.data.cards).toMatchObject({ enquiries: 0, bookings: 0 });
    const all = (await admin.get(`/sales/summary?${range}`)).body.data;
    expect(all.byProduct.find((p: any) => p.name === 'JR OneEast')).toMatchObject({ enquiriesToday: 2 });
  });

  it('shows every sales person the leads of all projects, and hides manager-only numbers', async () => {
    const mine = (await owner.get('/dashboard/overview')).body.data;
    expect(mine.latestLeads.map((l: any) => l.id)).toContain(leads[0]);
    const theirs = (await other.get('/dashboard/overview')).body.data;
    expect(theirs.latestLeads.map((l: any) => l.id)).toContain(leads[0]); // a colleague covering a day off sees it too
    expect(mine.unassigned).toBeNull();
    expect(mine.failedEnquiries).toBeNull();
  });
});

describe('bookings', () => {
  let bookingId: number;
  const booking = () => ({ leadId: leads[0], unitNo: 'V-12', totalPrice: 39500000, bookingAmount: 500000, bookingDate: today, paymentMode: 'cheque', paymentReference: 'CHQ-77' });

  it('validates the amounts and needs the right permission', async () => {
    expect((await owner.post('/bookings', { ...booking(), totalPrice: 0 })).status).toBe(400);
    expect((await owner.post('/bookings', { ...booking(), bookingAmount: 99999999 })).status).toBe(422);
    expect((await marketing.post('/bookings', booking())).status).toBe(403);
  });

  it('books a unit: lead becomes Converted, person becomes a customer, reminders are cleared', async () => {
    const r = await owner.post('/bookings', booking());
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ unitNo: 'V-12', totalPrice: 39500000, productName: 'JR OneEast' });
    bookingId = r.body.data.id;
    const lead = await db('leads').where({ id: leads[0] }).first();
    expect(lead.status).toBe('Converted');
    expect(lead.next_follow_up_at).toBeNull();
    expect((await db('contacts').where({ id: lead.contact_id }).first()).is_customer).toBe(1);
    const s = (await admin.get(`/sales/summary?${range}`)).body.data;
    expect(s.cards).toMatchObject({ bookings: 1, value: 39500000, bookingsToday: 1, valueToday: 39500000 });
    expect(s.byDay).toEqual([{ day: today, bookings: 1, value: 39500000 }]);
    const past = (await admin.get('/sales/summary?from=2020-01-01&to=2020-01-31')).body.data;
    expect(past.cards).toMatchObject({ bookings: 0, bookingsToday: 1 }); // today does not depend on the chosen period
    expect(past.byDay).toEqual([]);
  });

  it('never books the same unit twice for one product', async () => {
    const r = await admin.post('/bookings', { ...booking(), leadId: leads[1], unitNo: 'v-12' });
    expect(r.status).toBe(409);
    expect((await db('leads').where({ id: leads[1] }).first()).status).not.toBe('Converted');
  });

  it('records later payments and keeps the balance right', async () => {
    const pay = (amount: number) => owner.post(`/bookings/${bookingId}/payments`, { amount, paidOn: today, mode: 'upi', reference: 'UTR123' });
    expect((await pay(4000000)).status).toBe(201);
    let d = (await owner.get(`/bookings/${bookingId}/payments`)).body.data;
    expect(d.booking).toMatchObject({ totalPrice: 39500000, paid: 4500000, balance: 35000000 });
    expect(d.payments.map((p: any) => p.amount)).toEqual([500000, 4000000]); // the booking amount is the first payment
    expect(d.payments[0]).toMatchObject({ mode: 'cheque', reference: 'CHQ-77' });
    expect((await pay(35000001)).status).toBe(422); // more than the balance
    expect((await pay(0)).status).toBe(400);
    expect((await other.get(`/bookings/${bookingId}/payments`)).status).toBe(200); // a colleague can cover
    expect((await marketing.post(`/bookings/${bookingId}/payments`, { amount: 1, paidOn: today, mode: 'cash' })).status).toBe(403);
    expect((await marketing.get(`/bookings/${bookingId}/payments`)).body.data.payments[0]).not.toHaveProperty('amount');
    const s = (await admin.get(`/sales/summary?${range}`)).body.data;
    expect(s.cards).toMatchObject({ received: 4500000, pending: 35000000 });
    // the payment list (voice assistant: "who paid today")
    const list = (await admin.get(`/payments?from=${today}&to=${today}`)).body.data as any[];
    expect(list.map((p) => p.amount).sort((a, b) => a - b)).toEqual([500000, 4000000]);
    expect(list[0]).toHaveProperty('firstName');
    expect((await marketing.get(`/payments?from=${today}&to=${today}`)).body.data?.[0] ?? {}).not.toHaveProperty('amount');
    // a wrong entry: only a manager can remove it
    const wrong = d.payments[1].id;
    expect((await owner.del(`/bookings/${bookingId}/payments/${wrong}`)).status).toBe(403);
    expect((await admin.del(`/bookings/${bookingId}/payments/${wrong}`)).status).toBe(200);
    d = (await owner.get(`/bookings/${bookingId}/payments`)).body.data;
    expect(d.booking).toMatchObject({ paid: 500000, balance: 39000000 });
  });

  it('lists fully paid and part paid bookings separately', async () => {
    const ids = async (q: string) => ((await admin.get(`/bookings?${q}`)).body.data as any[]).map((b) => b.id);
    expect(await ids('payment=paid')).toEqual([]);
    expect(await ids('payment=pending')).toEqual([bookingId]);
    expect((await admin.get(`/sales/summary?${range}`)).body.data.cards).toMatchObject({ fullyPaid: 0, partPaid: 1 });
    expect((await owner.post(`/bookings/${bookingId}/payments`, { amount: 39000000, paidOn: today, mode: 'bank' })).status).toBe(201);
    expect(await ids('payment=paid')).toEqual([bookingId]);
    expect(await ids('payment=pending')).toEqual([]);
    expect((await admin.get(`/sales/summary?${range}`)).body.data.cards).toMatchObject({ fullyPaid: 1, partPaid: 0 });
    expect((await marketing.get('/bookings?payment=paid')).body.data).toHaveLength(1); // the filter is ignored without the right to see money
  });

  it('hides money from roles that may not see it', async () => {
    const list = (await marketing.get('/bookings')).body.data;
    expect(list[0].unitNo).toBe('V-12');
    expect(list[0]).not.toHaveProperty('totalPrice');
    const s = (await marketing.get(`/sales/summary?${range}`)).body.data;
    expect(s.cards).not.toHaveProperty('value');
    expect(s.cards).not.toHaveProperty('valueToday');
    for (const d of s.byDay) expect(d).not.toHaveProperty('value');
  });

  it('only a manager can cancel; the lead reopens and the unit is free again', async () => {
    expect((await owner.post(`/bookings/${bookingId}/cancel`, { reason: 'x' })).status).toBe(403);
    expect((await admin.post(`/bookings/${bookingId}/cancel`, { reason: 'Loan rejected' })).status).toBe(200);
    const lead = await db('leads').where({ id: leads[0] }).first();
    expect(lead.status).toBe('Qualified');
    expect((await db('contacts').where({ id: lead.contact_id }).first()).is_customer).toBe(0);
    expect((await admin.post('/bookings', { ...booking(), leadId: leads[1] })).status).toBe(201);
  });
});
