'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useUrlState } from '@/lib/urlstate';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { fullName, money, shortDate, tzOffset } from '@/lib/format';
import { PERIODS, periodRange } from '@/lib/period';
import { Badge, Card, EmptyState, ErrorState, PageHeader, Pagination, Skeleton, Stat, Tabs } from '@/components/ui';
import { PagedTable, SimpleTable, PAGE_SIZE } from '@/components/PagedTable';
import { PaymentDialog } from '@/components/sales';

function Money() {
  const { can } = useAuth();
  // the period lives in the link (?period=today), so it also changes when the AI assistant opens this page filtered
  const u = useUrlState();
  const period = PERIODS.some(([v]) => v === u.get('period')) ? u.get('period') : 'month';
  const setPeriod = (p: string) => u.set({ period: p === 'month' ? null : p });
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [period]);
  const [pay, setPay] = useState<number | null>(null);
  const [show, setShow] = useState<'all' | 'paid' | 'pending'>('all');
  const dates = periodRange(period);
  const summary = useQuery({ queryKey: ['sales-summary', dates], queryFn: () => api.get('/sales/summary', { ...dates, tzOffset: tzOffset() }).then((r) => r.data) });
  const list = useQuery({ queryKey: ['bookings', dates, page, show], queryFn: () => api.get('/bookings', { ...dates, page, limit: PAGE_SIZE, ...(show === 'all' ? {} : { payment: show }) }), placeholderData: (p) => p });
  const d = summary.data;

  if (!can('deals:value')) return <Card><EmptyState title="You cannot see amounts" hint="Ask an administrator if you need this." /></Card>;
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader breadcrumb={<><Link href="/sales" className="hover:underline">Sales</Link> / Money</>} title="Money" subtitle="What each customer has paid and what is still to be paid."
        actions={<>
          <Link href="/sales" className="btn-secondary">← Back to Sales</Link>
          <select className="input w-auto" aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value)}>{PERIODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        </>} />

      {summary.error && <ErrorState error={summary.error} retry={() => summary.refetch()} />}
      {!d ? <Skeleton className="h-24" /> : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
            <Stat label="Today’s bookings" value={d.cards.bookingsToday} />
            <Stat label="Today’s booking value" value={money(d.cards.valueToday)} />
            <Stat label="Booking value" value={money(d.cards.value)} sub="chosen period" />
            <Stat label="Money received" value={money(d.cards.received)} tone="ok" sub="chosen period" />
            <Stat label="Balance to collect" value={money(d.cards.pending)} tone={d.cards.pending ? 'warn' : undefined} sub={`${d.cards.partPaid} part paid`} onClick={() => { setShow('pending'); setPage(1); }} />
            <Stat label="Fully paid" value={d.cards.fullyPaid} tone="ok" sub={`of ${d.cards.fullyPaid + d.cards.partPaid} bookings`} onClick={() => { setShow('paid'); setPage(1); }} />
          </div>
          <Card title="Day-wise bookings">
            <PagedTable head={['Date', 'Bookings', 'Booking value']}
              rows={d.byDay.map((r: any) => [shortDate(r.day), r.bookings, <span key="v" className="whitespace-nowrap">{money(r.value)}</span>])} />
          </Card>
        </>
      )}

      <Card title="Customer amounts" pad={false}>
        <div className="px-4 pt-1">
          <Tabs value={show} onChange={(v) => { setShow(v); setPage(1); }}
            tabs={[{ id: 'all', label: 'All' }, { id: 'paid', label: 'Fully paid', count: d?.cards.fullyPaid }, { id: 'pending', label: 'Balance pending', count: d?.cards.partPaid }]} />
        </div>
        {list.isLoading ? <div className="p-4"><Skeleton className="h-24" /></div> : list.error ? <ErrorState error={list.error} retry={() => list.refetch()} /> : list.data!.data.length === 0 ? (
          <EmptyState title={show === 'paid' ? 'No fully paid bookings in this period' : show === 'pending' ? 'No pending balance in this period' : 'No bookings in this period'} />
        ) : (
          <>
            <div className="px-4 py-2">
              <SimpleTable head={['Customer', 'Product / unit', 'Total price', 'Paid', 'Balance', 'Status', 'Payment & Invoice']}
                rows={list.data!.data.map((b: any) => [
                  <div key="c"><Link href={`/leads/${b.leadId}`} className="font-medium text-accent hover:underline">{fullName(b)}</Link><div className="text-xs text-muted">{shortDate(b.bookingDate)}</div></div>,
                  <div key="u">{b.unitNo}<div className="text-xs text-muted">{b.productName ?? '—'}</div></div>,
                  <span key="t" className="whitespace-nowrap">{money(b.totalPrice)}</span>,
                  <span key="p" className="whitespace-nowrap text-ok">{money(b.paid)}</span>,
                  <strong key="b" className={`whitespace-nowrap ${b.balance > 0 ? 'text-warn' : 'text-ok'}`}>{money(b.balance)}</strong>,
                  b.status !== 'booked' ? <Badge key="s" tone="danger">Cancelled</Badge> : b.balance <= 0 ? <Badge key="s" tone="ok">Fully paid</Badge> : <Badge key="s" tone="warn">Part paid</Badge>,
                  <button key="a" className="btn-secondary whitespace-nowrap py-1" onClick={() => setPay(b.id)}>{b.status === 'booked' && b.balance > 0 ? 'Payment & invoice' : 'Invoices'}</button>,
                ])} />
            </div>
            <Pagination page={list.data!.meta.page} limit={PAGE_SIZE} total={list.data!.meta.total} onPage={setPage} />
          </>
        )}
      </Card>
      <PaymentDialog bookingId={pay} onClose={() => setPay(null)} />
    </div>
  );
}

export default function MoneyPage() {
  return <Suspense><Money /></Suspense>;
}
