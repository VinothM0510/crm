import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import Anthropic from '@anthropic-ai/sdk';
import { asyncHandler, getAuth, parse } from '../../core/context';
import { AppError } from '../../core/errors';
import { log } from '../../core/logger';
import { agentEnabled, agentModel, agentProvider, chat, clear, decide, listRoutes, realDeps, type AgentDeps } from './agent.service';
import { GeminiError } from './agent.gemini';
import { config } from '../../config';

export const agentRouter = Router();

let deps: AgentDeps | null = null;
let routesOf: () => any = () => null;
/** app.ts tells the agent where the route list comes from (the main API router). */
export const setAgentRouterSource = (fn: () => any) => { routesOf = fn; };
/** Tests give a fake Claude and a fake request runner. */
export const setAgentDeps = (d: AgentDeps | null) => { deps = d; };

let cached: string[] | null = null;
const catalogue = () => (cached ??= listRoutes(routesOf()));
const getDeps = () => (deps ??= realDeps(catalogue));

const limiter = rateLimit({ windowMs: 10 * 60_000, limit: config.isTest ? 10_000 : 60, standardHeaders: true, legacyHeaders: false, message: { error: { code: 'RATE_LIMIT', message: 'Too many AI requests. Please wait a few minutes.' } } });

const bearer = (req: any) => String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');

/** Turns Anthropic errors into short, safe messages (never shows the key or raw details). */
function friendly(err: unknown): never {
  if (err instanceof AppError) throw err;
  const e = err as { status?: number; message?: string };
  if (err instanceof GeminiError) {
    if (err.status === 401 || err.status === 403 || /API_KEY|PERMISSION_DENIED|UNAUTHENTICATED/.test(err.reason + err.message)) throw new AppError(503, 'AI_KEY', 'The AI key is not accepted. Please check the key in the server settings.');
    if (err.status === 429) throw new AppError(429, 'AI_BUSY', 'The AI limit was reached for now (the free plan allows only a few requests a minute). Please wait a minute and try again.');
    if (err.status === 503) throw new AppError(503, 'AI_BUSY', 'The AI service is very busy right now. Please try again in a minute.');
    if (err.status === 404) { log.error('agent gemini model not found', { model: config.GEMINI_MODEL, message: err.message }); throw new AppError(502, 'AI_MODEL', 'The AI model set on the server is not available. Please change GEMINI_MODEL in api/.env.'); }
    log.error('agent gemini error', { status: err.status, reason: err.reason, message: err.message });
    throw new AppError(502, 'AI_ERROR', 'The AI service had a problem. Please try again.');
  }
  if ((err as Error)?.name === 'TimeoutError') throw new AppError(504, 'AI_SLOW', 'The AI took too long to answer. Please try again.');
  if (err instanceof Anthropic.AuthenticationError) throw new AppError(503, 'AI_KEY', 'The AI key is not accepted. Please check the key in the server settings.');
  if (err instanceof Anthropic.RateLimitError) throw new AppError(429, 'AI_BUSY', 'The AI service is busy. Please try again in a minute.');
  if (err instanceof Anthropic.APIError) { log.error('agent api error', { status: err.status, message: err.message }); throw new AppError(502, 'AI_ERROR', 'The AI service had a problem. Please try again.'); }
  if (e?.status && e.status < 500) throw new AppError(e.status, 'AGENT', e.message ?? 'Request failed');
  log.error('agent error', { message: e?.message });
  throw new AppError(500, 'AGENT', 'The AI agent had a problem. Please try again.');
}

agentRouter.get('/agent/status', (_req, res) => { res.json({ data: { enabled: agentEnabled(), provider: agentProvider(), model: agentModel() } }); });

agentRouter.post(
  '/agent/chat',
  limiter,
  asyncHandler(async (req, res) => {
    if (!agentEnabled()) throw new AppError(503, 'AI_OFF', 'The AI agent is not set up yet. Add ANTHROPIC_API_KEY or GEMINI_API_KEY in api/.env and restart.');
    const b = parse(z.object({ sessionId: z.string().max(64).optional(), message: z.string().trim().min(1).max(4000), tzOffset: z.number().int().min(-840).max(840).optional() }), req.body);
    try {
      res.json({ data: await chat(getDeps(), { sessionId: b.sessionId, message: b.message, token: bearer(req), auth: getAuth(req), tzOffset: b.tzOffset }) });
    } catch (e) { friendly(e); }
  }),
);

agentRouter.post(
  '/agent/decision',
  limiter,
  asyncHandler(async (req, res) => {
    if (!agentEnabled()) throw new AppError(503, 'AI_OFF', 'The AI agent is not set up yet.');
    const b = parse(z.object({ sessionId: z.string().max(64), approvalId: z.string().max(64), approve: z.boolean() }), req.body);
    try {
      res.json({ data: await decide(getDeps(), { ...b, token: bearer(req), auth: getAuth(req) }) });
    } catch (e) { friendly(e); }
  }),
);

agentRouter.post(
  '/agent/clear',
  asyncHandler(async (req, res) => {
    const b = parse(z.object({ sessionId: z.string().max(64) }), req.body);
    clear(b.sessionId, getAuth(req).userId);
    res.json({ data: { ok: true } });
  }),
);
