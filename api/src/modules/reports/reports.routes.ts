import { Router, Request } from 'express';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { db } from '../../db/knex';
import { asyncHandler, getAuth, requirePerm, scopeUserIds, applyScope, has, parse, AuthCtx } from '../../core/context';
import { forbidden } from '../../core/errors';
import { likeEscape } from '../../core/util';
import { audit } from '../../core/audit';
import { scopeContacts, scopeCompanies, maskValues } from '../../core/access';
import {
  parseRange, previousRange, leadSources, funnel, salesPerformance, lostReasons, responseTime, forecast, currentSlaMinutes, num, leadsInRange, Filters,
} from './reports.service';

export const reportsRouter = Router();

function serviceFilter(req: Request): number | null {
  const s = Number(req.query.service ?? req.query.serviceId);
  return Number.isFinite(s) && s > 0 ? s : null;
}

async function filters(req: Request, auth: AuthCtx, perm: string): Promise<Filters> {
  return { ids: await scopeUserIds(auth, perm), range: parseRange(req.query), serviceId: serviceFilter(req), includeUnassigned: false };
}

function dayRange(tzOffsetMinutes: number): [Date, Date] {
  const nowLocal = new Date(Date.now() - tzOffsetMinutes * 60_000);
  const startLocal = Date.UTC(nowLocal.getUTCFullYear(), nowLocal.getUTCMonth(), nowLocal.getUTCDate());
  const start = new Date(startLocal + tzOffsetMinutes * 60_000);
  return [start, new Date(start.getTime() + 86_400_000)];
}

// ====================================================================== dashboard
reportsRouter.get(
  '/dashboard/summary',
  requirePerm('dashboard:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const ids = await scopeUserIds(auth, 'dashboard:view');
    const range = parseRange(req.query);
    const prev = previousRange(range);
    const service = serviceFilter(req);
    const f: Filters = { ids, range, serviceId: service, includeUnassigned: has(auth, 'leads:queue') };
    const fPrev: Filters = { ...f, range: prev };
    const showValue = has(auth, 'deals:value');
    const [start, end] = dayRange(Number(req.query.tzOffset ?? 0) || 0);

    const scopedLeads = (alias = 'l') => {
      const qb = db(`leads as ${alias}`).whereNull(`${alias}.deleted_at`);
      applyScope(qb, ids, `${alias}.owner_id`, has(auth, 'leads:queue'));
      if (service) qb.where(`${alias}.service_id`, service);
      return qb;
    };
    const scopedFollowUps = () => {
      const qb = db('follow_ups as f').whereNull('f.deleted_at').where('f.status', 'pending');
      applyScope(qb, ids, 'f.assigned_to');
      return qb;
    };

    const [totalNow, totalPrev, newEnq, pending, overdue, today, converted, lost, deals, resp, unassigned, breached] = await Promise.all([
      leadsInRange(f).count({ c: '*' }).first(),
      leadsInRange(fPrev).count({ c: '*' }).first(),
      scopedLeads().where('l.created_at', '>=', new Date(Date.now() - 86_400_000)).count({ c: '*' }).first(),
      scopedFollowUps().count({ c: '*' }).first(),
      scopedFollowUps().where('f.due_at', '<', new Date()).count({ c: '*' }).first(),
      scopedFollowUps().where('f.due_at', '>=', start).where('f.due_at', '<', end).count({ c: '*' }).first(),
      scopedLeads().whereBetween('l.converted_at', [range.from, range.to]).count({ c: '*' }).first(),
      scopedLeads().where('l.status', 'Lost').whereExists(db('lead_status_history as h').whereRaw('h.lead_id = l.id').where('h.to_status', 'Lost').whereBetween('h.changed_at', [range.from, range.to])).count({ c: '*' }).first(),
      (() => {
        const qb = db('deals as d').join('pipeline_stages as s', 's.id', 'd.stage_id').whereNull('d.deleted_at').where('s.is_won', 0).where('s.is_lost', 0)
          .count({ c: '*' }).sum({ v: 'd.value' }).select(db.raw('COALESCE(SUM(d.value * s.probability / 100), 0) as w'));
        applyScope(qb, ids, 'd.owner_id');
        if (service) qb.where('d.service_id', service);
        return qb.first();
      })(),
      leadsInRange(f).whereNotNull('l.first_response_at').avg({ m: db.raw('TIMESTAMPDIFF(MINUTE, l.created_at, l.first_response_at)') }).first(),
      has(auth, 'leads:assign') ? scopedLeads().whereNull('l.owner_id').whereNotIn('l.status', ['Lost', 'Converted', 'Unqualified', 'Duplicate']).count({ c: '*' }).first() : Promise.resolve({ c: 0 }),
      has(auth, 'leads:assign') ? scopedLeads().whereNotNull('l.sla_breached_at').whereNotIn('l.status', ['Lost', 'Converted', 'Unqualified', 'Duplicate', 'Contacted', 'Qualifying', 'Qualified', 'Nurturing']).whereNull('l.first_response_at').count({ c: '*' }).first() : Promise.resolve({ c: 0 }),
    ]);

    const current = num((totalNow as any)?.c);
    const previous = num((totalPrev as any)?.c);
    res.json({
      data: {
        range: { from: range.from, to: range.to },
        scope: auth.perms['dashboard:view'],
        totalLeads: { value: current, previous, changePct: previous ? Math.round(((current - previous) / previous) * 1000) / 10 : null },
        newEnquiries24h: num((newEnq as any)?.c),
        pendingFollowUps: num((pending as any)?.c),
        overdueFollowUps: num((overdue as any)?.c),
        todaysFollowUps: num((today as any)?.c),
        convertedCustomers: num((converted as any)?.c),
        lostLeads: num((lost as any)?.c),
        openDeals: num((deals as any)?.c),
        openDealValue: showValue ? num((deals as any)?.v) : null,
        weightedForecast: showValue ? Math.round(num((deals as any)?.w) * 100) / 100 : null,
        avgFirstResponseMinutes: (resp as any)?.m === null || (resp as any)?.m === undefined ? null : Math.round(num((resp as any).m)),
        unassignedLeads: num((unassigned as any)?.c),
        slaBreachedLeads: num((breached as any)?.c),
      },
    });
  }),
);

reportsRouter.get(
  '/dashboard/charts',
  requirePerm('dashboard:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const ids = await scopeUserIds(auth, 'dashboard:view');
    const f: Filters = { ids, range: parseRange(req.query), serviceId: serviceFilter(req), includeUnassigned: has(auth, 'leads:queue') };
    const showRevenue = has(auth, 'deals:value');
    const weekly = req.query.interval === 'week';
    const bucket = weekly ? "DATE_FORMAT(DATE_SUB(DATE(l.created_at), INTERVAL WEEKDAY(l.created_at) DAY), '%Y-%m-%d')" : "DATE_FORMAT(l.created_at, '%Y-%m-%d')";
    const [sources, status, over, fun] = await Promise.all([
      leadSources(f, req.query.groupBy === 'campaign' ? 'campaign' : 'source', false),
      leadsInRange(f).groupBy('l.status').select('l.status').count({ c: '*' }),
      leadsInRange(f).select(db.raw(`${bucket} as bucket`)).count({ c: '*' }).groupBy(db.raw(bucket)).orderBy('bucket'),
      funnel(f),
    ]);
    const perf = has(auth, 'leads:assign') || auth.perms['dashboard:view'] === 'all' ? await salesPerformance(f, showRevenue) : [];
    res.json({
      data: {
        sources,
        status: status.map((s: any) => ({ status: s.status, count: num(s.c) })),
        overTime: over.map((o: any) => ({ date: o.bucket, count: num(o.c) })),
        funnel: fun,
        leaderboard: perf,
      },
    });
  }),
);

reportsRouter.get(
  '/dashboard/today',
  requirePerm('dashboard:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const [start, end] = dayRange(Number(req.query.tzOffset ?? 0) || 0);
    const me = String(req.query.scope ?? 'mine') === 'mine';
    const ids = me ? [auth.userId] : await scopeUserIds(auth, 'dashboard:view');

    const fuQb = db('follow_ups as f').join('users as u', 'u.id', 'f.assigned_to')
      .leftJoin('leads as l', function () { this.on('l.id', 'f.entity_id').andOn('f.entity_type', db.raw('?', ['lead'])); })
      .leftJoin('deals as d', function () { this.on('d.id', 'f.entity_id').andOn('f.entity_type', db.raw('?', ['deal'])); })
      .whereNull('f.deleted_at').where('f.status', 'pending').where('f.due_at', '<', new Date(end.getTime() + 7 * 86_400_000))
      .select('f.id', 'f.entity_type', 'f.entity_id', 'f.type', 'f.due_at', 'f.notes', 'u.name as assigned_to_name', db.raw("CASE f.entity_type WHEN 'lead' THEN l.title ELSE d.title END as entity_title"))
      .orderBy('f.due_at').limit(100);
    applyScope(fuQb, ids, 'f.assigned_to');
    const taskQb = db('tasks as t').join('users as u', 'u.id', 't.assigned_to').whereNull('t.deleted_at').whereIn('t.status', ['open', 'in_progress']).whereNotNull('t.due_at')
      .where('t.due_at', '<', new Date(end.getTime() + 7 * 86_400_000)).select('t.id', 't.title', 't.priority', 't.due_at', 't.entity_type', 't.entity_id', 'u.name as assigned_to_name').orderBy('t.due_at').limit(100);
    applyScope(taskQb, ids, 't.assigned_to');
    const [fus, tasks] = await Promise.all([fuQb, taskQb]);
    const group = (d: Date) => (d < start ? 'overdue' : d < end ? 'today' : 'later');
    const bucketed = (rows: any[]) => ({
      overdue: rows.filter((r) => group(new Date(r.due_at)) === 'overdue'),
      today: rows.filter((r) => group(new Date(r.due_at)) === 'today'),
      later: rows.filter((r) => group(new Date(r.due_at)) === 'later'),
    });
    // "overdue" means due earlier than now (a follow-up due at 9am today but now 3pm is overdue)
    res.json({ data: { followUps: bucketed(fus), tasks: bucketed(tasks), nowOverdue: fus.filter((r: any) => new Date(r.due_at) < new Date()).length } });
  }),
);

reportsRouter.get(
  '/dashboard/activity',
  requirePerm('dashboard:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const ids = await scopeUserIds(auth, 'dashboard:view');
    const qb = db('activities as a').leftJoin('users as u', 'u.id', 'a.actor_id')
      .leftJoin('leads as l', function () { this.on('l.id', 'a.entity_id').andOn('a.entity_type', db.raw('?', ['lead'])); })
      .whereIn('a.entity_type', ['lead', 'deal'])
      .whereNotIn('a.type', ['followup_scheduled'])
      .select('a.id', 'a.entity_type', 'a.entity_id', 'a.type', 'a.summary', 'a.occurred_at', 'u.name as actor_name', 'l.title as lead_title')
      .orderBy('a.id', 'desc').limit(25);
    if (ids !== null) {
      qb.where(function () {
        this.where(function () { this.where('a.entity_type', 'lead').whereIn('a.entity_id', db('leads').select('id').whereIn('owner_id', ids.length ? ids : [0])); })
          .orWhere(function () { this.where('a.entity_type', 'deal').whereIn('a.entity_id', db('deals').select('id').whereIn('owner_id', ids.length ? ids : [0])); });
      });
    }
    res.json({ data: await qb });
  }),
);

// ====================================================================== reports
reportsRouter.get(
  '/reports/lead-sources',
  requirePerm('reports:sources', 'reports:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const perm = has(auth, 'reports:sources') ? 'reports:sources' : 'reports:view';
    const f = await filters(req, auth, perm);
    res.json({ data: await leadSources(f, req.query.groupBy === 'campaign' ? 'campaign' : 'source', has(auth, 'deals:value')) });
  }),
);

reportsRouter.get(
  '/reports/funnel',
  requirePerm('reports:view', 'reports:sources'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    res.json({ data: await funnel(await filters(req, auth, has(auth, 'reports:view') ? 'reports:view' : 'reports:sources')) });
  }),
);

reportsRouter.get(
  '/reports/sales-performance',
  requirePerm('reports:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    res.json({ data: await salesPerformance(await filters(req, auth, 'reports:view'), has(auth, 'deals:value')) });
  }),
);

reportsRouter.get(
  '/reports/lost-reasons',
  requirePerm('reports:view', 'reports:sources'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    res.json({ data: await lostReasons(await filters(req, auth, has(auth, 'reports:view') ? 'reports:view' : 'reports:sources')) });
  }),
);

reportsRouter.get(
  '/reports/response-time',
  requirePerm('reports:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    res.json({ data: await responseTime(await filters(req, auth, 'reports:view'), await currentSlaMinutes()) });
  }),
);

reportsRouter.get(
  '/reports/forecast',
  requirePerm('reports:view'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    if (!has(auth, 'deals:value')) throw forbidden('You cannot see deal values');
    res.json({ data: await forecast(await scopeUserIds(auth, 'reports:view'), serviceFilter(req)) });
  }),
);

/** Export a report as .xlsx. (Generated inline: report data is already aggregated, so it is small.) */
reportsRouter.post(
  '/reports/export',
  requirePerm('reports:export'),
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const b = parse(
      z.object({
        report: z.enum(['lead-sources', 'funnel', 'sales-performance', 'lost-reasons', 'response-time', 'forecast']),
        from: z.string().optional(), to: z.string().optional(), service: z.number().int().positive().optional(),
        groupBy: z.enum(['source', 'campaign']).optional(),
      }),
      req.body,
    );
    const f: Filters = { ids: await scopeUserIds(auth, 'reports:export'), range: parseRange(b), serviceId: b.service ?? null };
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(b.report.slice(0, 31));
    const sheet = (rows: Array<Record<string, unknown>>) => {
      if (!rows.length) { ws.addRow(['No data for the selected range']); return; }
      const keys = Object.keys(rows[0]);
      ws.columns = keys.map((k) => ({ header: k, key: k, width: Math.max(14, k.length + 2) }));
      rows.forEach((r) => ws.addRow(r));
      ws.getRow(1).font = { bold: true };
    };
    const showValue = has(auth, 'deals:value');
    if (b.report === 'lead-sources') sheet(await leadSources(f, b.groupBy ?? 'source', showValue));
    else if (b.report === 'funnel') sheet(await funnel(f));
    else if (b.report === 'sales-performance') sheet(await salesPerformance(f, showValue));
    else if (b.report === 'lost-reasons') { const r = await lostReasons(f); sheet([...r.leads.map((x: any) => ({ type: 'lead', ...x })), ...r.deals.map((x: any) => ({ type: 'deal', ...x }))]); }
    else if (b.report === 'response-time') { const r = await responseTime(f, await currentSlaMinutes()); sheet([...r.byOwner.map((x: any) => ({ group: 'owner', ...x })), ...r.bySource.map((x: any) => ({ group: 'source', name: x.source, leads: x.leads, avgMinutes: x.avgMinutes }))]); }
    else {
      if (!showValue) throw forbidden('You cannot see deal values');
      sheet((await forecast(f.ids, f.serviceId)).months);
    }
    await audit(auth, 'report.export', 'report', null, null, { report: b.report });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${b.report}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  }),
);

// ====================================================================== global search
reportsRouter.get(
  '/search',
  asyncHandler(async (req, res) => {
    const auth = getAuth(req);
    const q = String(req.query.q ?? '').trim();
    if (q.length < 2) return res.json({ data: { leads: [], contacts: [], companies: [], deals: [] } });
    const like = `%${likeEscape(q)}%`;
    const limit = 6;

    const leadsP = has(auth, 'leads:view')
      ? (async () => {
          const qb = db('leads as l').join('contacts as c', 'c.id', 'l.contact_id').whereNull('l.deleted_at')
            .where((b) => b.where('l.title', 'like', like).orWhere('c.first_name', 'like', like).orWhere('c.last_name', 'like', like).orWhere('c.email', 'like', like).orWhere('c.phone_e164', 'like', like)
              .orWhereRaw("CONCAT(c.first_name, ' ', COALESCE(c.last_name, '')) LIKE ?", [like]))
            .select('l.id', 'l.title', 'l.status', 'c.first_name', 'c.last_name', 'c.email').orderBy('l.id', 'desc').limit(limit);
          applyScope(qb, await scopeUserIds(auth, 'leads:view'), 'l.owner_id', has(auth, 'leads:queue'));
          return qb;
        })()
      : Promise.resolve([]);
    const contactsP = has(auth, 'contacts:view')
      ? (async () => {
          const qb = db('contacts as c').leftJoin('companies as co', 'co.id', 'c.company_id').whereNull('c.deleted_at')
            .where((b) => b.where('c.first_name', 'like', like).orWhere('c.last_name', 'like', like).orWhere('c.email', 'like', like).orWhere('c.phone_e164', 'like', like)
              .orWhereRaw("CONCAT(c.first_name, ' ', COALESCE(c.last_name, '')) LIKE ?", [like]))
            .select('c.id', 'c.first_name', 'c.last_name', 'c.email', 'co.name as company_name').orderBy('c.id', 'desc').limit(limit);
          scopeContacts(qb, await scopeUserIds(auth, 'contacts:view'), 'c');
          return qb;
        })()
      : Promise.resolve([]);
    const companiesP = has(auth, 'companies:view')
      ? (async () => {
          const qb = db('companies as co').whereNull('co.deleted_at').where((b) => b.where('co.name', 'like', like).orWhere('co.domain', 'like', like))
            .select('co.id', 'co.name', 'co.domain').orderBy('co.id', 'desc').limit(limit);
          scopeCompanies(qb, await scopeUserIds(auth, 'companies:view'), 'co');
          return qb;
        })()
      : Promise.resolve([]);
    const dealsP = has(auth, 'deals:view')
      ? (async () => {
          const qb = db('deals as d').join('pipeline_stages as s', 's.id', 'd.stage_id').whereNull('d.deleted_at').where('d.title', 'like', like)
            .select('d.id', 'd.title', 'd.value', 's.name as stage_name').orderBy('d.id', 'desc').limit(limit);
          applyScope(qb, await scopeUserIds(auth, 'deals:view'), 'd.owner_id');
          return qb;
        })()
      : Promise.resolve([]);
    const [leads, contacts, companies, deals] = await Promise.all([leadsP, contactsP, companiesP, dealsP]);
    res.json({ data: { leads, contacts, companies, deals: (deals as any[]).map((d) => maskValues(auth, d)) } });
  }),
);
