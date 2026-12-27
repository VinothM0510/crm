'use client';

import { use, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Send, Ban, Trash2, AlertTriangle } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { fullName } from '@/lib/format';
import { Badge, Button, Card, ConfirmModal, ErrorState, Field, Modal, PageHeader, Skeleton, Stat } from '@/components/ui';
import { AudiencePicker } from '@/components/CampaignAudience';
import { EmailPreview } from '@/components/EmailPreview';
import { DataTable, Column } from '@/components/DataTable';

const TONE: Record<string, 'neutral' | 'info' | 'ok' | 'danger'> = { draft: 'neutral', sending: 'info', sent: 'ok', cancelled: 'danger' };

export default function CampaignDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const [test, setTest] = useState(false);
  const [testTo, setTestTo] = useState('');
  const [del, setDel] = useState(false);
  const [page, setPage] = useState(1);

  const q = useQuery({ queryKey: ['campaign', id], queryFn: () => api.get(`/campaigns/${id}`).then((r) => r.data), refetchInterval: (query) => (query.state.data?.status === 'sending' ? 3000 : false) });
  const c = q.data;
  const filters = c?.filters ?? {};
  const audience = useQuery({
    queryKey: ['campaign-audience-detail', id, c?.status, filters],
    enabled: !!c && c.status === 'draft',
    queryFn: () => api.post('/campaigns/preview', { filters, subject: c.subject, bodyHtml: c.bodyHtml }).then((r) => r.data),
  });
  const recipients = useQuery({ queryKey: ['campaign-recipients', id, page, c?.sentCount], enabled: !!c && c.status !== 'draft', queryFn: () => api.get(`/campaigns/${id}/recipients`, { page, limit: 20 }) });

  const refresh = () => qc.invalidateQueries();
  const sendTest = useMutation({ mutationFn: () => api.post(`/campaigns/${id}/test`, { to: testTo }), onSuccess: () => { toast.success(`Test email queued to ${testTo}`); setTest(false); refresh(); }, onError: (e) => toast.error((e as ApiError).message) });
  const send = useMutation({
    mutationFn: () => api.post(`/campaigns/${id}/send`, { confirmRecipients: audience.data.audience.eligible }),
    onSuccess: () => { toast.success('Campaign is sending in the background'); setConfirm(false); refresh(); },
    onError: (e) => { toast.error((e as ApiError).message); setConfirm(false); refresh(); },
  });
  const cancel = useMutation({ mutationFn: () => api.post(`/campaigns/${id}/cancel`), onSuccess: () => { toast.success('Campaign cancelled'); refresh(); }, onError: (e) => toast.error((e as ApiError).message) });
  const remove = useMutation({ mutationFn: () => api.del(`/campaigns/${id}`), onSuccess: () => { toast.success('Deleted'); router.replace('/communication/campaigns'); }, onError: (e) => toast.error((e as ApiError).message) });

  if (q.isLoading) return <Skeleton className="h-64" />;
  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const a = audience.data?.audience;
  const delivery = c.delivery ?? {};
  const testMode = (delivery.logged ?? 0) > 0;

  const columns: Column<any>[] = [
    { key: 'name', header: 'Recipient', cell: (r) => <div><div className="font-medium">{fullName(r)}</div><div className="text-xs text-muted">{r.email}</div></div> },
    { key: 'status', header: 'Queued', cell: (r) => <Badge tone={r.status === 'sent' ? 'ok' : r.status === 'failed' ? 'danger' : 'neutral'}>{r.status}</Badge> },
    { key: 'delivery', header: 'Delivery', cell: (r) => r.deliveryStatus ? <Badge tone={r.deliveryStatus === 'sent' ? 'ok' : r.deliveryStatus === 'failed' ? 'danger' : 'warn'}>{r.deliveryStatus === 'logged' ? 'Not delivered (test mode)' : r.deliveryStatus}</Badge> : <span className="text-muted">—</span> },
    { key: 'lead', header: 'Lead', cell: (r) => r.leadId ? <Link href={`/leads/${r.leadId}`} className="text-accent hover:underline">#{r.leadId}</Link> : '—' },
    { key: 'err', header: 'Note', cell: (r) => <span className="text-xs text-muted">{r.error ?? ''}</span> },
  ];

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader breadcrumb={<><Link href="/communication/campaigns" className="hover:underline">Email campaigns</Link> / {c.name}</>}
        title={<span className="flex items-center gap-2">{c.name} <Badge tone={TONE[c.status]}>{c.status}</Badge></span>} subtitle={`Subject: ${c.subject}`}
        actions={<>
          {c.status === 'draft' && <button className="btn-secondary" onClick={() => setTest(true)}>Send test email</button>}
          {c.status === 'draft' && <Button className="btn-primary" disabled={!a || a.eligible === 0} onClick={() => setConfirm(true)}><Send className="h-4 w-4" /> Send to {a?.eligible ?? '…'} people</Button>}
          {c.status === 'sending' && <button className="btn-danger" onClick={() => cancel.mutate()}><Ban className="h-4 w-4" /> Stop sending</button>}
          {c.status !== 'sending' && <button className="btn-ghost text-danger" onClick={() => setDel(true)} aria-label="Delete campaign"><Trash2 className="h-4 w-4" /></button>}
        </>} />

      {testMode && (
        <div role="alert" className="flex gap-2 rounded-md border border-warn/40 bg-warn-soft p-3 text-sm text-warn">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>These emails were recorded but <strong>not delivered</strong>, because email is in test mode on this server. Set up SMTP in <code>api/.env</code> (see README, “Send real emails”) and run the campaign again for real delivery.</span>
        </div>
      )}

      {c.status !== 'draft' && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Recipients" value={c.totalRecipients} />
          <Stat label="Emails queued / sent" value={c.sentCount} tone="ok" sub={c.status === 'sending' ? 'sending in batches…' : undefined} />
          <Stat label="Skipped" value={c.skippedCount} sub="unsubscribed or no email" />
          <Stat label="Failed" value={(c.failedCount ?? 0) + (delivery.failed ?? 0)} tone={(c.failedCount ?? 0) + (delivery.failed ?? 0) ? 'danger' : undefined} />
        </div>
      )}

      <Card title="Audience"><AudiencePicker filters={filters} readOnly /></Card>
      <Card title="The email"><EmailPreview subject={c.subject} html={c.bodyHtml} height={320} /></Card>

      {c.status !== 'draft' && (
        <div><h2 className="mb-2 font-semibold">Recipients</h2>
          <DataTable columns={columns} rows={recipients.data?.data} loading={recipients.isLoading} rowKey={(r) => r.id} meta={recipients.data?.meta} onPage={setPage} empty={{ title: 'No recipients' }} /></div>
      )}

      <ConfirmModal open={confirm} onClose={() => setConfirm(false)} title={`Send to ${a?.eligible ?? 0} people?`} confirmLabel={`Yes, send to ${a?.eligible ?? 0}`} loading={send.isPending} onConfirm={() => send.mutate()}
        message={<div className="space-y-2"><p>This sends “<strong>{c.subject}</strong>” to <strong>{a?.eligible ?? 0} people</strong>. <strong>It cannot be recalled once sent.</strong></p><p className="text-muted">Everyone gets an unsubscribe link, and unsubscribed contacts are skipped. Emails go out in small batches.</p></div>} />
      <Modal open={test} onClose={() => setTest(false)} title="Send a test email" footer={<><button className="btn-secondary" onClick={() => setTest(false)}>Cancel</button><Button className="btn-primary" loading={sendTest.isPending} disabled={!/^\S+@\S+\.\S+$/.test(testTo)} onClick={() => sendTest.mutate()}>Send test</Button></>}>
        <Field label="Send the test to" hint="Use your own email to see how it looks. Nothing is sent to your leads."><input className="input" type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="you@example.com" /></Field>
      </Modal>
      <ConfirmModal open={del} onClose={() => setDel(false)} danger confirmLabel="Delete" title="Delete this campaign?" loading={remove.isPending} onConfirm={() => remove.mutate()} message="The campaign record is removed from the list. Emails already sent stay in the email log." />
    </div>
  );
}
