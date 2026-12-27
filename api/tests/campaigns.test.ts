import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app, api, resetDatabase, login, adminLogin, future } from './helpers';
import { db } from '../src/db/knex';
import { drainJobs } from '../src/core/jobs';
import { unsubscribeToken } from '../src/modules/campaigns/campaigns.service';

let demoKey: string;
let admin: ReturnType<typeof api>;
let marketing: ReturnType<typeof api>;
let rep1: ReturnType<typeof api>;
let manager: ReturnType<typeof api>;
const ids: Record<string, number> = {};

const submit = (body: Record<string, unknown>) =>
  request(app).post('/api/v1/public/enquiries').set('X-API-Key', demoKey).send({ formKey: 'contact-us', ...body });

beforeAll(async () => {
  ({ demoKey } = await resetDatabase());
  admin = api(await adminLogin());
  marketing = api(await login('marketing@example.com'));
  rep1 = api(await login('rep1@example.com'));
  manager = api(await login('manager@example.com'));
  // a project, like the one in the team's existing CRM
  await admin.post('/services', { name: 'JR QUEENSTOWN', category: 'Real estate' });
});
afterAll(async () => { await db.destroy(); });

describe('real-estate lead fields', () => {
  it('captures alternate number, location, project, campaign, ad name and primary requirement from the website form', async () => {
    const res = await submit({
      name: 'Ravikumar Prabhakar', email: 'ravi.shastry@example.com', phone: '9845051758', alternatePhone: '9000011111', location: 'Hosur Road, Bengaluru', city: 'Bengaluru',
      project: 'JR QUEENSTOWN', message: 'Looking for a 30x40 plot near the highway', utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'queenstown-launch', utm_content: 'Ad-Creative-7',
    });
    expect(res.status).toBe(202);
    await drainJobs();
    const lead = (await admin.get('/leads?q=Ravikumar')).body.data[0];
    expect(lead.serviceName).toBe('JR QUEENSTOWN'); // project
    expect(lead.alternateNumber).toBe('9000011111');
    expect(lead.location).toBe('Hosur Road, Bengaluru');
    expect(lead.city).toBe('Bengaluru');
    expect(lead.adName).toBe('Ad-Creative-7');
    expect(lead.utmCampaign).toBe('queenstown-launch');
    expect(lead.primaryRequirements).toContain('30x40 plot');
    expect(lead.mainSource).toBe('Digital Marketing');
    ids.lead = lead.id;
    ids.contact = lead.contactId;
  });

  it('shows the lead detail fields: creator, times of call and re-engagement count', async () => {
    await manager.post('/communications', { entityType: 'lead', entityId: ids.lead, channel: 'call', outcome: 'Not reachable' });
    await submit({ name: 'Ravikumar Prabhakar', email: 'ravi.shastry@example.com', message: 'Please call me back' });
    await drainJobs();
    const d = (await admin.get(`/leads/${ids.lead}`)).body.data;
    expect(d.timesOfCall).toBe(1);
    expect(d.reEngagementCount).toBe(1);
    expect(d).toHaveProperty('secondContactName');
    expect(d).toHaveProperty('originallyCreatedBy');
  });

  it('edits the second contact and alternate number on the contact', async () => {
    const r = await admin.patch(`/contacts/${ids.contact}`, { secondContactName: 'Mrs Shastry', secondContactNumber: '9000022222', alternateNumber: '9000033333' });
    expect(r.status).toBe(200);
    const d = (await admin.get(`/leads/${ids.lead}`)).body.data;
    expect(d.secondContactName).toBe('Mrs Shastry');
    expect(d.alternateNumber).toBe('9000033333');
  });

  it('serves the tab counts and the Tomorrow follow-up filter', async () => {
    const c = (await admin.get('/leads/counts')).body.data;
    expect(c.all).toBeGreaterThanOrEqual(1);
    expect(c.fresh).toBe((c.byStatus.New ?? 0) + (c.byStatus.Assigned ?? 0));
    expect(c.fresh + c.notInterested).toBeLessThanOrEqual(c.all);
    expect((await admin.get('/leads?followUpDue=tomorrow')).status).toBe(200);
    expect((await admin.get('/leads?mainSource=Digital%20Marketing')).body.data.length).toBeGreaterThan(0);
    expect((await admin.get('/leads?mainSource=Offline')).body.data.length).toBe(0);
  });
});

describe('email campaigns', () => {
  let campaignId: number;
  let audience: number;

  beforeAll(async () => {
    // a few more digital-marketing leads, one without an email (cannot be emailed)
    for (const [n, e] of [['Anil Kumar', 'anil.k@example.com'], ['Geeta Rao', 'geeta.rao@example.com']]) await submit({ name: n, email: e, phone: '98450' + Math.floor(10000 + Math.random() * 89999), project: 'JR QUEENSTOWN' });
    await submit({ name: 'No Email Person', phone: '9611122233', project: 'JR QUEENSTOWN' });
    await drainJobs();
  });

  it('only people with campaign permission can use campaigns', async () => {
    expect((await rep1.get('/campaigns')).status).toBe(403);
    expect((await marketing.get('/campaigns')).status).toBe(200);
    expect((await manager.get('/campaigns')).status).toBe(200);
  });

  it('previews the audience: counts people with email, skips those without', async () => {
    const tpl = (await admin.get('/email-templates')).body.data.find((t: any) => t.tplKey === 'campaign_site_visit');
    expect(tpl.category).toBe('campaign');
    const pv = await marketing.post('/campaigns/preview', { filters: { mainSource: 'Digital Marketing', service: String((await db('services').where({ name: 'JR QUEENSTOWN' }).first()).id) }, templateId: tpl.id });
    expect(pv.status).toBe(200);
    const a = pv.body.data.audience;
    expect(a.matching).toBeGreaterThanOrEqual(4);
    expect(a.noEmail).toBe(1);
    expect(a.eligible).toBe(a.matching - 1);
    audience = a.eligible;
    // template variables are filled in the preview, including the project name
    expect(pv.body.data.rendered.subject).toContain('JR QUEENSTOWN');
    expect(pv.body.data.rendered.html).toContain('unsubscribe');
  });

  it('creates a draft from a template, sends a test, then needs the exact recipient count to send', async () => {
    const tpl = (await admin.get('/email-templates')).body.data.find((t: any) => t.tplKey === 'campaign_site_visit');
    const svc = (await db('services').where({ name: 'JR QUEENSTOWN' }).first()).id;
    const c = await marketing.post('/campaigns', { name: 'Queenstown site visit', templateId: tpl.id, filters: { mainSource: 'Digital Marketing', service: String(svc) } });
    expect(c.status).toBe(201);
    campaignId = c.body.data.id;
    expect(c.body.data.status).toBe('draft');

    expect((await marketing.post(`/campaigns/${campaignId}/test`, { to: 'tester@example.com' })).status).toBe(202);
    await drainJobs();
    expect((await db('email_logs').where({ kind: 'campaign_test', to_email: 'tester@example.com' }).first()).subject).toContain('[TEST]');

    const wrong = await marketing.post(`/campaigns/${campaignId}/send`, { confirmRecipients: audience + 5 });
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.code).toBe('AUDIENCE_CHANGED');
    expect((await marketing.post(`/campaigns/${campaignId}/send`, {})).status).toBe(400);
  });

  it('sends in the background, logs every email against its lead, and records results', async () => {
    const r = await marketing.post(`/campaigns/${campaignId}/send`, { confirmRecipients: audience });
    expect(r.status).toBe(202);
    expect((await marketing.post(`/campaigns/${campaignId}/send`, { confirmRecipients: audience })).status).toBe(422); // cannot send twice
    await drainJobs(200);

    const c = (await marketing.get(`/campaigns/${campaignId}`)).body.data;
    expect(c.status).toBe('sent');
    expect(c.totalRecipients).toBe(audience);
    expect(c.sentCount).toBe(audience);
    expect(c.delivery.logged).toBe(audience); // console transport in tests: recorded, not delivered
    const mail = await db('email_logs').where({ kind: 'campaign' }).first();
    expect(mail.body_html).toContain('/api/v1/public/unsubscribe?t=');
    expect(mail.subject).toContain('JR QUEENSTOWN');
    // each recipient's lead timeline shows the campaign
    const act = await db('activities').where({ type: 'campaign_email' }).count({ n: '*' }).first();
    expect(Number((act as any).n)).toBe(audience);
    const rec = (await marketing.get(`/campaigns/${campaignId}/recipients`)).body;
    expect(rec.meta.total).toBe(audience);
  });

  it('unsubscribe link works, is signed, and the person is excluded from the next campaign', async () => {
    expect((await request(app).get('/api/v1/public/unsubscribe?t=1.forged')).status).toBe(400);
    const contactId = ids.contact;
    const ok = await request(app).get(`/api/v1/public/unsubscribe?t=${unsubscribeToken(contactId)}`);
    expect(ok.status).toBe(200);
    expect(ok.text).toContain('unsubscribed');
    expect((await db('contacts').where({ id: contactId }).first()).email_opt_out).toBe(1);
    const pv = (await marketing.post('/campaigns/preview', { filters: { mainSource: 'Digital Marketing' } })).body.data.audience;
    expect(pv.optedOut).toBe(1);
    expect(pv.sample.map((s: any) => s.contactId)).not.toContain(contactId);
  });

  it('can cancel a sending campaign and cannot edit a sent one', async () => {
    expect((await marketing.patch(`/campaigns/${campaignId}`, { name: 'x' })).status).toBe(422);
    const tpl = (await admin.get('/email-templates')).body.data.find((t: any) => t.tplKey === 'campaign_special_offer');
    const c2 = (await marketing.post('/campaigns', { name: 'Offer', templateId: tpl.id, filters: { mainSource: 'Digital Marketing' } })).body.data;
    const eligible = (await marketing.post('/campaigns/preview', { filters: { mainSource: 'Digital Marketing' } })).body.data.audience.eligible;
    await marketing.post(`/campaigns/${c2.id}/send`, { confirmRecipients: eligible });
    expect((await marketing.post(`/campaigns/${c2.id}/cancel`)).status).toBe(200); // cancelled before the worker ran
    await drainJobs(50);
    const after = (await marketing.get(`/campaigns/${c2.id}`)).body.data;
    expect(after.status).toBe('cancelled');
    expect(after.sentCount).toBe(0);
    expect((await marketing.del(`/campaigns/${c2.id}`)).status).toBe(200);
  });
});

void future;
