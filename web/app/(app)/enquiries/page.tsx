'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useUrlState } from '@/lib/urlstate';
import { useServices } from '@/lib/hooks';
import { exactTime } from '@/lib/format';
import { DataTable, Column } from '@/components/DataTable';
import { Badge, Button, Modal, PageHeader, RelTime, Tabs, useDebounced } from '@/components/ui';

const TONE: Record<string, 'ok' | 'danger' | 'warn' | 'neutral'> = { processed: 'ok', failed: 'danger', received: 'warn', spam: 'neutral' };

function Enquiries() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const u = useUrlState();
  const status = u.get('status') || 'all';
  const [search, setSearch] = useState(u.get('q'));
  const dq = useDebounced(search);
  useEffect(() => { if (dq !== u.get('q')) u.set({ q: dq }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [dq]);
  const [open, setOpen] = useState<number | null>(null);
  const page = Number(u.get('page') || 1);
  const products = useServices();
  const serviceId = u.get('serviceId');
  const params = { status: status === 'all' ? undefined : status, serviceId, q: u.get('q'), page, sort: u.get('sort') || '-created_at', limit: 25 };
  const list = useQuery({ queryKey: ['enquiries', params], queryFn: () => api.get('/enquiries', params), placeholderData: (p) => p });
  const detail = useQuery({ queryKey: ['enquiry', open], enabled: open !== null, queryFn: () => api.get(`/enquiries/${open}`).then((r) => r.data) });
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: any }) => api.post(path, body ?? {}),
    onSuccess: () => { toast.success('Done'); qc.invalidateQueries(); setOpen(null); },
    onError: (e) => toast.error((e as ApiError).message),
  });

  const columns: Column<any>[] = [
    { key: 'who', header: 'From', sort: 'name', cell: (e) => <div><div className="font-medium">{e.name ?? '—'}</div><div className="text-xs text-muted">{e.email} {e.phoneRaw && `· ${e.phoneRaw}`}</div></div> },
    { key: 'product', header: 'Product', cell: (e) => <span className="text-xs font-medium">{e.serviceName ?? '—'}</span> },
    { key: 'msg', header: 'Message', cell: (e) => <div className="max-w-xs truncate text-muted" title={e.message}>{e.message ?? '—'}</div> },
    { key: 'form', header: 'Form / source', cell: (e) => <div className="text-xs"><div>{e.formName}</div><div className="text-muted">{e.sourceName}{e.utmCampaign ? ` · ${e.utmCampaign}` : ''}</div></div> },
    { key: 'status', header: 'Status', sort: 'status', cell: (e) => <div className="flex flex-col items-start gap-1"><Badge tone={TONE[e.status]}>{e.status}</Badge>{e.isRepeat ? <Badge tone="info">Repeat</Badge> : null}</div> },
    { key: 'lead', header: 'Lead', cell: (e) => e.leadId ? <Link href={`/leads/${e.leadId}`} className="text-accent hover:underline">#{e.leadId}</Link> : <span className="text-muted">—</span> },
    { key: 'at', header: 'Received', sort: 'created_at', cell: (e) => <RelTime date={e.createdAt} className="text-xs text-muted" /> },
  ];
  const d = detail.data;

  return (
    <div className="mx-auto max-w-[1300px]">
      <PageHeader title="Enquiries" subtitle="Every raw website submission, including repeats and spam. Nothing is lost even if a later step fails." />
      <Tabs value={status} onChange={(s) => u.set({ status: s === 'all' ? null : s })} tabs={[{ id: 'all', label: 'Inbox' }, { id: 'failed', label: 'Failed' }, { id: 'received', label: 'Waiting' }, { id: 'processed', label: 'Processed' }, { id: 'spam', label: 'Spam & blocked' }]} />
      <div className="my-3 flex flex-wrap gap-2">
        <input className="input max-w-sm" placeholder="Search enquiries…" aria-label="Search enquiries" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="input w-auto" aria-label="Product" value={serviceId} onChange={(e) => u.set({ serviceId: e.target.value })}>
          <option value="">All products</option>{products.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </div>
      <DataTable columns={columns} rows={list.data?.data} loading={list.isLoading} error={list.error} retry={() => list.refetch()} rowKey={(e) => e.id} onRowClick={(e) => setOpen(e.id)}
        sort={params.sort} onSort={(s) => u.set({ sort: s })} meta={list.data?.meta} onPage={(p) => u.set({ page: p }, true)}
        empty={{ title: 'No enquiries', hint: status === 'spam' ? 'Spam caught by the honeypot and filters lands here.' : 'Submissions from your website forms appear here.' }} />

      <Modal open={open !== null} onClose={() => setOpen(null)} title="Enquiry" wide
        footer={d && <>
          {can('enquiries:manage') && d.status === 'failed' && <Button className="btn-primary" loading={act.isPending} onClick={() => act.mutate({ path: `/enquiries/${d.id}/retry` })}>Retry processing</Button>}
          {can('enquiries:manage') && d.status !== 'spam' && <button className="btn-secondary" onClick={() => act.mutate({ path: `/enquiries/${d.id}/spam`, body: { block: false } })}>Mark spam</button>}
          {can('enquiries:manage') && d.email && d.status !== 'spam' && <button className="btn-danger" onClick={() => act.mutate({ path: `/enquiries/${d.id}/spam`, body: { block: true } })}>Spam & block sender</button>}
        </>}>
        {d && (
          <div className="space-y-3 text-sm">
            <div className="flex items-center gap-2"><Badge tone={TONE[d.status]}>{d.status}</Badge><span className="text-muted">{exactTime(d.createdAt)}</span>{d.leadId && <Link className="text-accent underline" href={`/leads/${d.leadId}`}>Lead #{d.leadId}</Link>}</div>
            {d.processingError && <p className="rounded bg-danger-soft p-2 text-danger">Processing error: {d.processingError}</p>}
            {d.spamReason && <p className="rounded bg-subtle p-2">Spam signals: {d.spamReason}</p>}
            <dl className="grid grid-cols-[130px_1fr] gap-x-3 gap-y-1">
              {([['Name', d.name], ['Email', d.email], ['Phone', d.phoneRaw], ['Company', d.company], ['Job title', d.jobTitle], ['Location', [d.city, d.country].filter(Boolean).join(', ')], ['Project', d.serviceName], ['Budget', d.budgetRange], ['Timeline', d.timeline], ['Heard from', d.heardFrom], ['Page', d.pageUrl], ['Landing page', d.landingPage], ['Referrer', d.referrer], ['Campaign', [d.utmSource, d.utmMedium, d.utmCampaign].filter(Boolean).join(' / ')], ['Device', d.deviceType], ['IP (truncated)', d.ip], ['Consent', d.consentGiven ? `Given ${exactTime(d.consentAt)} (policy ${d.consentPolicyVersion})` : 'Not given']] as Array<[string, string]>).filter(([, v]) => v).map(([k, v]) => <div key={k} className="contents"><dt className="text-muted">{k}</dt><dd className="break-words">{v}</dd></div>)}
            </dl>
            {d.message && <div><div className="mb-1 text-xs font-semibold uppercase text-muted">Message</div><p className="whitespace-pre-wrap rounded bg-subtle p-3">{d.message}</p></div>}
            <details><summary className="cursor-pointer text-xs text-muted">Raw payload</summary><pre className="mt-1 max-h-60 overflow-auto rounded bg-subtle p-2 text-xs">{JSON.stringify(d.rawPayload, null, 2)}</pre></details>
          </div>
        )}
      </Modal>
    </div>
  );
}

export default function EnquiriesPage() {
  return <Suspense><Enquiries /></Suspense>;
}
