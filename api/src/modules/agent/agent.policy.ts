// What the AI agent may and may not touch. The agent always acts as the signed-in person, so the normal
// role permissions apply as well; this list is an extra fence for the parts that are too sensitive for an AI.

export type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

/** Never reachable by the agent, not even for reading (sign-in, its own endpoints, keys, backups). */
const NEVER = [/^\/auth(\/|$)/, /^\/agent(\/|$)/, /^\/public(\/|$)/, /^\/api-keys(\/|$)/, /^\/backups(\/|$)/, /^\/enquiry-backups(\/|$)/];

/** Reading is fine, changing is not (permissions, company and email settings). */
const READ_ONLY = [/^\/roles(\/|$)/, /^\/permissions(\/|$)/, /^\/settings(\/|$)/];

export function checkRequest(method: Method, rawPath: string): { ok: true; path: string } | { ok: false; reason: string } {
  const path = rawPath.trim();
  if (!path.startsWith('/') || path.startsWith('//') || /[\s?#@\\]|\.\.|:\/\//.test(path)) return { ok: false, reason: 'Invalid path. Use a path like /leads, without a query string (put filters in "query").' };
  if (path.length > 200) return { ok: false, reason: 'Path is too long.' };
  if (NEVER.some((r) => r.test(path))) return { ok: false, reason: 'The AI agent is not allowed to use this part of the CRM.' };
  if (method !== 'GET' && READ_ONLY.some((r) => r.test(path))) return { ok: false, reason: 'The AI agent can read this but not change it. Ask the user to change it on the settings page.' };
  if (method === 'DELETE' && /^\/users(\/|$)/.test(path)) return { ok: false, reason: 'The AI agent cannot delete users. Deactivate them with POST /users/:id/deactivate instead.' };
  return { ok: true, path };
}

/** A page the agent may open for the user (only inside the CRM). */
export const isPagePath = (p: string) => /^\/[A-Za-z0-9/_\-?=&%.:]*$/.test(p) && !p.startsWith('//') && !p.includes('..') && p.length < 300;
