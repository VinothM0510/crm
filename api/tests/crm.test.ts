import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app, api, resetDatabase, login, adminLogin, future, settle } from './helpers';
import { db } from '../src/db/knex';
import { drainJobs } from '../src/core/jobs';
import { businessMinutesBetween, _internal as schedulers } from '../src/modules/automation/schedulers';

let demoKey: string;
let admin: ReturnType<typeof api>;
let manager: ReturnType<typeof api>;
let rep1: ReturnType<typeof api>;
let rep2: ReturnType<typeof api>;
let marketing: ReturnType<typeof api>;
let ids: Record<string, number> = {};

const submit = (body: Record<string, unknown>, key = demoKey, headers: Record<string, string> = {}) => {
  let r = request(app).post('/api/v1/public/enquiries').set('X-API-Key', key);
  for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
  return r.send({ formKey: 'contact-us', ...body });
};

beforeAll(async () => {
  ({ demoKey } = await resetDatabase());
  admin = api(await adminLogin());
  manager = api(await login('manager@example.com'));
  rep1 = api(await login('rep1@example.com'));
  rep2 = api(await login('rep2@example.com'));
  marketing = api(await login('marketing@example.com'));
  for (const email of ['rep1@example.com', 'rep2@example.com', 'manager@example.com']) {
    ids[email] = (await db('users').where({ email }).first()).id;
  }
});

afterAll(async () => {
  await db.destroy();
});

describe('auth', () => {
  it('rejects bad credentials with a single error shape', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({ email: 'rep1@example.com', password: 'nope' });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('requires a token for protected routes', async () => {
    const res = await request(app).get('/api/v1/leads');
    expect(res.status).toBe(401);
  });

  it('rotates refresh tokens and detects reuse', async () => {
    const agent = request.agent(app);
    const l = await agent.post('/api/v1/auth/login').send({ email: 'marketing@example.com', password: 'Demo@12345' });
    const firstCookie = l.headers['set-cookie'][0];
    const r1 = await request(app).post('/api/v1/auth/refresh').set('Cookie', firstCookie);
    expect(r1.status).toBe(200);
    const newCookie = r1.headers['set-cookie'][0];
    expect(newCookie).not.toBe(firstCookie);
    // replaying the rotated-out token revokes the whole session family
    const replay = await request(app).post('/api/v1/auth/refresh').set('Cookie', firstCookie);
    expect(replay.status).toBe(401);
    const afterTheft = await request(app).post('/api/v1/auth/refresh').set('Cookie', newCookie);
    expect(afterTheft.status).toBe(401);
  });

  it('locks the account after repeated failures', async () => {
    await db('users').where({ email: 'rep2@example.com' }).update({ failed_logins: 0, locked_until: null });
    for (let i = 0; i < 5; i++) await request(app).post('/api/v1/auth/login').send({ email: 'rep2@example.com', password: 'wrong-pass' });
    const res = await request(app).post('/api/v1/auth/login').send({ email: 'rep2@example.com', password: 'Demo@12345' });
    expect(res.status).toBe(423);
    await db('users').where({ email: 'rep2@example.com' }).update({ failed_logins: 0, locked_until: null });
  });
});

describe('public intake', () => {
  it('rejects a missing or wrong API key', async () => {
    expect((await request(app).post('/api/v1/public/enquiries').send({ formKey: 'contact-us', name: 'A', email: 'a@b.com' })).status).toBe(401);
    expect((await submit({ name: 'A', email: 'a@b.com' }, 'crm_live_wrong')).status).toBe(401);
  });

  it('validates the payload', async () => {
    const res = await submit({ name: 'No Contact Details' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    const bad = await submit({ name: 'Bad', email: 'not-an-email' });
    expect(bad.status).toBe(400);
  });

  it('stores the enquiry, then creates contact + lead + assignment + ack email + notification in the background', async () => {
    const res = await submit({
      name: 'Asha Rao', email: '  Asha.Rao@Acme-Corp.com ', phone: '98123 45678', countryCode: 'IN', company: 'Acme Corp', message: 'We need a new website',
      service: 'Web Development', utm_source: 'google', utm_campaign: 'brand-search', gclid: 'abc123', pageUrl: 'https://site.com/contact',
      consent: { given: true, policyVersion: 'v1' }, clientIp: '203.0.113.77', clientUserAgent: 'Mozilla/5.0 (iPhone)',
    }, demoKey, { 'Idempotency-Key': 'idem-1' });
    expect(res.status).toBe(202);
    expect(res.body.data.status).toBe('received');

    // stored immediately, before any background work
    const enq = await db('enquiries').where({ uuid: res.body.data.id }).first();
    expect(enq.status).toBe('received');
    expect(enq.email).toBe('asha.rao@acme-corp.com');
    expect(enq.phone_e164).toBe('+919812345678');
    expect(enq.ip).toBe('203.0.113.0'); // truncated
    expect(enq.device_type).toBe('mobile');
    expect(enq.consent_given).toBe(1);
    expect(await db('leads').count({ c: '*' }).first().then((r: any) => Number(r.c))).toBe(0);

    await drainJobs();

    const done = await db('enquiries').where({ id: enq.id }).first();
    expect(done.status).toBe('processed');
    const lead = await db('leads').where({ id: done.lead_id }).first();
    expect(lead.status).toBe('Assigned');
    expect([ids['rep1@example.com'], ids['rep2@example.com']]).toContain(lead.owner_id);
    expect(lead.utm_campaign).toBe('brand-search');
    const src = await db('lead_sources').where({ id: lead.source_id }).first();
    expect(src.name).toBe('Google Ads'); // gclid overrides the form default
    const company = await db('companies').where({ id: lead.company_id }).first();
    expect(company.name).toBe('Acme Corp');
    expect(company.domain).toBe('acme-corp.com');

    const ack = await db('email_logs').where({ kind: 'enquiry_ack', to_email: 'asha.rao@acme-corp.com' }).first();
    expect(ack.status).toBe('logged'); // console transport: recorded, not delivered
    expect(ack.subject).toContain('We received your enquiry');
    expect(ack.body_html).toContain('Asha');

    const notif = await db('notifications').where({ user_id: lead.owner_id, type: 'lead_assigned' }).first();
    expect(notif.link).toBe(`/leads/${lead.id}`);

    const types = (await db('activities').where({ entity_type: 'lead', entity_id: lead.id }).select('type')).map((a: any) => a.type);
    expect(types).toEqual(expect.arrayContaining(['lead_created', 'enquiry_received', 'assigned', 'ack_sent']));
    ids.lead1 = lead.id;
    ids.owner1 = lead.owner_id;
  });

  it('is idempotent on double submit', async () => {
    const again = await submit({ name: 'Asha Rao', email: 'asha.rao@acme-corp.com' }, demoKey, { 'Idempotency-Key': 'idem-1' });
    expect(again.status).toBe(200);
    expect(again.body.data.duplicate).toBe(true);
    expect(await db('enquiries').where({ idempotency_key: 'idem-1' }).count({ c: '*' }).first().then((r: any) => Number(r.c))).toBe(1);
  });

  it('attaches a repeat enquiry to the open lead instead of creating a new one', async () => {
    await submit({ name: 'Asha Rao', email: 'asha.rao@acme-corp.com', message: 'Also need hosting' });
    await drainJobs();
    expect(await db('leads').where({ contact_id: (await db('leads').where({ id: ids.lead1 }).first()).contact_id }).count({ c: '*' }).first().then((r: any) => Number(r.c))).toBe(1);
    const enq = await db('enquiries').where({ lead_id: ids.lead1 }).orderBy('id', 'desc').first();
    expect(enq.is_repeat).toBe(1);
    const n = await db('notifications').where({ user_id: ids.owner1, type: 'returning_visitor' }).first();
    expect(n).toBeTruthy();
  });

  it('round-robins a different person to the next owner', async () => {
    await submit({ name: 'Vikram Shah', email: 'vikram@other.com', phone: '9822211111' });
    await drainJobs();
    const lead = await db('leads as l').join('contacts as c', 'c.id', 'l.contact_id').where('c.email', 'vikram@other.com').select('l.*').first();
    expect(lead.owner_id).not.toBe(ids.owner1);
    expect([ids['rep1@example.com'], ids['rep2@example.com']]).toContain(lead.owner_id);
    ids.lead2 = lead.id;
    ids.owner2 = lead.owner_id;
  });

  it('flags a soft duplicate (same phone, different email) for review instead of merging', async () => {
    await submit({ name: 'Vikram S', email: 'vikram.work@elsewhere.com', phone: '9822211111' });
    await drainJobs();
    const lead = await db('leads as l').join('contacts as c', 'c.id', 'l.contact_id').where('c.email', 'vikram.work@elsewhere.com').select('l.*').first();
    expect(lead.id).not.toBe(ids.lead2);
    expect(lead.possible_duplicate_of_id).toBe(ids.lead2);
    ids.lead3 = lead.id;
    const queue = await admin.get('/leads/duplicates');
    expect(queue.body.data.map((r: any) => r.id)).toContain(lead.id);
  });

  it('accepts but quietly drops honeypot spam', async () => {
    const res = await submit({ name: 'Bot', email: 'bot@spam.com', _hp: 'http://spam' });
    expect(res.status).toBe(202);
    await drainJobs();
    const e = await db('enquiries').where({ email: 'bot@spam.com' }).first();
    expect(e.status).toBe('spam');
    expect(e.lead_id).toBeNull();
  });

  it('enforces the origin allow-list on a key', async () => {
    const r = await admin.post('/api-keys', { name: 'Locked', allowedOrigins: ['https://good.example.com'] });
    expect(r.status).toBe(201);
    const key = r.body.data.key;
    const bad = await request(app).post('/api/v1/public/enquiries').set('X-API-Key', key).set('Origin', 'https://evil.example.com').send({ formKey: 'contact-us', name: 'X', email: 'x@y.com' });
    expect(bad.status).toBe(403);
    const good = await request(app).post('/api/v1/public/enquiries').set('X-API-Key', key).set('Origin', 'https://good.example.com').send({ formKey: 'contact-us', name: 'X', email: 'x@y.com' });
    expect(good.status).toBe(202);
    await drainJobs();
  });
});

describe('permissions and data scope', () => {
  const ownerApi = () => (ids.owner1 === ids['rep1@example.com'] ? rep1 : rep2);
  const otherApi = () => (ids.owner1 === ids['rep1@example.com'] ? rep2 : rep1);

  it('every sales executive sees the leads of all projects, so a colleague can cover a day off', async () => {
    expect((await ownerApi().get(`/leads/${ids.lead1}`)).status).toBe(200);
    expect((await otherApi().get(`/leads/${ids.lead1}`)).status).toBe(200);
    const list = await otherApi().get('/leads?limit=100');
    expect(list.body.data.some((l: any) => l.id === ids.lead1)).toBe(true);
    // ...and can work on it
    expect((await otherApi().post('/notes', { entityType: 'lead', entityId: ids.lead1, body: 'Covering for a colleague' })).status).toBe(201);
  });

  it('managers see their team, admins everything', async () => {
    expect((await manager.get(`/leads/${ids.lead1}`)).status).toBe(200);
    expect((await admin.get(`/leads/${ids.lead1}`)).status).toBe(200);
  });

  it('403 when the permission is missing; marketing is read-only and cannot see values', async () => {
    expect((await marketing.get(`/leads/${ids.lead1}`)).status).toBe(200);
    expect((await marketing.post(`/leads/${ids.lead1}/status`, { status: 'Contacted' })).status).toBe(403);
    expect((await marketing.patch(`/leads/${ids.lead1}`, { title: 'x' })).status).toBe(403);
    expect((await marketing.get('/users')).status).toBe(403);
    const detail = await marketing.get(`/leads/${ids.lead1}`);
    expect(detail.body.data).not.toHaveProperty('expectedValue');
  });

  it('only managers can reassign; reps cannot', async () => {
    expect((await ownerApi().post(`/leads/${ids.lead1}/assign`, { ownerId: ids['rep1@example.com'] })).status).toBe(403);
    const r = await manager.post(`/leads/${ids.lead1}/assign`, { ownerId: ids.owner1 });
    expect(r.status).toBe(200);
  });

  it('admins cannot touch Super Admins or manage roles', async () => {
    await admin.post('/users', { name: 'Ops Admin', email: 'ops@example.com', password: 'Passw0rd!x', roleId: (await db('roles').where({ name: 'Admin' }).first()).id });
    const opsApi = api(await login('ops@example.com', 'Passw0rd!x'));
    const sa = await db('users').where({ email: 'admin@example.com' }).first();
    expect((await opsApi.patch(`/users/${sa.id}`, { name: 'Hacked' })).status).toBe(403);
    expect((await opsApi.post('/roles', { name: 'X', permissions: {} })).status).toBe(403);
  });
});

describe('lead workflow rules', () => {
  const ownerApi = () => (ids.owner1 === ids['rep1@example.com'] ? rep1 : rep2);

  it('blocks invalid transitions and enforces the next-follow-up rule', async () => {
    const bad = await ownerApi().post(`/leads/${ids.lead1}/status`, { status: 'Qualified' });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('INVALID_TRANSITION');

    const noDate = await ownerApi().post(`/leads/${ids.lead1}/status`, { status: 'Contacted' });
    expect(noDate.status).toBe(422);
    expect(noDate.body.error.code).toBe('FOLLOW_UP_REQUIRED');

    const ok = await ownerApi().post(`/leads/${ids.lead1}/status`, { status: 'Contacted', nextFollowUpAt: future(2) });
    expect(ok.status).toBe(200);
    expect(ok.body.data.status).toBe('Contacted');
    expect(ok.body.data.nextFollowUpAt).toBeTruthy();
    const lead = await db('leads').where({ id: ids.lead1 }).first();
    expect(lead.first_response_at).toBeTruthy();
    const hist = await db('lead_status_history').where({ lead_id: ids.lead1 }).orderBy('id');
    expect(hist.map((h: any) => h.to_status)).toEqual(['New', 'Assigned', 'Contacted']);
  });

  it('cannot complete the last follow-up of a Contacted lead without scheduling the next', async () => {
    const f = await db('follow_ups').where({ entity_type: 'lead', entity_id: ids.lead1, status: 'pending' }).first();
    const noNext = await ownerApi().post(`/follow-ups/${f.id}/complete`, { outcome: 'Spoke, wants quote' });
    expect(noNext.status).toBe(422);
    expect(noNext.body.error.code).toBe('FOLLOW_UP_REQUIRED');
    const ok = await ownerApi().post(`/follow-ups/${f.id}/complete`, { outcome: 'Spoke, wants quote', next: { dueAt: future(48), type: 'email' } });
    expect(ok.status).toBe(200);
    expect(ok.body.data.status).toBe('done');
    const lead = await db('leads').where({ id: ids.lead1 }).first();
    expect(lead.next_follow_up_at).toBeTruthy();
  });

  it('requires a reason for Lost and Unqualified from the managed list', async () => {
    const noReason = await ownerApi().post(`/leads/${ids.lead1}/status`, { status: 'Lost' });
    expect(noReason.status).toBe(422);
    expect(noReason.body.error.code).toBe('REASON_REQUIRED');
    const wrongList = await db('lost_reasons').where({ applies_to: 'unqualified' }).first();
    const bad = await ownerApi().post(`/leads/${ids.lead1}/status`, { status: 'Lost', lostReasonId: wrongList.id });
    expect(bad.status).toBe(400);
  });

  it('moves through Qualifying -> Qualified and converts in one action (idempotently)', async () => {
    expect((await ownerApi().post(`/leads/${ids.lead1}/status`, { status: 'Qualifying' })).status).toBe(200);
    expect((await ownerApi().post(`/leads/${ids.lead1}/status`, { status: 'Qualified' })).status).toBe(200);

    const conv = await ownerApi().post(`/leads/${ids.lead1}/convert`, { value: 250000, companyName: 'Acme Corp' });
    expect(conv.status).toBe(201);
    const dealId = conv.body.data.dealId;
    expect(dealId).toBeTruthy();

    const lead = await db('leads').where({ id: ids.lead1 }).first();
    expect(lead.status).toBe('Converted');
    expect(lead.deal_id).toBe(dealId);
    expect(lead.next_follow_up_at).toBeNull();
    const contact = await db('contacts').where({ id: lead.contact_id }).first();
    expect(contact.is_customer).toBe(1);
    const deal = await db('deals as d').join('pipeline_stages as s', 's.id', 'd.stage_id').where('d.id', dealId).select('d.*', 's.name as stage').first();
    expect(deal.stage).toBe('Discovery');
    expect(Number(deal.value)).toBe(250000);
    // original enquiry copied to the deal; lead history kept
    const note = await db('notes').where({ entity_type: 'deal', entity_id: dealId }).first();
    expect(note.body).toContain('Original enquiry');

    const again = await ownerApi().post(`/leads/${ids.lead1}/convert`, {});
    expect(again.status).toBe(200);
    expect(again.body.data.dealId).toBe(dealId);
    expect(again.body.data.alreadyConverted).toBe(true);
    expect(await db('deals').where({ lead_id: ids.lead1 }).count({ c: '*' }).first().then((r: any) => Number(r.c))).toBe(1);
    ids.deal1 = dealId;
  });

  it('a Converted lead is final', async () => {
    const res = await ownerApi().post(`/leads/${ids.lead1}/status`, { status: 'Lost', lostReasonId: (await db('lost_reasons').where({ applies_to: 'lead' }).first()).id });
    expect(res.status).toBe(422);
  });

  it('only managers can reopen a Lost lead', async () => {
    const owner2Api = ids.owner2 === ids['rep1@example.com'] ? rep1 : rep2;
    const reason = await db('lost_reasons').where({ applies_to: 'lead', name: 'No response' }).first();
    // needs a prior status step because Assigned -> Lost is not allowed
    expect((await owner2Api.post(`/leads/${ids.lead2}/status`, { status: 'Attempted Contact' })).status).toBe(200);
    expect((await owner2Api.post(`/leads/${ids.lead2}/status`, { status: 'Lost', lostReasonId: reason.id, reason: 'Phone off' })).status).toBe(200);
    expect((await owner2Api.post(`/leads/${ids.lead2}/status`, { status: 'Assigned' })).status).toBe(403);
    const reopened = await manager.post(`/leads/${ids.lead2}/status`, { status: 'Assigned' });
    expect(reopened.status).toBe(200);
    expect(reopened.body.data.status).toBe('Assigned');
  });
});

describe('deals and pipeline', () => {
  const ownerApi = () => (ids.owner1 === ids['rep1@example.com'] ? rep1 : rep2);
  let stages: Record<string, number> = {};

  beforeAll(async () => {
    for (const s of await db('pipeline_stages')) stages[s.name] = s.id;
  });

  it('shows the kanban board with weighted values', async () => {
    const res = await ownerApi().get('/deals/board');
    expect(res.status).toBe(200);
    const col = res.body.data.lanes.find((c: any) => c.stage.name === 'Discovery');
    expect(col.deals.length).toBe(1);
    // every API field is camelCase, including nested rows (regression: a "columns" key used to bypass the converter)
    expect(col.deals[0]).toHaveProperty('ownerName');
    expect(col.deals[0]).toHaveProperty('firstName');
    expect(col.deals[0]).not.toHaveProperty('owner_name');
    expect(col.totalValue).toBe(250000);
    expect(col.weightedValue).toBe(50000); // 20%
  });

  it('requires a lost reason and a review date where the blueprint says so', async () => {
    const noReason = await ownerApi().post(`/deals/${ids.deal1}/stage`, { stageId: stages['Lost'] });
    expect(noReason.status).toBe(422);
    const noDate = await ownerApi().post(`/deals/${ids.deal1}/stage`, { stageId: stages['On Hold'] });
    expect(noDate.status).toBe(422);
    const hold = await ownerApi().post(`/deals/${ids.deal1}/stage`, { stageId: stages['On Hold'], reviewDate: '2030-01-15' });
    expect(hold.status).toBe(200);
    expect(await db('follow_ups').where({ entity_type: 'deal', entity_id: ids.deal1, status: 'pending' }).count({ c: '*' }).first().then((r: any) => Number(r.c))).toBe(1);
  });

  it('marks a deal Won and records history', async () => {
    expect((await ownerApi().post(`/deals/${ids.deal1}/stage`, { stageId: stages['Negotiation'] })).status).toBe(200);
    const won = await ownerApi().post(`/deals/${ids.deal1}/won`);
    expect(won.status).toBe(200);
    expect(won.body.data.wonAt).toBeTruthy();
    const detail = await ownerApi().get(`/deals/${ids.deal1}`);
    expect(detail.body.data.stageHistory.length).toBeGreaterThanOrEqual(4);
    // closing clears pending follow-ups
    expect(await db('follow_ups').where({ entity_type: 'deal', entity_id: ids.deal1, status: 'pending' }).whereNull('deleted_at').count({ c: '*' }).first().then((r: any) => Number(r.c))).toBe(0);
    // marketing cannot see deal value
    const m = await marketing.get(`/deals/${ids.deal1}`);
    expect(m.status).toBe(200);
    expect(m.body.data).not.toHaveProperty('value');
  });
});

describe('manual leads, duplicates and merge', () => {
  it('warns on an existing open lead and returns 409', async () => {
    const src = await db('lead_sources').where({ name: 'Phone' }).first();
    const res = await manager.post('/leads', { firstName: 'Vikram', email: 'vikram@other.com', sourceId: src.id });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('DUPLICATE_LEAD');
  });

  it('live duplicate check works', async () => {
    const res = await manager.get('/leads/check-duplicate?email=vikram@other.com');
    expect(res.body.data.duplicate).toBe(true);
  });

  it('creates a manual lead for a new person', async () => {
    const src = await db('lead_sources').where({ name: 'Referral' }).first();
    const res = await manager.post('/leads', { firstName: 'Neha', lastName: 'Kapoor', email: 'neha@newco.in', phone: '9811100000', sourceId: src.id, message: 'Referred by Ramesh' });
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('Assigned');
    ids.lead4 = res.body.data.id;
    ids.owner4 = res.body.data.ownerId;
  });

  it('merges a duplicate into the original, moving enquiries and keeping history', async () => {
    const before = await db('enquiries').where({ lead_id: ids.lead3 }).count({ c: '*' }).first().then((r: any) => Number(r.c));
    expect(before).toBe(1);
    const res = await manager.post(`/leads/${ids.lead3}/merge`, { targetLeadId: ids.lead2 });
    expect(res.status).toBe(200);
    const src = await db('leads').where({ id: ids.lead3 }).first();
    expect(src.status).toBe('Duplicate');
    expect(src.duplicate_of_id).toBe(ids.lead2);
    expect(await db('enquiries').where({ lead_id: ids.lead2 }).count({ c: '*' }).first().then((r: any) => Number(r.c))).toBe(2);
    expect((await manager.get('/leads/duplicates')).body.data.map((r: any) => r.id)).not.toContain(ids.lead3);
  });

  it('bulk assign reports per-lead results', async () => {
    const res = await manager.post('/leads/bulk', { ids: [ids.lead4, 999999], action: 'priority', priority: 'high' });
    expect(res.status).toBe(200);
    expect(res.body.data.succeeded).toBe(1);
    expect(res.body.data.failed).toBe(1);
  });
});

describe('work: tasks, notes, timeline, communications, attachments', () => {
  it('adds notes and logs a call with the next follow-up in one call', async () => {
    const n = await manager.post('/notes', { entityType: 'lead', entityId: ids.lead4, body: 'Prefers WhatsApp' });
    expect(n.status).toBe(201);
    const c = await manager.post('/communications', { entityType: 'lead', entityId: ids.lead4, channel: 'call', outcome: 'Interested', duration: 300, next: { dueAt: future(24), type: 'call' } });
    expect(c.status).toBe(201);
    const lead = await db('leads').where({ id: ids.lead4 }).first();
    expect(lead.first_response_at).toBeTruthy();
    expect(lead.next_follow_up_at).toBeTruthy();
    const tl = await manager.get(`/leads/${ids.lead4}/timeline`);
    const types = tl.body.data.map((a: any) => a.type);
    expect(types).toEqual(expect.arrayContaining(['note_added', 'call_logged', 'followup_scheduled', 'lead_created']));
  });

  it('creates and completes a task, and lists follow-ups by view', async () => {
    const t = await rep1.post('/tasks', { title: 'Prepare proposal', dueAt: future(1) });
    expect(t.status).toBe(201);
    expect((await rep1.post(`/tasks/${t.body.data.id}/complete`)).body.data.status).toBe('done');
    const upcoming = await manager.get('/follow-ups?view=upcoming');
    expect(upcoming.status).toBe(200);
    expect(upcoming.body.meta.total).toBeGreaterThanOrEqual(1);
    // a rep only sees follow-ups assigned to them
    const repView = await rep1.get('/follow-ups?view=upcoming');
    expect(repView.body.data.every((f: any) => f.assignedTo === ids['rep1@example.com'])).toBe(true);
  });

  it('uploads and downloads an attachment, and blocks dangerous types', async () => {
    const up = await request(app).post('/api/v1/attachments').set('Authorization', `Bearer ${await login('manager@example.com')}`)
      .field('entityType', 'lead').field('entityId', String(ids.lead4)).attach('file', Buffer.from('hello proposal'), 'proposal.txt');
    expect(up.status).toBe(201);
    const bad = await request(app).post('/api/v1/attachments').set('Authorization', `Bearer ${await login('manager@example.com')}`)
      .field('entityType', 'lead').field('entityId', String(ids.lead4)).attach('file', Buffer.from('x'), 'malware.exe');
    expect(bad.status).toBe(400);
    const dl = await request(app).get(`/api/v1/attachments/${up.body.data.id}`).set('Authorization', `Bearer ${await login('manager@example.com')}`).responseType('blob');
    expect(dl.status).toBe(200);
    expect(dl.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.from(dl.body).toString()).toBe('hello proposal');
    // sales people share all leads, so a colleague can download it too
    const otherRep = ids.owner4 === ids['rep1@example.com'] ? rep2 : rep1;
    expect((await otherRep.get(`/attachments/${up.body.data.id}`)).status).toBe(200);
    // a role limited to its own leads cannot
    await admin.post('/users', { name: 'Support One', email: 'support-one@example.com', password: 'Passw0rd!x', roleId: (await db('roles').where({ name: 'Support / Account Manager' }).first()).id });
    const support = api(await login('support-one@example.com', 'Passw0rd!x'));
    expect(await support.get(`/attachments/${up.body.data.id}`).then((r) => r.status)).toBe(404);
  });

  it('sends an email from a template to a lead and logs it', async () => {
    const tpl = await db('email_templates').where({ tpl_key: 'intro_after_call' }).first();
    const res = await manager.post('/emails/send', { entityType: 'lead', entityId: ids.lead4, templateId: tpl.id });
    expect(res.status).toBe(202);
    await drainJobs();
    const log = await db('email_logs').where({ id: res.body.data.id }).first();
    expect(log.status).toBe('logged');
    expect(log.body_html).toContain('Neha');
  });
});

describe('dashboard, reports, search, export, import', () => {
  it('returns role-scoped dashboard KPIs', async () => {
    const a = await admin.get('/dashboard/summary');
    expect(a.status).toBe(200);
    expect(a.body.data.totalLeads.value).toBeGreaterThanOrEqual(4);
    expect(a.body.data.scope).toBe('all');
    const r = await rep1.get('/dashboard/summary');
    expect(r.body.data.scope).toBe('own');
    expect(r.body.data.totalLeads.value).toBeLessThan(a.body.data.totalLeads.value);
    const m = await marketing.get('/dashboard/summary');
    expect(m.body.data.openDealValue).toBeNull();
    expect((await admin.get('/dashboard/charts')).status).toBe(200);
    expect((await rep1.get('/dashboard/today')).status).toBe(200);
    expect((await admin.get('/dashboard/activity')).status).toBe(200);
  });

  it('never leaks snake_case keys anywhere in list/detail responses', async () => {
    const snake = (o: unknown, path = ''): string[] => {
      if (Array.isArray(o)) return o.flatMap((x, i) => snake(x, `${path}[${i}]`));
      if (o && typeof o === 'object') return Object.entries(o).flatMap(([k, v]) => [...(/^[a-z]+_[a-z]/.test(k) && !/^[a-z]+:[a-z]+/.test(k) ? [`${path}.${k}`] : []), ...snake(v, `${path}.${k}`)]);
      return [];
    };
    const lead = (await admin.get('/leads?limit=5')).body;
    const paths = ['/leads?limit=5', `/leads/${ids.lead4}`, '/deals?limit=5', '/deals/board', '/contacts?limit=5', '/companies?limit=5', '/follow-ups?limit=5', '/tasks?limit=5', '/enquiries?limit=5',
      '/email-logs?limit=5', '/users', '/roles', '/pipelines', '/forms', '/assignment-rules', '/sla-policies', '/notifications', '/dashboard/summary', '/dashboard/charts', '/dashboard/today', '/dashboard/activity', '/settings'];
    expect(lead.data.length).toBeGreaterThan(0);
    for (const p of paths) {
      const res = await admin.get(p);
      expect(res.status, p).toBe(200);
      // business_hours is stored data under the settings document, keys inside JSON documents are intentionally verbatim
      const leaks = snake(res.body).filter((k) => !/\.(businessHours|raw_payload|rawPayload|conditions|metadata)\./.test(k) && !/\.settings?\.business_hours/.test(k));
      expect(leaks, `${p} leaked: ${leaks.join(', ')}`).toEqual([]);
    }
  });

  it('serves every report', async () => {
    for (const p of ['lead-sources', 'lead-sources?groupBy=campaign', 'funnel', 'sales-performance', 'lost-reasons', 'response-time', 'forecast']) {
      const res = await admin.get(`/reports/${p}`);
      expect(res.status, p).toBe(200);
    }
    const f = await admin.get('/reports/funnel');
    expect(f.body.data[0].step).toBe('New');
    expect(f.body.data[0].count).toBeGreaterThanOrEqual(3);
    expect((await marketing.get('/reports/lead-sources')).status).toBe(200);
    expect((await marketing.get('/reports/forecast')).status).toBe(403);
  });

  it('searches across records within scope', async () => {
    const res = await admin.get('/search?q=Asha');
    expect(res.body.data.contacts.length).toBe(1);
    const none = await rep1.get('/search?q=zzzzzz');
    expect(none.body.data.leads).toEqual([]);
  });

  it('exports leads as xlsx and reports as xlsx', async () => {
    const x = await manager.get('/leads/export?format=xlsx');
    expect(x.status).toBe(200);
    expect(x.headers['content-type']).toContain('spreadsheetml');
    expect((await marketing.get('/leads/export')).status).toBe(403);
    const rep = await admin.post('/reports/export', { report: 'lead-sources' });
    expect(rep.status).toBe(200);
  });

  it('imports leads with dedupe through a background job', async () => {
    const src = await db('lead_sources').where({ name: 'Email' }).first();
    const res = await admin.post('/leads/import', {
      sourceId: src.id,
      mapping: { 'Full Name': 'name', 'E-mail': 'email', Mobile: 'phone', Org: 'company' },
      rows: [
        { 'Full Name': 'Ravi Kumar', 'E-mail': 'ravi@imp.com', Mobile: '9877700001', Org: 'Imp Co' },
        { 'Full Name': 'Neha Kapoor', 'E-mail': 'neha@newco.in', Mobile: '', Org: '' }, // already an open lead
        { 'Full Name': '', 'E-mail': 'noname@imp.com', Mobile: '', Org: '' }, // invalid
      ],
    });
    expect(res.status).toBe(202);
    await drainJobs();
    const job = await admin.get(`/import-jobs/${res.body.data.id}`);
    expect(job.body.data.status).toBe('done');
    expect(job.body.data.createdCount).toBe(1);
    expect(job.body.data.linkedCount).toBe(1);
    expect(job.body.data.failedCount).toBe(1);
    expect(job.body.data.errorReport[0].row).toBe(4);
  });
});

describe('automation', () => {
  it('computes business minutes inside office hours only', () => {
    const hours = { start: '09:30', end: '18:30', days: [1, 2, 3, 4, 5] };
    // Mon 2026-11-23 17:30 IST -> Tue 09:45 IST = 60 + 15 business minutes
    const from = new Date('2026-11-23T12:00:00Z');
    const to = new Date('2026-11-24T04:15:00Z');
    expect(businessMinutesBetween(from, to, hours, 'Asia/Kolkata')).toBe(75);
    // Saturday contributes nothing
    expect(businessMinutesBetween(new Date('2026-11-28T05:00:00Z'), new Date('2026-11-28T11:00:00Z'), hours, 'Asia/Kolkata')).toBe(0);
  });

  it('flags a lead that breaches the first-response SLA and alerts managers', async () => {
    const src = await db('lead_sources').where({ name: 'Phone' }).first();
    const created = await manager.post('/leads', { firstName: 'Slow', email: 'slow@example.org', sourceId: src.id, ownerId: ids['rep1@example.com'] });
    const id = created.body.data.id;
    // pretend it has been sitting untouched for 20 days (always includes office hours)
    await db('leads').where({ id }).update({ created_at: new Date(Date.now() - 20 * 86_400_000), assigned_at: new Date(Date.now() - 20 * 86_400_000) });
    await schedulers.slaCheck();
    await settle();
    const lead = await db('leads').where({ id }).first();
    expect(lead.sla_breached_at).toBeTruthy();
    const alert = await db('notifications').where({ user_id: ids['manager@example.com'], type: 'sla_breach' }).first();
    expect(alert.title).toContain('SLA breached');
    // running again does not re-alert
    const before = await db('notifications').where({ type: 'sla_breach' }).count({ c: '*' }).first();
    await schedulers.slaCheck();
    await settle();
    const after = await db('notifications').where({ type: 'sla_breach' }).count({ c: '*' }).first();
    expect(Number((after as any).c)).toBe(Number((before as any).c));
  });

  it('resurfaces nurtured leads on their follow-up date', async () => {
    const owner = ids.owner2 === ids['rep1@example.com'] ? rep1 : rep2;
    const first = await owner.post(`/leads/${ids.lead2}/status`, { status: 'Attempted Contact' });
    expect(first.status).toBe(200);
    // Nurturing is no longer offered; records already in it still come back to sales
    for (const status of ['Nurturing', 'Unqualified']) {
      expect((await owner.post(`/leads/${ids.lead2}/status`, { status, nextFollowUpAt: future(48) })).status).toBe(422);
    }
    await db('leads').where({ id: ids.lead2 }).update({ status: 'Nurturing' });
    await db('follow_ups').insert({ uuid: 'nurture-test', entity_type: 'lead', entity_id: ids.lead2, assigned_to: ids.owner2, due_at: new Date(), type: 'call', status: 'pending' });
    await db('follow_ups').where({ entity_type: 'lead', entity_id: ids.lead2, status: 'pending' }).update({ due_at: new Date(Date.now() - 60_000) });
    await db('leads').where({ id: ids.lead2 }).update({ next_follow_up_at: new Date(Date.now() - 60_000) });
    await schedulers.nurtureResurface();
    const lead = await db('leads').where({ id: ids.lead2 }).first();
    expect(lead.status).toBe('Contacted');
    await schedulers.followUpReminders();
    await settle();
    expect(await db('notifications').where({ type: 'followup_due' }).first()).toBeTruthy();
  });
});

describe('administration', () => {
  it('creates a custom role with scoped permissions and writes the audit log', async () => {
    const res = await api(await login('admin@example.com', 'Admin@12345')).post('/roles', { name: 'Intern', description: 'View only own', permissions: { 'leads:view': 'own' } });
    expect(res.status).toBe(201);
    const audit = await admin.get('/audit-logs?action=role.create');
    expect(audit.body.data.length).toBeGreaterThan(0);
  });

  it('deletes a user only after their open leads are moved, and frees the email', async () => {
    const roleId = (await db('roles').where({ name: 'Sales Executive' }).first()).id;
    const body = { name: 'Leaver', email: 'leaver@example.com', password: 'Demo@12345', roleId };
    const id = (await admin.post('/users', body)).body.data.id;
    const lead = await db('leads').whereNull('deleted_at').whereNotIn('status', ['Lost', 'Converted', 'Unqualified', 'Duplicate']).first();
    await db('leads').where({ id: lead.id }).update({ owner_id: id });

    expect((await admin.del(`/users/${id}`)).status).toBe(409);
    await db('leads').where({ id: lead.id }).update({ owner_id: lead.owner_id });
    expect((await admin.del(`/users/${id}`)).status).toBe(200);

    expect((await admin.get(`/users/${id}`)).status).toBe(404);
    expect((await request(app).post('/api/v1/auth/login').send({ email: body.email, password: body.password })).status).toBe(401);
    expect((await admin.post('/users', body)).status).toBe(201);
  });

  it('filters leads by the role of the person holding them', async () => {
    const roles = (await rep1.get('/leads/roles')).body.data as any[];
    const sales = roles.find((r) => r.name === 'Sales Executive');
    const rows = (await admin.get(`/leads?role=${sales.id}&limit=100`)).body.data as any[];
    const holders = await db('users').where({ role_id: sales.id }).pluck('id');
    const expected = await db('leads').whereNull('deleted_at').whereIn('owner_id', holders).pluck('id');
    expect(rows.map((r) => r.id).sort()).toEqual(expected.sort());
  });

  it('never returns api key secrets after creation and masks hashes in audit', async () => {
    const created = await admin.post('/api-keys', { name: 'Secret check' });
    const fullKey: string = created.body.data.key;
    expect(fullKey.startsWith('crm_live_')).toBe(true);
    const list = await admin.get('/api-keys');
    const text = JSON.stringify(list.body);
    expect(text).not.toContain(fullKey); // only the short prefix is ever shown again
    expect(text).not.toContain('keyHash');
    // a revoked key stops working immediately
    expect((await admin.del(`/api-keys/${created.body.data.id}`)).status).toBe(200);
    const res = await request(app).post('/api/v1/public/enquiries').set('X-API-Key', fullKey).send({ formKey: 'contact-us', name: 'X', email: 'rev@x.com' });
    expect(res.status).toBe(401);
  });

  it('exposes failed background jobs for retry', async () => {
    await db('jobs').insert({ type: 'email.send', payload: JSON.stringify({ logId: 424242 }), status: 'dead', attempts: 5, last_error: 'boom' });
    const list = await admin.get('/admin/jobs?status=dead');
    expect(list.body.data.length).toBe(1);
    expect((await admin.post(`/admin/jobs/${list.body.data[0].id}/retry`)).status).toBe(200);
    expect((await rep1.get('/admin/jobs')).status).toBe(403);
  });

  it('exports and erases a contact on request (privacy)', async () => {
    const c = await db('contacts').where({ email: 'neha@newco.in' }).first();
    const exp = await admin.get(`/contacts/${c.id}/export-data`);
    expect(exp.status).toBe(200);
    expect(exp.body.data.contact.email).toBe('neha@newco.in');
    expect((await admin.post(`/contacts/${c.id}/anonymize`)).status).toBe(200);
    const after = await db('contacts').where({ id: c.id }).first();
    expect(after.email).toBeNull();
    expect(after.first_name).toBe('Erased');
  });
});
