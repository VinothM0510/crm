import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import { config } from './config';
import { db } from './db/knex';
import { camelize } from './core/case';
import { authenticate } from './middleware/auth';
import { errorHandler, notFoundHandler } from './middleware/error';
import { forbidden } from './core/errors';
import { authRouter } from './modules/auth/auth.routes';
import { publicRouter } from './modules/intake/public.routes';
import { usersRouter } from './modules/users/users.routes';
import { lookupsRouter } from './modules/catalog/lookups.routes';
import { intakeAdminRouter } from './modules/intake/intake.admin.routes';
import { leadsRouter } from './modules/leads/leads.routes';
import { customersRouter } from './modules/customers/customers.routes';
import { dealsRouter } from './modules/deals/deals.routes';
import { workRouter } from './modules/work/work.routes';
import { emailRouter } from './modules/email/email.routes';
import { reportsRouter } from './modules/reports/reports.routes';
import { campaignsRouter } from './modules/campaigns/campaigns.routes';
import { salesRouter } from './modules/sales/sales.routes';
import { settingsRouter } from './modules/settings/settings.routes';
import { backupRouter } from './modules/settings/backup.routes';
import { agentRouter, setAgentRouterSource } from './modules/agent/agent.routes';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (config.isProd) app.set('trust proxy', 1);

  // The API only returns data, never pages: no scripts, no framing, no sniffing, HTTPS only once live.
  app.use(helmet({
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    referrerPolicy: { policy: 'no-referrer' },
    hsts: config.isProd ? { maxAge: 63072000, includeSubDomains: true, preload: true } : false,
  }));

  // The API speaks camelCase; rows come straight from the DB in snake_case. Convert centrally.
  app.use((_req, res, next) => {
    const json = res.json.bind(res);
    res.json = (body?: any) => json(camelize(body));
    next();
  });

  // ---- health (uptime checks should hit this and the public intake health)
  app.get('/health', async (_req, res) => {
    try {
      await db.raw('SELECT 1');
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  const api = express.Router();

  // Public intake: callable server-to-server from the website's backend (API key) and, if the key allows the origin, from browsers.
  api.use('/public', cors({ origin: true, methods: ['POST', 'GET', 'OPTIONS'], allowedHeaders: ['Content-Type', 'X-API-Key', 'Idempotency-Key'], maxAge: 600 }));
  api.get('/public/health', async (_req, res) => {
    try {
      await db.raw('SELECT 1');
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  // Larger body limit only where a bulk upload needs it.
  api.use('/leads/import', express.json({ limit: '15mb' }));
  api.use(express.json({ limit: '300kb' }));
  api.use(cookieParser());

  // Private data must never be kept in a browser or proxy cache.
  api.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

  // Slow down anyone hammering the API (guessing, scraping). Normal use stays far below this.
  api.use(rateLimit({ windowMs: 60_000, limit: config.isTest ? 100_000 : 600, standardHeaders: true, legacyHeaders: false, skip: (req) => req.path.startsWith('/public'),
    message: { error: { code: 'RATE_LIMITED', message: 'Too many requests, please slow down', details: null } } }));
  api.use('/auth', rateLimit({ windowMs: 60_000, limit: config.isTest ? 100_000 : 60, standardHeaders: true, legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many attempts, try again shortly', details: null } } }));

  // Sign-in, refresh and sign-out use a cookie, so refuse them when they come from some other website (cross-site request forgery).
  api.use('/auth', (req, _res, next) => {
    const origin = req.headers.origin;
    if (req.method !== 'GET' && origin && !config.corsOrigins.includes(origin)) return next(forbidden('This request is not allowed from this website'));
    next();
  });
  api.use(cors({ origin: config.corsOrigins, credentials: true }));

  api.use('/public', publicRouter);
  api.use('/auth', authRouter);

  // Everything below needs a valid access token; each route then checks its own module:action permission + data scope.
  api.use(authenticate);
  api.use(usersRouter);
  api.use(lookupsRouter);
  api.use(intakeAdminRouter);
  api.use(leadsRouter);
  api.use(customersRouter);
  api.use(dealsRouter);
  api.use(workRouter);
  api.use(emailRouter);
  api.use(campaignsRouter);
  api.use(salesRouter);
  api.use(reportsRouter);
  api.use(settingsRouter);
  api.use(backupRouter);
  api.use(agentRouter);
  setAgentRouterSource(() => api);

  app.use('/api/v1', api);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
