import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app, api, resetDatabase, adminLogin, login } from './helpers';
import { db } from '../src/db/knex';
import { config } from '../src/config';
import { setAgentDeps } from '../src/modules/agent/agent.routes';
import { checkRequest } from '../src/modules/agent/agent.policy';
import type { AgentDeps } from '../src/modules/agent/agent.service';

// A scripted "Claude": each step gets the request and returns the next answer. No real AI is called.
type Step = (params: any) => { content: any[]; stop_reason: string };
let script: Step[] = [];
let seen: any[] = [];
const say = (text: string): Step => () => ({ content: [{ type: 'text', text }], stop_reason: 'end_turn' });
const tool = (name: string, input: any, id = 'tu_' + Math.random().toString(36).slice(2)): Step => () => ({ content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use' });

const fakeDeps: AgentDeps = {
  async create(params) { seen.push(JSON.parse(JSON.stringify(params))); const step = script.shift(); if (!step) throw new Error('script ended'); return step(params) as any; },
  async execute(method, path, query, body, token) {
    const r = await (request(app) as any)[method.toLowerCase()](`/api/v1${path}`).query(query ?? {}).set('Authorization', `Bearer ${token}`).send(body ?? undefined);
    return { status: r.status, contentType: String(r.headers['content-type'] ?? ''), text: r.text };
  },
  catalogue: () => [],
};

let admin: ReturnType<typeof api>;
let adminToken: string;
const post = (path: string, token: string, body: object) => request(app).post(`/api/v1${path}`).set('Authorization', `Bearer ${token}`).send(body);

// the real keys in api/.env must never be used by the tests
const saved = { ANTHROPIC_API_KEY: config.ANTHROPIC_API_KEY, GEMINI_API_KEY: config.GEMINI_API_KEY, AI_PROVIDER: config.AI_PROVIDER };
const setKeys = (k: Partial<typeof saved>) => Object.assign(config as any, { ANTHROPIC_API_KEY: '', GEMINI_API_KEY: '', AI_PROVIDER: '', ...k });

beforeAll(async () => {
  await resetDatabase();
  adminToken = await adminLogin(); admin = api(adminToken);
  setKeys({ ANTHROPIC_API_KEY: 'test-key' });
  setAgentDeps(fakeDeps);
});
afterAll(async () => { setAgentDeps(null); Object.assign(config as any, saved); await db.destroy(); });

describe('AI agent', () => {
  it('is switched off without a key and only for signed-in people', async () => {
    setKeys({});
    expect((await request(app).get('/api/v1/agent/status')).status).toBe(401);
    expect((await admin.get('/agent/status')).body.data.enabled).toBe(false);
    expect((await post('/agent/chat', adminToken, { message: 'hi' })).status).toBe(503);
    setKeys({ GEMINI_API_KEY: 'g-key' });
    expect((await admin.get('/agent/status')).body.data).toMatchObject({ enabled: true, provider: 'gemini', model: config.GEMINI_MODEL });
    setKeys({ GEMINI_API_KEY: 'g-key', ANTHROPIC_API_KEY: 'test-key' });
    expect((await admin.get('/agent/status')).body.data).toMatchObject({ enabled: true, provider: 'anthropic' });
    setKeys({ GEMINI_API_KEY: 'g-key', ANTHROPIC_API_KEY: 'test-key', AI_PROVIDER: 'gemini' });
    expect((await admin.get('/agent/status')).body.data.provider).toBe('gemini');
    setKeys({ ANTHROPIC_API_KEY: 'test-key' });
    expect((await admin.get('/agent/status')).body.data).toMatchObject({ enabled: true, provider: 'anthropic' });
  });

  it('reads data as the signed-in person and answers', async () => {
    seen = []; script = [tool('crm_get', { path: '/services', query: { active: 'true' } }, 'tu_1'), say('You have these products.')];
    const r = await post('/agent/chat', adminToken, { message: 'which products do we have?' });
    expect(r.status).toBe(200);
    expect(r.body.data.text).toEqual(['You have these products.']);
    expect(r.body.data.pending).toBeNull();
    // the real answer from the CRM was handed to Claude as a tool result
    const toolResult = JSON.stringify(seen[1].messages.at(-1));
    expect(toolResult).toContain('tu_1');
    expect(toolResult).toContain('HTTP 200');
    expect(seen[0].system).toContain('Right now it is');
    expect(seen[0].tool_choice).toMatchObject({ disable_parallel_tool_use: true });
  });

  it('proposes a change, does nothing until approved, then does it', async () => {
    const roles = (await admin.get('/roles')).body.data as any[];
    const role = roles.find((x) => x.name === 'Sales Executive');
    const body = { name: 'Agent Made', email: 'agent.made@example.com', roleId: role.id };
    script = [tool('crm_change', { method: 'POST', path: '/users', body, summary: 'Create user Agent Made as Sales Executive.' }, 'tu_c1')];
    const first = await post('/agent/chat', adminToken, { message: 'create user agent made' });
    expect(first.body.data.pending).toMatchObject({ method: 'POST', path: '/users', summary: 'Create user Agent Made as Sales Executive.' });
    expect(await db('users').where({ email: 'agent.made@example.com' }).first()).toBeUndefined(); // nothing yet
    // cannot send another message while waiting
    expect((await post('/agent/chat', adminToken, { sessionId: first.body.data.sessionId, message: 'and more' })).status).toBe(409);
    script = [say('Done, the user was created.')];
    const done = await post('/agent/decision', adminToken, { sessionId: first.body.data.sessionId, approvalId: first.body.data.pending.id, approve: true });
    expect(done.status).toBe(200);
    expect(done.body.data.text).toEqual(['Done, the user was created.']);
    expect(await db('users').where({ email: 'agent.made@example.com' }).first()).toBeTruthy();
    expect(await db('audit_logs').where({ action: 'agent.change' }).first()).toBeTruthy();
    expect(JSON.stringify(seen.at(-1).messages.at(-1))).toContain('HTTP 201');
  });

  it('does nothing when the person says no', async () => {
    script = [tool('crm_change', { method: 'POST', path: '/users', body: { name: 'Nope', email: 'nope@example.com', roleId: 1 }, summary: 'Create user Nope.' }, 'tu_n')];
    const first = await post('/agent/chat', adminToken, { message: 'make nope' });
    script = [say('Okay, I did not do it.')];
    const r = await post('/agent/decision', adminToken, { sessionId: first.body.data.sessionId, approvalId: first.body.data.pending.id, approve: false });
    expect(r.body.data.text).toEqual(['Okay, I did not do it.']);
    expect(await db('users').where({ email: 'nope@example.com' }).first()).toBeUndefined();
    expect(JSON.stringify(seen.at(-1).messages.at(-1))).toContain('did NOT approve');
  });

  it('blocks sensitive areas and shows the reason to Claude instead of running them', async () => {
    script = [tool('crm_change', { method: 'PATCH', path: '/roles/1', body: { name: 'x' }, summary: 'Rename role.' }, 'tu_r'), tool('crm_get', { path: '/backups' }, 'tu_b'), tool('crm_get', { path: '/auth/me' }, 'tu_a'), say('I am not allowed.')];
    const r = await post('/agent/chat', adminToken, { message: 'change my roles and show backups' });
    expect(r.body.data.pending).toBeNull();
    expect(r.body.data.text).toEqual(['I am not allowed.']);
    const results = seen.slice(-3).map((s) => JSON.stringify(s.messages.at(-1)));
    expect(results[0]).toContain('read this but not change');
    expect(results[1]).toContain('not allowed to use this part');
    expect(checkRequest('DELETE', '/users/3').ok).toBe(false);
    expect(checkRequest('GET', '/leads?x=1').ok).toBe(false); // filters go in "query"
    expect(checkRequest('GET', '/../auth/login').ok).toBe(false);
  });

  it('keeps people apart: another user cannot approve or clear my chat, and the server rules still apply', async () => {
    script = [tool('crm_change', { method: 'POST', path: '/users', body: { name: 'Zed', email: 'zed@example.com', roleId: 1 }, summary: 'Create Zed.' }, 'tu_z')];
    const mine = await post('/agent/chat', adminToken, { message: 'make zed' });
    const other = await login('rep1@example.com').catch(() => null);
    if (other) {
      script = [];
      const steal = await post('/agent/decision', other, { sessionId: mine.body.data.sessionId, approvalId: mine.body.data.pending.id, approve: true });
      expect(steal.status).toBe(404);
    }
    // a Sales Executive's own permissions limit the agent: creating users is refused by the normal rules
    const sales = await login('rep1@example.com');
    script = [tool('crm_change', { method: 'POST', path: '/users', body: { name: 'Zed', email: 'zed2@example.com', roleId: 1 }, summary: 'Create Zed.' }, 'tu_s')];
    const p = await post('/agent/chat', sales, { message: 'make zed' });
    script = [say('Your role cannot do that.')];
    await post('/agent/decision', sales, { sessionId: p.body.data.sessionId, approvalId: p.body.data.pending.id, approve: true });
    expect(JSON.stringify(seen.at(-1).messages.at(-1))).toContain('HTTP 403');
    expect(await db('users').where({ email: 'zed2@example.com' }).first()).toBeUndefined();
  });

  it('opens pages for the browser and clears a chat', async () => {
    script = [tool('open_page', { path: '/leads?q=ravi' }, 'tu_p'), tool('open_page', { path: 'https://evil.example' }, 'tu_q'), say('Opened.')];
    const r = await post('/agent/chat', adminToken, { message: 'show ravi' });
    expect(r.body.data.actions).toEqual([{ type: 'navigate', path: '/leads?q=ravi' }]);
    expect((await post('/agent/clear', adminToken, { sessionId: r.body.data.sessionId })).status).toBe(200);
    // a cleared chat starts again with no memory
    script = [say('Fresh start.')];
    const again = await post('/agent/chat', adminToken, { sessionId: r.body.data.sessionId, message: 'hello' });
    expect(again.body.data.sessionId).not.toBe(r.body.data.sessionId);
  });
});
