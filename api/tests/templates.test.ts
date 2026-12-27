import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app, api, resetDatabase, adminLogin } from './helpers';
import { db } from '../src/db/knex';
import { drainJobs } from '../src/core/jobs';

let demoKey: string;
let admin: ReturnType<typeof api>;

// A complete HTML design with its own <head>, CSS braces, special characters and unsubscribe link.
const DESIGN = `<!DOCTYPE html><html><head><style>@media (max-width:620px){ .wrap { width:100% !important; } }</style></head>
<body><p>Dear {{name}}, from &#8377;3.95 Cr · ✨ ಬೆಂಗಳೂರು</p><a href="{{unsubscribe_link}}">Unsubscribe</a></body></html>`;

beforeAll(async () => {
  ({ demoKey } = await resetDatabase());
  admin = api(await adminLogin());
});
afterAll(async () => { await db.destroy(); });

describe('custom HTML templates', () => {
  let templateId: number;

  it('accepts any characters in the key and keeps the design unchanged', async () => {
    for (const tplKey of ['P010', 'JR One East #1', 'ಕನ್ನಡ']) {
      const r = await admin.post('/email-templates', { tplKey, name: `T ${tplKey}`, subject: 'One East Product', bodyHtml: DESIGN });
      expect(r.status, tplKey).toBe(201);
      templateId = r.body.data.id;
    }
    expect((await db('email_templates').where({ id: templateId }).first()).body_html).toBe(DESIGN);
    expect((await admin.post('/email-templates', { tplKey: '   ', name: 'x', subject: 'x', bodyHtml: 'x' })).status).toBe(400);
  });

  it('fills {{unsubscribe_link}} when sent to a lead and in campaigns, without adding a second footer', async () => {
    await request(app).post('/api/v1/public/enquiries').set('X-API-Key', demoKey).send({ formKey: 'contact-us', name: 'Asha Rao', email: 'asha@example.com' });
    await drainJobs();
    const lead = await db('leads').first();

    const sent = await admin.post('/emails/send', { entityType: 'lead', entityId: lead.id, templateId });
    expect(sent.status).toBe(202);
    const single = (await db('email_logs').where({ id: sent.body.data.id }).first()).body_html;
    expect(single).toMatch(/href="[^"]*\/public\/unsubscribe\?t=/);
    expect(single).toContain('Dear Asha Rao');

    const pv = await admin.post('/campaigns/preview', { filters: {}, templateId });
    const html: string = pv.body.data.rendered.html;
    expect(html.match(/unsubscribe\?t=/g)).toHaveLength(1);
    expect(html.trim().endsWith('</html>')).toBe(true);
  });

  it('puts the automatic footer inside the page when the design has no unsubscribe link', async () => {
    const pv = await admin.post('/campaigns/preview', { filters: {}, subject: 'Hi', bodyHtml: '<html><body><p>Offer</p></body></html>' });
    const html: string = pv.body.data.rendered.html;
    expect(html).toContain('unsubscribe here');
    expect(html.indexOf('unsubscribe here')).toBeLessThan(html.indexOf('</body>'));
  });
});
