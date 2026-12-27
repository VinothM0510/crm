'use client';

import { Suspense } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { api } from '@/lib/api';
import { useUrlState } from '@/lib/urlstate';
import { DataTable, Column } from '@/components/DataTable';
import { Badge, PageHeader, RelTime } from '@/components/ui';

const TONE: Record<string, 'neutral' | 'info' | 'ok' | 'danger'> = { draft: 'neutral', sending: 'info', sent: 'ok', cancelled: 'danger' };

function Campaigns() {
  const router = useRouter();
  const u = useUrlState();
  const params = { page: Number(u.get('page') || 1), limit: 25 };
  const list = useQuery({ queryKey: ['campaigns', params], queryFn: () => api.get('/campaigns', params), refetchInterval: 8000 });
  const columns: Column<any>[] = [
    { key: 'name', header: 'Campaign', cell: (c) => <div><Link href={`/communication/campaigns/${c.id}`} className="font-medium text-accent hover:underline">{c.name}</Link><div className="max-w-sm truncate text-xs text-muted">{c.subject}</div></div> },
    { key: 'status', header: 'Status', cell: (c) => <Badge tone={TONE[c.status]}>{c.status}</Badge> },
    { key: 'recipients', header: 'Recipients', cell: (c) => c.status === 'draft' ? <span className="text-muted">—</span> : <span>{c.totalRecipients}</span> },
    { key: 'sent', header: 'Sent', cell: (c) => c.status === 'draft' ? '—' : `${c.sentCount} / ${c.totalRecipients}` },
    { key: 'skipped', header: 'Skipped', cell: (c) => c.skippedCount || '—' },
    { key: 'by', header: 'Created by', cell: (c) => <span className="text-xs">{c.createdByName ?? '—'}</span> },
    { key: 'at', header: 'Created', cell: (c) => <RelTime date={c.createdAt} className="text-xs text-muted" /> },
  ];
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Email campaigns" subtitle="Send a marketing email to a group of leads — for example every Digital Marketing lead of one project."
        actions={<Link href="/communication/campaigns/new" className="btn-primary"><Plus className="h-4 w-4" /> New campaign</Link>} />
      <DataTable columns={columns} rows={list.data?.data} loading={list.isLoading} error={list.error} rowKey={(c) => c.id} onRowClick={(c) => router.push(`/communication/campaigns/${c.id}`)}
        meta={list.data?.meta} onPage={(p) => u.set({ page: p }, true)} empty={{ title: 'No campaigns yet', hint: 'Create one: choose who gets it, pick a template, check the preview and send.', action: <Link href="/communication/campaigns/new" className="btn-primary">New campaign</Link> }} />
    </div>
  );
}

export default function CampaignsPage() {
  return <Suspense><Campaigns /></Suspense>;
}
