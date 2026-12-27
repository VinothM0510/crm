import { Router, Request, Response, NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { db } from '../../db/knex';
import { config } from '../../config';
import { asyncHandler } from '../../core/context';
import { AppError, badRequest, unauthorized, forbidden } from '../../core/errors';
import { uuid, sha256, normalizeEmail, toE164, truncateIp, deviceType, parseJson } from '../../core/util';
import { enqueue } from '../../core/jobs';
import { bus } from '../../core/events';
import { getSetting } from '../../core/settings';
import { log } from '../../core/logger';
import { verifyUnsubscribeToken } from '../campaigns/campaigns.service';

export const publicRouter = Router();

/** One-click unsubscribe from marketing emails. Opened by the recipient from the link in the email footer. */
publicRouter.get(
  '/unsubscribe',
  asyncHandler(async (req, res) => {
    const contactId = verifyUnsubscribeToken(String(req.query.t ?? ''));
    const page = (title: string, msg: string) =>
      `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>` +
      `<body style="font-family:system-ui,sans-serif;background:#f8fafc;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0">` +
      `<div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:32px;max-width:420px;text-align:center"><h2 style="margin-top:0">${title}</h2><p style="color:#475569">${msg}</p></div></body>`;
    if (!contactId) return res.status(400).type('html').send(page('Link not valid', 'This unsubscribe link is invalid or has expired.'));
    const c = await db('contacts').where({ id: contactId }).first();
    if (c && !c.email_opt_out) {
      await db('contacts').where({ id: contactId }).update({ email_opt_out: 1, email_opt_out_at: new Date() });
      await db('activities').insert({ entity_type: 'contact', entity_id: contactId, actor_id: null, type: 'unsubscribed', summary: 'Unsubscribed from marketing emails (email link)', occurred_at: new Date() });
    }
    res.type('html').send(page('You are unsubscribed', 'You will not receive marketing emails from us any more. You may still get messages about your own enquiry.'));
  }),
);

// ------------------------------------------------------------------ API key + origin check
function originAllowed(origin: string, allowed: string[]): boolean {
  if (!allowed.length) return true; // no allow-list configured (server-to-server keys)
  let host: string;
  try {
    host = new URL(origin).origin;
  } catch {
    return false;
  }
  return allowed.some((a) => {
    if (a === '*') return true;
    if (a.includes('*.')) {
      const suffix = a.replace(/^https?:\/\/\*/, '');
      return host.endsWith(suffix);
    }
    return host === a.replace(/\/$/, '');
  });
}

async function apiKeyAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const key = req.header('x-api-key');
    if (!key) throw unauthorized('Missing API key', 'API_KEY_REQUIRED');
    const row = await db('api_keys').where({ key_hash: sha256(key) }).whereNull('revoked_at').first();
    if (!row) throw unauthorized('Invalid API key', 'API_KEY_INVALID');
    const origin = req.header('origin');
    if (origin && !originAllowed(origin, parseJson<string[]>(row.allowed_origins, []) ?? [])) {
      throw forbidden('Origin not allowed for this API key');
    }
    (req as any).apiKey = row;
    // best-effort, not on the hot path
    if (!row.last_used_at || Date.now() - new Date(row.last_used_at).getTime() > 60_000) {
      db('api_keys').where({ id: row.id }).update({ last_used_at: new Date() }).catch(() => undefined);
    }
    next();
  } catch (e) {
    next(e);
  }
}

const ipLimiter = rateLimit({
  windowMs: 60_000,
  limit: config.isTest ? 10_000 : config.INTAKE_RATE_LIMIT_PER_MIN,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `${(req as any).apiKey?.id ?? 'x'}:${(req.body && req.body.clientIp) || req.ip}`,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many submissions, please try again shortly', details: null } },
});

// ------------------------------------------------------------------ payload contract
const opt = (max: number) =>
  z.preprocess((v) => (typeof v === 'string' ? (v.trim() === '' ? undefined : v.trim()) : v), z.string().max(max).optional());

const enquirySchema = z
  .object({
    formKey: z.string().min(1).max(80),
    name: opt(190),
    firstName: opt(120),
    lastName: opt(120),
    email: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.string().trim().max(190).email('Enter a valid email address').optional()),
    phone: opt(40),
    alternatePhone: opt(40),
    location: opt(255),
    project: opt(120),
    countryCode: opt(2),
    company: opt(190),
    jobTitle: opt(120),
    city: opt(120),
    country: opt(80),
    message: opt(5000),
    productId: opt(30), // the Product ID set on the Products screen, e.g. "JRQ01"
    serviceId: z.coerce.number().int().positive().optional(),
    service: opt(120),
    budgetRange: opt(80),
    timeline: opt(80),
    heardFrom: opt(190),
    sourceType: opt(80),
    pageUrl: opt(500),
    landingPage: opt(500),
    referrer: opt(500),
    utm_source: opt(120), utm_medium: opt(120), utm_campaign: opt(190), utm_term: opt(190), utm_content: opt(190),
    utm: z.object({ source: opt(120), medium: opt(120), campaign: opt(190), term: opt(190), content: opt(190) }).partial().optional(),
    gclid: opt(255),
    fbclid: opt(255),
    consent: z.object({ given: z.boolean().optional(), policyVersion: opt(32), at: opt(40) }).optional(),
    clientIp: opt(64),
    clientUserAgent: opt(500),
    captchaToken: opt(4000),
    _hp: z.any().optional(), // honeypot - must stay empty
    idempotencyKey: opt(100),
  })
  .refine((d) => d.name || d.firstName, { message: 'Name is required', path: ['name'] })
  .refine((d) => d.email || d.phone, { message: 'Email or phone is required', path: ['email'] });

async function verifyCaptcha(token: string | undefined, ip: string | undefined) {
  if (!config.TURNSTILE_SECRET) return; // not configured (development)
  if (!token) throw badRequest('Captcha verification failed', null, 'CAPTCHA_FAILED');
  try {
    const body = new URLSearchParams({ secret: config.TURNSTILE_SECRET, response: token });
    if (ip) body.set('remoteip', ip);
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body });
    const j: any = await r.json();
    if (!j.success) throw badRequest('Captcha verification failed', null, 'CAPTCHA_FAILED');
  } catch (e) {
    if (e instanceof AppError) throw e;
    log.warn('captcha provider unreachable', { error: (e as Error).message });
    throw new AppError(503, 'CAPTCHA_UNAVAILABLE', 'Verification is temporarily unavailable, please retry');
  }
}

async function resolveSource(d: z.infer<typeof enquirySchema>, form: any): Promise<number | null> {
  const byName = async (name: string) =>
    (await db('lead_sources').whereRaw('LOWER(name) = ?', [name.toLowerCase()]).where({ is_active: 1 }).whereNull('deleted_at').first())?.id ?? null;
  let id: number | null = null;
  if (d.gclid) id = await byName('Google Ads');
  else if (d.fbclid) id = await byName('Meta Ads');
  if (!id && d.sourceType) id = await byName(d.sourceType);
  if (!id) id = form.default_source_id ?? null;
  if (!id) id = await byName('Website');
  return id;
}

async function resolveService(d: z.infer<typeof enquirySchema>, form: any): Promise<number | null> {
  // An unknown Product ID never rejects the enquiry: it is stored (the raw payload keeps what was sent).
  if (d.productId) {
    const s = await db('services').where({ product_code: d.productId, is_active: 1 }).whereNull('deleted_at').first();
    if (s) return s.id;
  }
  if (d.serviceId) {
    const s = await db('services').where({ id: d.serviceId, is_active: 1 }).whereNull('deleted_at').first();
    if (s) return s.id;
  }
  const projectName = d.project ?? d.service; // the website may send either name for the same thing
  if (projectName) {
    const s = await db('services').whereRaw('LOWER(name) = ?', [projectName.toLowerCase()]).where({ is_active: 1 }).whereNull('deleted_at').first();
    if (s) return s.id;
  }
  return form.default_service_id ?? null;
}

/** The active products (Product ID + name), so a website can fill its own dropdown. Needs the site's API key. */
publicRouter.get(
  '/products',
  apiKeyAuth,
  asyncHandler(async (_req, res) => {
    const rows = await db('services').where({ is_active: 1 }).whereNull('deleted_at').whereNotNull('product_code').orderBy('name').select('product_code', 'name');
    res.json({ data: rows.map((r: any) => ({ productId: r.product_code, name: r.name })) });
  }),
);

/**
 * POST /public/enquiries -the single intake endpoint for every website form.
 * Validate -> store the raw enquiry -> queue background processing -> return in well under a second.
 */
publicRouter.post(
  '/enquiries',
  apiKeyAuth,
  ipLimiter,
  asyncHandler(async (req, res) => {
    const d = enquirySchema.parse(req.body);
    const headerIdem = req.header('idempotency-key');
    const idempotencyKey = (headerIdem ?? d.idempotencyKey)?.slice(0, 100) ?? null;

    if (idempotencyKey) {
      const prior = await db('enquiries').where({ idempotency_key: idempotencyKey }).first();
      if (prior) return res.status(200).json({ data: { id: prior.uuid, status: prior.status === 'spam' ? 'received' : prior.status, duplicate: true } });
    }

    const form = await db('forms').where({ form_key: d.formKey, is_active: 1 }).whereNull('deleted_at').first();
    if (!form) throw badRequest('Unknown or inactive form', { field: 'formKey' }, 'FORM_NOT_FOUND');

    const clientIp = d.clientIp ?? req.ip;
    await verifyCaptcha(d.captchaToken, clientIp);

    const email = normalizeEmail(d.email);
    const settings = await getSetting<{ defaultCountry: string; privacyPolicyVersion: string }>('leads');

    // Per-email rate limit
    if (email) {
      const recent = await db('enquiries').where({ email }).where('created_at', '>', new Date(Date.now() - 3600_000)).count({ c: '*' }).first();
      if (Number((recent as any).c) >= config.INTAKE_RATE_LIMIT_PER_EMAIL_HOUR && !config.isTest) {
        throw new AppError(429, 'RATE_LIMITED', 'Too many submissions from this email, please try again later');
      }
    }

    // Spam checks: the visitor always gets the same success response so bots learn nothing.
    let spamScore = 0;
    const reasons: string[] = [];
    if (d._hp) { spamScore += 10; reasons.push('honeypot'); }
    if (email && (await db('blocked_senders').where({ email }).first())) { spamScore += 10; reasons.push('blocked sender'); }
    if ((d.message?.match(/https?:\/\//gi) ?? []).length >= 3) { spamScore += 5; reasons.push('many links'); }
    const isSpam = spamScore >= 5;

    const name = d.name ?? [d.firstName, d.lastName].filter(Boolean).join(' ');
    const country = d.countryCode ?? undefined;
    const phoneE164 = toE164(d.phone, country ?? settings.defaultCountry);
    const utm = d.utm ?? {};
    const consentGiven = d.consent?.given === true;
    const ua = d.clientUserAgent ?? req.header('user-agent') ?? null;
    const { captchaToken: _c, _hp: _h, ...rawSafe } = req.body ?? {};
    void _c; void _h;

    let id: number;
    const pubId = uuid();
    try {
      [id] = await db('enquiries').insert({
        uuid: pubId,
        form_id: form.id,
        raw_payload: JSON.stringify(rawSafe),
        name: name || null,
        email,
        phone_raw: d.phone ?? null,
        phone_e164: phoneE164,
        alternate_phone: d.alternatePhone ?? null,
        location: d.location ?? null,
        company: d.company ?? null,
        job_title: d.jobTitle ?? null,
        city: d.city ?? null,
        country: d.country ?? null,
        message: d.message ?? null,
        service_id: await resolveService(d, form),
        budget_range: d.budgetRange ?? null,
        timeline: d.timeline ?? null,
        heard_from: d.heardFrom ?? null,
        source_id: await resolveSource(d, form),
        page_url: d.pageUrl ?? null,
        landing_page: d.landingPage ?? null,
        referrer: d.referrer ?? null,
        utm_source: d.utm_source ?? utm.source ?? null,
        utm_medium: d.utm_medium ?? utm.medium ?? null,
        utm_campaign: d.utm_campaign ?? utm.campaign ?? null,
        utm_term: d.utm_term ?? utm.term ?? null,
        utm_content: d.utm_content ?? utm.content ?? null,
        gclid: d.gclid ?? null,
        fbclid: d.fbclid ?? null,
        ip: truncateIp(clientIp),
        user_agent: ua?.slice(0, 500) ?? null,
        device_type: deviceType(ua),
        consent_given: consentGiven ? 1 : 0,
        consent_at: consentGiven ? (d.consent?.at ? new Date(d.consent.at) : new Date()) : null,
        consent_policy_version: d.consent?.policyVersion ?? (consentGiven ? settings.privacyPolicyVersion : null),
        idempotency_key: idempotencyKey,
        spam_score: spamScore,
        spam_reason: reasons.join(', ') || null,
        status: isSpam ? 'spam' : 'received',
      });
    } catch (err: any) {
      if (err?.code === 'ER_DUP_ENTRY' && idempotencyKey) {
        const prior = await db('enquiries').where({ idempotency_key: idempotencyKey }).first();
        return res.status(200).json({ data: { id: prior?.uuid, status: 'received', duplicate: true } });
      }
      throw err;
    }

    if (!isSpam) {
      await enqueue('enquiry.process', { enquiryId: id }, { maxAttempts: 8 });
      bus.emit('enquiry.received', { enquiryId: id });
    }
    res.status(202).json({ data: { id: pubId, status: 'received' } });
  }),
);
