'use client';

import { ReactNode, Suspense, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { dueState, exactTime, fullName, money, relTime, shortDate, shortTime, tzOffset } from '@/lib/format';
import { PERIODS, periodRange } from '@/lib/period';
import { useUrlState } from '@/lib/urlstate';
import { Card, DueBadge, ErrorState, PageHeader, Skeleton, Stat, StatusBadge, Tabs } from '@/components/ui';
import { PagedTable } from '@/components/PagedTable';

const TYPE_LABEL: Record<string, string> = { call: 'Call', email: 'Email', meeting: 'Meeting', whatsapp: 'WhatsApp', site_visit: 'Site visit', other: 'Other' };

function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted">{children}</p>;
}

/** Enquiries received on each of the last 14 days, as plain bars. */
function Bars({ rows }: { rows: Array<{ day: string; count: number }> }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  const total = rows.reduce((a, r) => a + r.count, 0);
  if (!total) return <Empty>No enquiries in the last 14 days.</Empty>;
  return (
    <div>
      <div className="flex h-36 items-end gap-1.5" role="img" aria-label={`Enquiries per day, ${total} in the last 14 days`}>
        {rows.map((r) => (
          <div key={r.day} className="flex h-full flex-1 flex-col items-center justify-end" title={`${shortDate(r.day)}: ${r.count}`}>
            <span className="mb-0.5 text-[11px] text-muted">{r.count || ''}</span>
            <div className="w-full rounded-t bg-accent" style={{ height: `${Math.max(r.count ? 4 : 1, (r.count / max) * 100)}%`, opacity: r.count ? 1 : 0.25 }} />
          </div>
        ))}
      </div>
      <div className="mt-1 flex gap-1.5 text-[10px] text-muted">
        {rows.map((r) => <span key={r.day} className="flex-1 text-center">{new Date(`${r.day}T00:00:00`).getDate()}</span>)}
      </div>
    </div>
  );
}

export default function DashboardPage() {
  return <Suspense><Dashboard /></Suspense>;
}

function Dashboard() {
  const { user, can } = useAuth();
  const router = useRouter();
  // the period lives in the link (?period=today), so the AI assistant can open the dashboard already filtered
  const u = useUrlState();
  const period = PERIODS.some(([v]) => v === u.get('period')) ? u.get('period') : 'month';
  const setPeriod = (p: string) => u.set({ period: p === 'month' ? null : p });
  const [product, setProduct] = useState(''); // '' = all products
  const [tab, setTab] = useState<'today' | 'latest' | null>(null); // null = Today if there is anything today, else Latest
  const dates = periodRange(period);
  const go = (href: string) => () => router.push(href);
  const filter = { ...dates, tzOffset: tzOffset(), ...(product ? { serviceId: product } : {}) };

  const products = useQuery({ queryKey: ['services-active'], queryFn: () => api.get('/services', { active: 'true' }).then((r) => r.data as any[]) });
  const sales = useQuery({ queryKey: ['sales-summary', filter], queryFn: () => api.get('/sales/summary', filter).then((r) => r.data), placeholderData: (p) => p });
  const over = useQuery({ queryKey: ['dashboard', filter], queryFn: () => api.get('/dashboard/overview', filter).then((r) => r.data), placeholderData: (p) => p });
  const s = sales.data, o = over.data;
  const chosen = products.data?.find((p) => String(p.id) === product);
  const shownTab = tab ?? (o?.todayLeads.length ? 'today' : 'latest');
  const enquiryRows: any[] = o ? (shownTab === 'today' ? o.todayLeads : o.latestLeads) : [];
  const showMoney = can('deals:value');
  const label = PERIODS.find(([v]) => v === period)?.[1].toLowerCase();
  const attention = o ? [
    o.unassigned > 0 && { text: `${o.unassigned} lead${o.unassigned > 1 ? 's' : ''} waiting for a sales person`, href: '/leads' },
    s?.cards.overdueFollowUps > 0 && { text: `${s.cards.overdueFollowUps} follow-up${s.cards.overdueFollowUps > 1 ? 's' : ''} overdue`, href: '/leads?followUpDue=overdue' },
    o.failedEnquiries > 0 && { text: `${o.failedEnquiries} website enquir${o.failedEnquiries > 1 ? 'ies' : 'y'} failed to process`, href: '/enquiries' },
    o.emails?.failed > 0 && { text: `${o.emails.failed} email${o.emails.failed > 1 ? 's' : ''} failed to send ${label}`, href: '/communication' },
  ].filter(Boolean) as Array<{ text: string; href: string }> : [];

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader title={`Hello, ${user?.name?.split(' ')[0] ?? ''}`} subtitle={chosen ? `Showing only ${chosen.name}.` : 'Your enquiries, site visits and bookings at a glance.'}
        actions={<>
          <select className="input w-auto max-w-[16rem]" aria-label="Product" value={product} onChange={(e) => setProduct(e.target.value)}>
            <option value="">All products</option>
            {products.data?.map((p) => <option key={p.id} value={p.id}>{p.productCode ? `${p.productCode} · ` : ''}{p.name}</option>)}
          </select>
          <select className="input w-auto" aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value)}>{PERIODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        </>} />
      {(sales.error || over.error) && <ErrorState error={sales.error ?? over.error} retry={() => { sales.refetch(); over.refetch(); }} />}

      {!s || !o ? <Skeleton className="h-64" /> : (
        <>
          {attention.length > 0 && (
            <div className="rounded-md border border-warn/30 bg-warn-soft p-3 text-sm" role="status">
              <div className="mb-1 font-medium">Needs your attention</div>
              <ul className="flex flex-wrap gap-x-5 gap-y-1">{attention.map((a) => <li key={a.text}><Link href={a.href} className="text-accent underline">{a.text}</Link></li>)}</ul>
            </div>
          )}

          <div>
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">Today</h2>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat label="New enquiries" value={o.newToday} tone={o.newToday ? 'ok' : undefined} onClick={go('/leads')} />
              <Stat label="Follow-ups due" value={o.followUpsDueToday} tone={o.followUpsDueToday ? 'warn' : undefined} onClick={go('/leads?followUpDue=today')} />
              <Stat label="Site visits" value={s.cards.siteVisitsToday} tone={s.cards.siteVisitsToday ? 'warn' : undefined} onClick={go('/sales')} />
              <Stat label="Bookings" value={s.cards.bookingsToday} tone={s.cards.bookingsToday ? 'ok' : undefined} sub={showMoney ? money(s.cards.valueToday) : undefined} onClick={go('/sales')} />
            </div>
          </div>

          <div>
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">{PERIODS.find(([v]) => v === period)?.[1]}</h2>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
              <Stat label="Enquiries" value={s.cards.enquiries} onClick={go('/leads')} />
              <Stat label="Site visits done" value={s.cards.siteVisitsDone} onClick={go('/sales')} />
              <Stat label="Bookings" value={s.cards.bookings} tone="ok" onClick={go('/sales')} />
              {showMoney && <Stat label="Booking value" value={money(s.cards.value)} onClick={go(`/sales/money?period=${period === 'today' ? 'month' : period}`)} />}
              {showMoney && <Stat label="Money received" value={money(s.cards.received)} tone="ok" onClick={go(`/sales/money?period=${period === 'today' ? 'month' : period}`)} />}
              {showMoney && <Stat label="Balance to collect" value={money(s.cards.pending)} tone={s.cards.pending ? 'warn' : undefined} sub="all open bookings" onClick={go('/sales/money')} />}
              {o.emails && <Stat label="Emails sent" value={o.emails.sent + o.emails.testMode} sub={[o.emails.testMode ? `${o.emails.testMode} in test mode` : '', o.emails.failed ? `${o.emails.failed} failed` : ''].filter(Boolean).join(' · ') || undefined} onClick={go('/communication')} />}
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <Card title="Enquiries, last 14 days" className="lg:col-span-2"><Bars rows={o.perDay} /></Card>
            <Card title="Leads by status">
              {o.leadStatus.length === 0 ? <Empty>No leads yet.</Empty> : (
                <ul className="space-y-1.5">
                  {[...o.leadStatus].sort((a: any, b: any) => b.count - a.count).map((r: any) => (
                    <li key={r.status} className="flex items-center justify-between gap-2 text-sm"><StatusBadge status={r.status} /><strong>{r.count}</strong></li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Follow-ups to do" actions={<Link href="/leads?followUpDue=overdue" className="text-xs text-accent underline">See all</Link>}>
              {o.followUps.length === 0 ? <Empty>Nothing is due. Well done.</Empty> : (
                <ul className="divide-y divide-line">
                  {o.followUps.map((f: any) => (
                    <li key={f.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                      <div className="min-w-0">
                        <Link href={`/leads/${f.leadId}`} className="font-medium text-accent hover:underline">{fullName(f)}</Link>
                        <div className="truncate text-xs text-muted">{[TYPE_LABEL[f.type] ?? f.type, f.productName, f.phoneE164, f.assignedToName].filter(Boolean).join(' · ')}</div>
                      </div>
                      <span title={exactTime(f.dueAt)}><DueBadge state={dueState(f.dueAt)}>{relTime(f.dueAt)}</DueBadge></span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card title="Enquiries" actions={<Link href={product ? `/leads?service=${product}` : '/leads'} className="text-xs text-accent underline">All leads</Link>}>
              <Tabs value={shownTab} onChange={setTab} tabs={[{ id: 'today', label: 'Today', count: o.todayLeads.length }, { id: 'latest', label: 'Latest' }]} />
              <div className="mt-2">
                {enquiryRows.length === 0 ? <Empty>{shownTab === 'today' ? 'No enquiries today yet.' : 'No enquiries yet. Leads from your website forms appear here.'}</Empty> : (
                  <ul className="divide-y divide-line">
                    {enquiryRows.map((l: any) => (
                      <li key={l.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                        <div className="min-w-0">
                          <Link href={`/leads/${l.id}`} className="font-medium text-accent hover:underline">{fullName(l)}</Link>
                          <div className="truncate text-xs text-muted">{[l.productName, l.phoneE164, l.sourceName, shownTab === 'today' ? shortTime(l.createdAt) : relTime(l.createdAt)].filter(Boolean).join(' · ')}</div>
                        </div>
                        <StatusBadge status={l.status} />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Site visits coming up" actions={<Link href="/sales" className="text-xs text-accent underline">Sales</Link>}>
              {s.upcomingVisits.length === 0 ? <Empty>No site visits planned.</Empty> : (
                <ul className="divide-y divide-line">
                  {s.upcomingVisits.slice(0, 5).map((v: any) => (
                    <li key={v.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                      <div className="min-w-0">
                        <Link href={`/leads/${v.leadId}`} className="font-medium text-accent hover:underline">{fullName(v)}</Link>
                        <div className="truncate text-xs text-muted">{[v.productName, v.assignedToName].filter(Boolean).join(' · ')}</div>
                      </div>
                      <span title={exactTime(v.dueAt)}><DueBadge state={dueState(v.dueAt)}>{exactTime(v.dueAt)}</DueBadge></span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card title={`By product, ${label}`}>
              {s.byProduct.length === 0 ? <Empty>No products yet.</Empty> : (
                <PagedTable head={['Product', 'Today', 'Enquiries', 'Visits', 'Bookings', ...(showMoney ? ['Value'] : [])]}
                  rows={s.byProduct.map((r: any) => [
                    <button key="n" className="text-left text-accent hover:underline" onClick={() => setProduct(r.id ? String(r.id) : '')} disabled={!r.id}>{r.name}</button>,
                    r.enquiriesToday ? <strong key="t" className="text-ok">{r.enquiriesToday}</strong> : 0, r.enquiries, r.siteVisits, r.bookings,
                    ...(showMoney ? [<span key="v" className="whitespace-nowrap">{money(r.value)}</span>] : []),
                  ])} />
              )}
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
