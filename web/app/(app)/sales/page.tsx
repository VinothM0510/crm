'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { dueState, exactTime, fullName, shortDate, tzOffset } from '@/lib/format';
import { PERIODS, periodRange } from '@/lib/period';
import { useUrlState } from '@/lib/urlstate';
import { Badge, Card, DueBadge, ErrorState, PageHeader, Pagination, Skeleton, Stat } from '@/components/ui';
import { PagedTable, SimpleTable, PAGE_SIZE } from '@/components/PagedTable';
import { CompleteFollowUpDialog } from '@/components/dialogs';
import { CancelBookingDialog } from '@/components/sales';

export default function SalesPage() {
  return <Suspense><Sales /></Suspense>;
}

function Sales() {
  const { can } = useAuth();
  const router = useRouter();
  // the period lives in the link (?period=today), so the AI assistant and other pages can open Sales already filtered
  const u = useUrlState();
  const period = PERIODS.some(([v]) => v === u.get('period')) ? u.get('period') : 'month';
  const setPeriod = (p: string) => u.set({ period: p === 'month' ? null : p });
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [period]);
  const [done, setDone] = useState<any>(null);
  const [cancel, setCancel] = useState<any>(null);
  const dates = periodRange(period);
  // which visit list is open under the cards
  const [visits, setVisits] = useState<'today' | 'done' | null>(null);
  const q = useQuery({ queryKey: ['sales-summary', dates], queryFn: () => api.get('/sales/summary', { ...dates, tzOffset: tzOffset() }).then((r) => r.data) });
  const bookings = useQuery({ queryKey: ['bookings', dates, page], queryFn: () => api.get('/bookings', { ...dates, page, limit: PAGE_SIZE }), placeholderData: (p) => p });
  const d = q.data;
  const rows: any[] = bookings.data?.data ?? [];
  // the cards open the records behind their number: a section lower on this page, or the filtered lead list
  const show = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const openEnquiries = () => router.push(`/leads?${new URLSearchParams({ from: new Date(`${dates.from}T00:00:00`).toISOString(), to: new Date(`${dates.to}T23:59:59`).toISOString() })}`);

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader title="Sales" subtitle="Site visits, bookings and results. Open a lead to schedule a visit or book a unit."
        actions={<select className="input w-auto" aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value)}>{PERIODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>} />
      {q.error && <ErrorState error={q.error} retry={() => q.refetch()} />}
      {!d ? <Skeleton className="h-40" /> : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Bookings today" value={d.cards.bookingsToday} tone={d.cards.bookingsToday ? 'ok' : undefined} onClick={() => { setPeriod('today'); show('bookings'); }} />
            <Stat label="Enquiries" value={d.cards.enquiries} onClick={openEnquiries} />
            <Stat label="Site visits today" value={d.cards.siteVisitsToday} tone={d.cards.siteVisitsToday ? 'warn' : undefined} onClick={() => setVisits(visits === 'today' ? null : 'today')} />
            <Stat label="Site visits done" value={d.cards.siteVisitsDone} onClick={() => setVisits(visits === 'done' ? null : 'done')} />
            <Stat label="Overdue follow-ups" value={d.cards.overdueFollowUps} tone={d.cards.overdueFollowUps ? 'danger' : undefined} href="/leads?followUpDue=overdue" />
            <Stat label="Bookings" value={d.cards.bookings} tone="ok" onClick={() => show('bookings')} />
            {/* money is on its own page, not on this screen */}
            {can('deals:value') && <Stat label="Money" value={<span className="text-accent">₹ View</span>} sub="Click to see amounts" onClick={() => router.push(`/sales/money?period=${period}`)} />}
          </div>

          {visits && (
            <Card title={visits === 'today' ? `Site visits today (${d.cards.siteVisitsToday})` : `Site visits done (${d.cards.siteVisitsDone})`}
              actions={<button className="btn-ghost py-1" onClick={() => setVisits(null)}>Close</button>}>
              {!(visits === 'today' ? d.todayVisits : d.doneVisits)?.length ? <p className="text-sm text-muted">{visits === 'today' ? 'No site visits planned for today.' : 'No site visits completed in this period.'}</p> : (
                <PagedTable key={visits} head={['Customer', 'Details', visits === 'today' ? 'Time' : 'Done on', '']}
                  rows={(visits === 'today' ? d.todayVisits : d.doneVisits).map((v: any) => [
                    <Link key="c" href={`/leads/${v.leadId}`} className="font-medium text-accent hover:underline">{fullName(v)}</Link>,
                    <span key="d" className="text-xs text-muted">{[v.productName, v.phoneE164, v.assignedToName, v.notes].filter(Boolean).join(' · ')}</span>,
                    <span key="w" className="text-xs">{exactTime(visits === 'today' ? v.dueAt : v.completedAt)}</span>,
                    <div key="a" className="text-right">{visits === 'today' && can('followups:update') && <button className="btn-secondary py-1" onClick={() => setDone(v)}>Visit done</button>}</div>,
                  ])} />
              )}
            </Card>
          )}

          <div id="bookings" className="scroll-mt-20">
          <Card title="Bookings" pad={false}>
            {rows.length === 0 ? <p className="p-4 text-sm text-muted">No bookings in this period. Open a lead and click “Book unit”.</p> : (
              <>
                <div className="px-4 py-2">
                  <SimpleTable head={['Customer', 'Product / unit', 'Status', '']}
                    rows={rows.map((b) => [
                      <div key="c"><Link href={`/leads/${b.leadId}`} className="font-medium text-accent hover:underline">{fullName(b)}</Link><div className="text-xs text-muted">{[shortDate(b.bookingDate), b.soldByName].filter(Boolean).join(' · ')}</div></div>,
                      <div key="u">{b.unitNo}<div className="text-xs text-muted">{b.productName ?? '—'}</div></div>,
                      <Badge key="s" tone={b.status === 'booked' ? 'ok' : 'danger'}>{b.status === 'booked' ? 'Booked' : 'Cancelled'}</Badge>,
                      <div key="a" className="text-right">{b.status === 'booked' && can('leads:reopen') && <button className="text-xs text-danger underline" onClick={() => setCancel(b)}>Cancel</button>}</div>,
                    ])} />
                </div>
                <Pagination page={bookings.data!.meta.page} limit={PAGE_SIZE} total={bookings.data!.meta.total} onPage={setPage} />
              </>
            )}
          </Card>
          </div>

          <div>
          <Card title="Site visits to do">
            {d.upcomingVisits.length === 0 ? <p className="text-sm text-muted">No site visits planned. Open a lead and click “Schedule site visit”.</p> : (
              <PagedTable head={['Customer', 'Details', 'When', '']}
                rows={d.upcomingVisits.map((v: any) => [
                  <Link key="c" href={`/leads/${v.leadId}`} className="font-medium text-accent hover:underline">{fullName(v)}</Link>,
                  <span key="d" className="text-xs text-muted">{[v.productName, v.phoneE164, v.assignedToName, v.notes].filter(Boolean).join(' · ')}</span>,
                  <span key="w" title={exactTime(v.dueAt)}><DueBadge state={dueState(v.dueAt)}>{exactTime(v.dueAt)}</DueBadge></span>,
                  <div key="a" className="text-right">{can('followups:update') && <button className="btn-secondary py-1" onClick={() => setDone(v)}>Visit done</button>}</div>,
                ])} />
            )}
          </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="By product"><PagedTable head={['Product', 'Enquiries', 'Visits', 'Bookings']}
              rows={d.byProduct.map((r: any) => [r.name, r.enquiries, r.siteVisits, r.bookings])} /></Card>
            <Card title="By sales person"><PagedTable head={['Name', 'Leads', 'Calls', 'Visits', 'Bookings']}
              rows={d.byPerson.map((r: any) => [r.name, r.leads, r.calls, r.siteVisits, r.bookings])} /></Card>
          </div>
        </>
      )}
      <CompleteFollowUpDialog followUp={done} onClose={() => setDone(null)} />
      <CancelBookingDialog booking={cancel} onClose={() => setCancel(null)} />
    </div>
  );
}
