import { db } from '../../db/knex';
import { Knex } from 'knex';
import { applyScope } from '../../core/context';

export interface Range {
  from: Date;
  to: Date;
}

export function parseRange(q: any): Range {
  const to = q.to ? new Date(String(q.to)) : new Date();
  const from = q.from ? new Date(String(q.from)) : new Date(to.getTime() - 30 * 86_400_000);
  if (isNaN(from.getTime()) || isNaN(to.getTime())) throw new Error('Invalid date range');
  return { from, to };
}

export const previousRange = (r: Range): Range => {
  const len = r.to.getTime() - r.from.getTime();
  return { from: new Date(r.from.getTime() - len), to: new Date(r.from.getTime()) };
};

export interface Filters {
  ids: number[] | null; // owner scope
  range: Range;
  serviceId?: number | null;
  includeUnassigned?: boolean;
}

function leadsInRange(f: Filters, alias = 'l'): Knex.QueryBuilder {
  const qb = db(`leads as ${alias}`).whereNull(`${alias}.deleted_at`).whereBetween(`${alias}.created_at`, [f.range.from, f.range.to]);
  applyScope(qb, f.ids, `${alias}.owner_id`, f.includeUnassigned);
  if (f.serviceId) qb.where(`${alias}.service_id`, f.serviceId);
  return qb;
}

const n = (v: unknown) => Number(v ?? 0);
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);

export async function leadSources(f: Filters, by: 'source' | 'campaign', withRevenue: boolean) {
  const qb = leadsInRange(f).leftJoin('lead_sources as s', 's.id', 'l.source_id');
  if (by === 'campaign') qb.select(db.raw("COALESCE(l.utm_campaign, '(none)') as campaign"), db.raw("COALESCE(l.utm_source, '(none)') as utm_source")).groupBy('l.utm_campaign', 'l.utm_source');
  else qb.select('s.id as source_id', db.raw("COALESCE(s.name, 'Unknown') as source")).groupBy('s.id', 's.name');
  qb.select(
    db.raw('COUNT(*) as leads'),
    db.raw("SUM(l.status = 'Converted') as converted"),
    db.raw("SUM(l.status = 'Lost') as lost"),
    db.raw("SUM(l.status = 'Unqualified') as unqualified"),
  );
  if (withRevenue) {
    qb.select(db.raw('COALESCE(SUM((SELECT SUM(d.value) FROM deals d JOIN pipeline_stages st ON st.id = d.stage_id WHERE d.lead_id = l.id AND st.is_won = 1 AND d.deleted_at IS NULL)), 0) as won_revenue'));
  }
  qb.orderBy('leads', 'desc');
  const rows = await qb;
  return rows.map((r: any) => ({
    ...r,
    leads: n(r.leads), converted: n(r.converted), lost: n(r.lost), unqualified: n(r.unqualified),
    won_revenue: withRevenue ? n(r.won_revenue) : undefined,
    conversion_rate: pct(n(r.converted), n(r.leads)),
  }));
}

/** Cohort funnel: of the leads created in the range, how many ever reached each step. */
export async function funnel(f: Filters) {
  const reached = (statuses: string[]) =>
    `SUM(EXISTS (SELECT 1 FROM lead_status_history h WHERE h.lead_id = l.id AND h.to_status IN (${statuses.map(() => '?').join(',')})))`;
  const row: any = await leadsInRange(f)
    .select(
      db.raw('COUNT(*) as total'),
      db.raw(reached(['Contacted', 'Qualifying', 'Qualified', 'Converted']) + ' as contacted', ['Contacted', 'Qualifying', 'Qualified', 'Converted']),
      db.raw(reached(['Qualified', 'Converted']) + ' as qualified', ['Qualified', 'Converted']),
      db.raw("SUM(l.status = 'Converted') as converted"),
      db.raw('SUM(EXISTS (SELECT 1 FROM deals d JOIN pipeline_stages st ON st.id = d.stage_id WHERE d.lead_id = l.id AND st.is_won = 1 AND d.deleted_at IS NULL)) as won'),
    )
    .first();
  const steps = [
    { step: 'New', count: n(row?.total) },
    { step: 'Contacted', count: n(row?.contacted) },
    { step: 'Qualified', count: n(row?.qualified) },
    { step: 'Converted', count: n(row?.converted) },
    { step: 'Won', count: n(row?.won) },
  ];
  return steps.map((s, i) => ({
    ...s,
    dropOffPct: i === 0 ? 0 : pct(steps[i - 1].count - s.count, steps[i - 1].count),
    ofTotalPct: pct(s.count, steps[0].count),
  }));
}

export async function salesPerformance(f: Filters, withRevenue: boolean) {
  const rows = await leadsInRange(f)
    .join('users as u', 'u.id', 'l.owner_id')
    .select(
      'u.id as user_id', 'u.name',
      db.raw('COUNT(*) as leads_handled'),
      db.raw("SUM(l.status = 'Converted') as converted"),
      db.raw("SUM(l.status = 'Lost') as lost"),
      db.raw('AVG(CASE WHEN l.first_response_at IS NOT NULL THEN TIMESTAMPDIFF(MINUTE, l.created_at, l.first_response_at) END) as avg_response_minutes'),
    )
    .groupBy('u.id', 'u.name')
    .orderBy('converted', 'desc');
  const wonQb = db('deals as d').join('pipeline_stages as st', 'st.id', 'd.stage_id').where('st.is_won', 1).whereNull('d.deleted_at')
    .whereBetween('d.won_at', [f.range.from, f.range.to]).groupBy('d.owner_id').select('d.owner_id').count({ deals_won: '*' }).sum({ revenue: 'd.value' });
  applyScope(wonQb, f.ids, 'd.owner_id');
  const won = await wonQb;
  const wonMap = new Map<number, any>(won.map((w: any) => [w.owner_id, w]));
  return rows.map((r: any) => {
    const w = wonMap.get(r.user_id);
    return {
      userId: r.user_id, name: r.name, leadsHandled: n(r.leads_handled), converted: n(r.converted), lost: n(r.lost),
      conversionRate: pct(n(r.converted), n(r.leads_handled)),
      avgResponseMinutes: r.avg_response_minutes === null ? null : Math.round(n(r.avg_response_minutes)),
      dealsWon: n(w?.deals_won),
      revenue: withRevenue ? n(w?.revenue) : undefined,
    };
  });
}

export async function lostReasons(f: Filters) {
  const rows = await leadsInRange(f)
    .join('lost_reasons as r', 'r.id', 'l.lost_reason_id')
    .whereIn('l.status', ['Lost', 'Unqualified'])
    .groupBy('r.id', 'r.name', 'l.status')
    .select('r.id', 'r.name', 'l.status', db.raw('COUNT(*) as count'))
    .orderBy('count', 'desc');
  const dealQb = db('deals as d').join('lost_reasons as r', 'r.id', 'd.lost_reason_id').whereNull('d.deleted_at').whereBetween('d.lost_at', [f.range.from, f.range.to])
    .groupBy('r.id', 'r.name').select('r.id', 'r.name').count({ count: '*' });
  applyScope(dealQb, f.ids, 'd.owner_id');
  const deals = await dealQb;
  return {
    leads: rows.map((r: any) => ({ id: r.id, name: r.name, status: r.status, count: n(r.count) })),
    deals: deals.map((r: any) => ({ id: r.id, name: r.name, count: n(r.count) })),
  };
}

export async function responseTime(f: Filters, slaMinutes: number) {
  const overall: any = await leadsInRange(f)
    .select(
      db.raw('COUNT(*) as total'),
      db.raw('SUM(l.first_response_at IS NOT NULL) as responded'),
      db.raw('AVG(CASE WHEN l.first_response_at IS NOT NULL THEN TIMESTAMPDIFF(MINUTE, l.created_at, l.first_response_at) END) as avg_minutes'),
      db.raw('SUM(l.first_response_at IS NOT NULL AND TIMESTAMPDIFF(MINUTE, l.created_at, l.first_response_at) <= ?) as within_sla', [slaMinutes]),
      db.raw('SUM(l.sla_breached_at IS NOT NULL) as breached'),
    )
    .first();
  const bySourceRows = await leadsInRange(f).leftJoin('lead_sources as s', 's.id', 'l.source_id').groupBy('s.id', 's.name')
    .select(db.raw("COALESCE(s.name, 'Unknown') as source"), db.raw('COUNT(*) as leads'),
      db.raw('AVG(CASE WHEN l.first_response_at IS NOT NULL THEN TIMESTAMPDIFF(MINUTE, l.created_at, l.first_response_at) END) as avg_minutes'));
  const byOwnerRows = await leadsInRange(f).join('users as u', 'u.id', 'l.owner_id').groupBy('u.id', 'u.name')
    .select('u.name', db.raw('COUNT(*) as leads'),
      db.raw('AVG(CASE WHEN l.first_response_at IS NOT NULL THEN TIMESTAMPDIFF(MINUTE, l.created_at, l.first_response_at) END) as avg_minutes'));
  const total = n(overall?.total);
  return {
    slaMinutes,
    totalLeads: total,
    responded: n(overall?.responded),
    avgMinutes: overall?.avg_minutes === null || overall?.avg_minutes === undefined ? null : Math.round(n(overall.avg_minutes)),
    withinSlaPct: pct(n(overall?.within_sla), total),
    breached: n(overall?.breached),
    bySource: bySourceRows.map((r: any) => ({ source: r.source, leads: n(r.leads), avgMinutes: r.avg_minutes === null ? null : Math.round(n(r.avg_minutes)) })),
    byOwner: byOwnerRows.map((r: any) => ({ name: r.name, leads: n(r.leads), avgMinutes: r.avg_minutes === null ? null : Math.round(n(r.avg_minutes)) })),
  };
}

/** Weighted pipeline by expected close month: value x stage probability. */
export async function forecast(ids: number[] | null, serviceId?: number | null) {
  const qb = db('deals as d').join('pipeline_stages as s', 's.id', 'd.stage_id').whereNull('d.deleted_at').where('s.is_won', 0).where('s.is_lost', 0)
    .select(
      db.raw("COALESCE(DATE_FORMAT(d.expected_close_date, '%Y-%m'), 'No date') as month"),
      db.raw('COUNT(*) as deals'),
      db.raw('SUM(d.value) as total_value'),
      db.raw('SUM(d.value * s.probability / 100) as weighted_value'),
    )
    .groupBy(db.raw("COALESCE(DATE_FORMAT(d.expected_close_date, '%Y-%m'), 'No date')"))
    .orderBy('month');
  applyScope(qb, ids, 'd.owner_id');
  if (serviceId) qb.where('d.service_id', serviceId);
  const rows = await qb;
  const months = rows.map((r: any) => ({ month: r.month, deals: n(r.deals), totalValue: n(r.total_value), weightedValue: Math.round(n(r.weighted_value) * 100) / 100 }));
  return {
    months,
    totals: {
      deals: months.reduce((a: number, m: any) => a + m.deals, 0),
      totalValue: months.reduce((a: number, m: any) => a + m.totalValue, 0),
      weightedValue: Math.round(months.reduce((a: number, m: any) => a + m.weightedValue, 0) * 100) / 100,
    },
  };
}

export async function currentSlaMinutes(): Promise<number> {
  const p = await db('sla_policies').where({ is_active: 1 }).orderBy('id').first();
  return p?.first_response_minutes ?? 30;
}

export { pct, n as num, leadsInRange };
