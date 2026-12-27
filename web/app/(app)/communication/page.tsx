'use client';

import { Suspense, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useUrlState } from '@/lib/urlstate';
import { exactTime } from '@/lib/format';
import { DataTable, Column } from '@/components/DataTable';
import { Badge, Modal, PageHeader, RelTime, Tabs } from '@/components/ui';
import Link from 'next/link';
import { EmailPreview } from '@/components/EmailPreview';

function EmailLog() {
  const u = useUrlState();
  const status = u.get('status') || 'all';
  const [open, setOpen] = useState<number | null>(null);
  const params = { status: status === 'all' ? undefined : status, page: Number(u.get('page') || 1), limit: 25 };
  const list = useQuery({ queryKey: ['email-log', params], queryFn: () => api.get('/email-logs', params), placeholderData: (p) => p });
  const detail = useQuery({ queryKey: ['email-log-item', open], enabled: open !== null, queryFn: () => api.get(`/email-logs/${open}`).then((r) => r.data) });
  const columns: Column<any>[] = [
    { key: 'to', header: 'To', cell: (e) => <span className="text-sm">{e.toEmail}</span> },
    { key: 'subject', header: 'Subject', cell: (e) => <span className="block max-w-sm truncate">{e.subject}</span> },
    { key: 'kind', header: 'Type', cell: (e) => <span className="text-xs text-muted">{e.kind ?? '—'}</span> },
    { key: 'related', header: 'Record', cell: (e) => e.entityType === 'lead' ? <Link href={`/leads/${e.entityId}`} className="text-accent hover:underline">Lead #{e.entityId}</Link> : <span className="text-muted">—</span> },
    { key: 'status', header: 'Delivery', cell: (e) => <Badge tone={e.status === 'sent' ? 'ok' : e.status === 'failed' ? 'danger' : 'warn'}>{e.status === 'logged' ? 'Not delivered (test mode)' : e.status}</Badge> },
    { key: 'by', header: 'Sent by', cell: (e) => <span className="text-xs">{e.sentByName ?? 'System'}</span> },
    { key: 'at', header: 'When', cell: (e) => <RelTime date={e.createdAt} className="text-xs text-muted" /> },
  ];
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Email log" subtitle="Every email the CRM sends, with delivery status. Failed sends are retried automatically." />
      {list.data?.data.some((e: any) => e.status === 'logged') && (
        <div role="alert" className="mb-3 rounded-md border border-warn/40 bg-warn-soft p-3 text-sm text-warn">
          <strong>Emails are in test mode.</strong> The CRM recorded these emails but did not send them, so recipients will not receive anything.
          To send real email, set <code>EMAIL_TRANSPORT=smtp</code> and the <code>SMTP_*</code> values in <code>api/.env</code> and restart the API (see the README, “Send real emails”).
        </div>
      )}
      <Tabs value={status} onChange={(s) => u.set({ status: s === 'all' ? null : s })} tabs={[{ id: 'all', label: 'All' }, { id: 'sent', label: 'Delivered' }, { id: 'logged', label: 'Test mode' }, { id: 'queued', label: 'Queued' }, { id: 'failed', label: 'Failed' }]} />
      <div className="mt-3">
        <DataTable columns={columns} rows={list.data?.data} loading={list.isLoading} error={list.error} retry={() => list.refetch()} rowKey={(e) => e.id} onRowClick={(e) => setOpen(e.id)} meta={list.data?.meta} onPage={(p) => u.set({ page: p }, true)} empty={{ title: 'No emails yet' }} />
      </div>
      <Modal open={open !== null} onClose={() => setOpen(null)} title="Email" wide>
        {detail.data && (
          <div className="space-y-2 text-sm">
            <div><span className="text-muted">To:</span> {detail.data.toEmail}</div>
            <div><span className="text-muted">Subject:</span> <strong>{detail.data.subject}</strong></div>
            <div className="flex items-center gap-2"><Badge tone={detail.data.status === 'sent' ? 'ok' : detail.data.status === 'failed' ? 'danger' : 'warn'}>{detail.data.status === 'logged' ? 'Not delivered (test mode)' : detail.data.status}</Badge><span className="text-muted">{exactTime(detail.data.sentAt ?? detail.data.createdAt)}</span></div>
            {detail.data.error && <p className="rounded bg-danger-soft p-2 text-danger">{detail.data.error}</p>}
            <EmailPreview html={detail.data.bodyHtml ?? ''} height={360} />
          </div>
        )}
      </Modal>
    </div>
  );
}

export default function EmailLogPage() {
  return <Suspense><EmailLog /></Suspense>;
}
