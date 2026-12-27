# Website CRM

> **Current scope (simplified 2026-12-13).** The admin app now has only: All Leads, Enquiries, Products (each with its own Product ID), Email campaigns / log / templates, and Settings (website forms & API keys, company & email, users). Website forms send `productId`; one lead is kept per person *per product*. Pipeline/deals, forecast and reports, companies and contacts pages, tasks, follow-up list, duplicates, import and the other settings screens were removed from the app (the API and database tables behind them are unused but still there). A full copy from before this change is in `../CRM-backup-before-simplify`. Parts of the text below describe removed screens.
>
> **Sales (added 2026-12-17).** Each lead has a Sales box (schedule a site visit, book a unit); the Sales page shows visits, bookings and results by product and person. Booking sets the lead to `Converted`; only a manager can cancel a booking. Same unit cannot be booked twice for one product.

Implementation of the *Website CRM – Architecture & Implementation Blueprint*: one Node.js REST API on MySQL, one Next.js admin app, and one public intake endpoint that every website form posts to.

```
CRM/
├─ api/   Express + TypeScript + Zod + Knex (MySQL 8 / MariaDB 10.4+) — modular monolith
└─ web/   Next.js 15 (App Router) + React 19 + Tailwind + TanStack Query + React Hook Form
```

## Quick start (Windows / macOS / Linux)

Prerequisites: Node 20+, MySQL 8 (or MariaDB 10.4+, e.g. XAMPP) running on `127.0.0.1:3306`.

```bash
# 1. API
cd api
cp .env.example .env          # set DB_* and a long JWT_ACCESS_SECRET
npm install
npm run setup                 # creates the DB if missing, runs migrations, seeds roles/lists/pipeline/templates + first Super Admin
npm run seed -- --demo        # optional: demo manager, 2 sales reps, marketing user, demo website API key (printed once)
npm run dev                   # http://localhost:4000  (background worker runs in-process)

# 2. Admin app
cd ../web
npm install
echo API_URL=http://localhost:4000 > .env.local
npm run dev                   # http://localhost:3000
```

Sign in as `admin@example.com` / `Admin@12345` (change via `SEED_ADMIN_*` in `.env` **before** the first seed; in production the seeded admin must change the password on first login). Demo users all use `Demo@12345`: `manager@`, `rep1@`, `rep2@`, `marketing@example.com`.

Tests: `cd api && npm test` (49 integration tests against a throw-away `crm_test` database — it is dropped and recreated on each run).

### See the whole flow
* **Diagram:** `docs/process-flow.html` — the 10 steps from website form to Won deal, with the database table that stores the data at each step.
* **Video (5.5 min):** `docs/process-flow-video.webm` — a visitor fills the demo website form, then the same enquiry is followed through the CRM screens and the database tables.
* **Demo website:** `demo-website/` — a tiny company site with a contact form that posts the way a real site should (browser -> its own server -> CRM with a secret API key). Run: `cd demo-website; $env:CRM_API_KEY="crm_live_..."; node server.js` then open http://localhost:5050

### Send real emails
By default `EMAIL_TRANSPORT=console`: emails are **recorded but not delivered** (shown as "Not delivered (test mode)"). For real delivery set in `api/.env`:
``
EMAIL_TRANSPORT=smtp
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=you@gmail.com
SMTP_PASS=<Google App password, 16 characters>
EMAIL_FROM="Your Company <you@gmail.com>"
``
then run `npm run email:test -- someone@example.com` to prove it works, and restart the API. Gmail needs 2-Step Verification and an *App password* (not your normal password). For volume, use SES / SendGrid / Resend SMTP credentials the same way.

### Real-estate lead fields and email campaigns
* **Lead fields** match the team's existing CRM: Project (the "service" list, relabelled), Source type, Main source (Digital Marketing / Offline / Referral), Alternate number, 2nd contact + number, Location, City, Primary requirements, Campaign name, Ad name, Times of call, Re-engagement count, Originally created by. Website forms may send `project`, `alternatePhone`, `location`, `utm_campaign` and `utm_content` (ad name).
* **Leads list** has the same columns and filters (User, Main source, Source, Status, Project, Created date), the Overall / Today / Tomorrow / Overdue / Upcoming tabs and the All / Fresh Leads / Not Interested tabs with counts.
* **Email campaigns** (Communication > Email campaigns): choose the audience with the same filters as Leads (for example Main source = Digital Marketing + Project = Project 1), pick a `campaign` template or write your own, preview it, send a test, then send. People without an email or who unsubscribed are skipped automatically; every email carries a signed unsubscribe link (`PUBLIC_API_URL` must be reachable by recipients in production). Sending is in batches of 40 every 20 seconds, each email is logged on the lead's timeline, and results (queued / delivered / failed) are on the campaign page. A mass send needs an explicit confirmation of the exact recipient count. Real delivery needs SMTP (see "Send real emails"); Gmail allows roughly 500 emails a day, so use SES / SendGrid / Resend for larger lists.

### Connect a website form
Settings → *Website forms & API keys* → create a key, then post **from your website's server** (never from the browser with the secret):

```ts
await fetch(`${CRM_URL}/api/v1/public/enquiries`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-API-Key': process.env.CRM_API_KEY!, 'Idempotency-Key': submissionId },
  body: JSON.stringify({
    formKey: 'contact-us', name, email, phone, countryCode: 'IN', company, message, service: 'Web Development',
    consent: { given: true, policyVersion: 'v1' }, pageUrl, landingPage, referrer,
    utm_source, utm_medium, utm_campaign, utm_term, utm_content, gclid, fbclid,
    clientIp, clientUserAgent, captchaToken, _hp: '',     // _hp is the honeypot: leave empty
  }),
});
```
The response (`202`) returns immediately; dedupe, assignment, acknowledgement email and notifications run as background jobs. The Settings page shows a ready-made Next.js route handler.

## How it maps to the blueprint

| Blueprint | Where |
|---|---|
| §1 Principles: Lead ≠ Contact/Company ≠ Deal; everything is an activity; decoupled intake; modular monolith; permissions in the API; soft delete + audit | `api/src/modules/*`, `activities` + `audit_logs` tables, `core/events.ts` (domain events), `core/jobs.ts` (queue) |
| §2 Modules 1–14 | one folder each under `api/src/modules` (intake, leads, customers, deals, work, email, reports, users, automation, settings, catalog) |
| §3 Lead workflow & rules | `modules/leads/leads.service.ts` — transition table, mandatory next follow-up for Contacted/Qualifying/Nurturing, reasons from managed lists, reopen by manager only, one-action conversion, merge |
| §4 Intake workflow (submit → protect → validate → store → dedupe → assign → acknowledge → notify → log) | `modules/intake/public.routes.ts` (API key, origin allow-list, honeypot, Turnstile, rate limits, E.164, idempotency, raw payload kept) and `modules/intake/process.ts` (dedupe, assign, ack, notify) |
| §5 Admin panel & navigation | `web/components/AppShell.tsx`, pages under `web/app/(app)` |
| §6 Database | `api/migrations/001_core_schema.sql` — all tables in the blueprint, utf8mb4, FK `RESTRICT`, soft delete, the listed indexes |
| §7 REST API | every route group in the blueprint under `/api/v1`; list endpoints return `{ data, meta }`, errors `{ error: { code, message, details } }` |
| §8 Roles & permissions | `core/permissions.ts` (the matrix as seed data), enforced by `requirePerm` + data scope (`own`/`team`/`all`) in every query; out-of-scope records return **404**; Marketing cannot see deal values |
| §9 UI/UX | sidebar groups, `/` search, quick-add, table + Kanban for leads and deals, saved views, bulk actions, filter chips, keyboard shortcuts, relative time with exact tooltip, skeletons, empty states, dark mode, colour **plus text** badges, responsive down to phone |
| §10 Phases 0–3 | all built (see below) |

### Beyond the literal blueprint (decisions I made)
* **Soft duplicates**: an enquiry with the same phone but a different email, or the same name at the same company domain, is *not* auto-merged — it becomes a new lead flagged "possible duplicate" for the review screen (`/leads/duplicates`). Same email ⇒ always the same person.
* **First-response SLA** counts only business hours (company time zone + hours in Settings) and restarts from the latest assignment; breaches alert managers, optionally auto-reassign.
* **Privacy**: IP is stored truncated; consent text version + time stored per enquiry; contact **export** and **erase** actions (DPDP/GDPR requests).
* **Reliability**: jobs retry with exponential backoff, dead jobs are listed in Settings → Background jobs with a Retry button, and a sweeper re-queues enquiries whose job was never created.

## Not built (blueprint Phase 4 / explicitly later) and honest gaps
* Google Ads / Meta Lead Ads webhooks, WhatsApp API, calendar sync, quotations/proposals, lead *scoring* (column exists, nothing computes it), 2FA, PWA, customer-onboarding handoff (the `deal.won` event is the hook), recurring revenue/renewals, outbound webhooks, email open/click tracking.
* Multi-tenancy: **single company assumed** (blueprint question 1). Adding `organization_id` later is a migration + a scope filter.
* Deviations from the suggested stack, all behind small seams so they can be swapped: **Knex + plain SQL migrations** instead of Prisma; **MySQL `jobs` table** instead of BullMQ/Redis (the blueprint's stated fallback); **bcryptjs** instead of argon2 (no native build on Windows); **local disk** for attachments instead of S3 (`modules/work/work.routes.ts`); hand-built UI components instead of shadcn/ui and a hand-rolled server-driven table instead of TanStack Table; global search uses `LIKE` (FULLTEXT indexes are in place for when it is needed).
* Exports: leads → xlsx/csv and reports → xlsx are generated inline (no PDF, no async export job). Import in the UI accepts CSV (the API takes mapped rows, so an XLSX parser can be added client-side).
* No generated OpenAPI document yet.
* **Not verified here**: real SMTP/SES delivery (default `EMAIL_TRANSPORT=console` logs instead), live Cloudflare Turnstile, deployment to Render/Vercel, S3. Everything else was exercised: 49 API integration tests plus a headless-browser pass over all 36 pages.

## Configuration (api/.env)
`DB_*`, `JWT_ACCESS_SECRET` (≥16 chars), `CORS_ORIGINS`, `APP_URL` (links in emails), `EMAIL_TRANSPORT=console|smtp` + `SMTP_*` + `EMAIL_FROM`, `TURNSTILE_SECRET` (empty = captcha skipped), `INTAKE_RATE_LIMIT_PER_MIN`, `INTAKE_RATE_LIMIT_PER_EMAIL_HOUR`, `WORKER_IN_PROCESS` (set `false` and run `npm run worker` as a separate process to scale it independently), `UPLOAD_DIR`, `COOKIE_SECURE=true` in production.

## Deploying (Render + Vercel)
* **API (Render web service)**: build `npm ci && npm run build`, start `npm run migrate && node dist/server.js`, set `NODE_ENV=production`, `COOKIE_SECURE=true`, a managed MySQL 8, and a strong `JWT_ACCESS_SECRET`. Add an uptime check on `GET /api/v1/public/health`. Run `npm run seed` once. Use object storage or a persistent disk for `UPLOAD_DIR`.
* **Admin (Vercel)**: set `API_URL` to the API's public URL. The app calls `/api/v1/*` on its own origin and Next proxies to the API, so the httpOnly refresh cookie stays first-party and no CORS is needed.
* Take daily database backups and test a restore (blueprint §10).

## Project conventions
* API speaks **camelCase**, the database **snake_case**; responses are converted centrally (`core/case.ts`). JSON columns (e.g. `rawPayload`, `conditions`) are passed through verbatim.
* Nothing important is hard-deleted; sensitive actions (role changes, exports, deletes, API keys, anonymisation) write to `audit_logs`.
* Only the Lead service changes `leads.status`; only the Email module sends mail; Reports never write.


## Security (what is protected)

- Database listens on this computer only (MariaDB ind-address=127.0.0.1); the CRM uses its own limited user `crm_app` with a random password (in `api/.env`), not `root`. API, web and demo website also listen on 127.0.0.1 unless `HOST` is set.
- Passwords: 10+ characters with capital, small letter and number, stored with bcrypt (cost 12). 5 wrong tries lock the account for 15 minutes; sign-in, refresh and API calls are rate limited; sessions end after 30 minutes without activity.
- Cookies are httpOnly + SameSite=strict; sign-in/refresh/sign-out are refused when they come from another website. Tokens are HS256 only.
- Security headers (CSP, no framing, no sniffing, HSTS when live) on the CRM, the API and the demo website; API answers are never cached.
- Live (production) start-up refuses weak secrets, a default admin password, an empty DB password or HTTP-only cookies.
- The default seed account `admin@example.com` is disabled in this installation; use your own Super Admin accounts.
