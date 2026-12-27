'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Download, DatabaseBackup, FileSpreadsheet, Trash2 } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { exactTime } from '@/lib/format';
import { Badge, Button, Card, ConfirmModal, EmptyState, PageHeader, Skeleton } from '@/components/ui';

interface Backup {
  name: string; kind: 'manual' | 'auto'; createdAt: string; createdBy: string | null; size: number; files: number;
  counts: Record<string, number>;
}

interface EnquiryBackup { name: string; kind: 'manual' | 'auto'; createdAt: string; createdBy: string | null; size: number; count: number }

const size = (b: number) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

export default function BackupPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['backups'], queryFn: () => api.get('/backups') });
  const [del, setDel] = useState<Backup | null>(null);
  const [busy, setBusy] = useState('');

  const create = useMutation({
    mutationFn: () => api.post('/backups'),
    onSuccess: () => { toast.success('Backup saved'); qc.invalidateQueries({ queryKey: ['backups'] }); },
    onError: (e) => toast.error((e as ApiError).message),
  });
  const remove = useMutation({
    mutationFn: (name: string) => api.del(`/backups/${name}`),
    onSuccess: () => { toast.success('Backup deleted'); setDel(null); qc.invalidateQueries({ queryKey: ['backups'] }); },
    onError: (e) => toast.error((e as ApiError).message),
  });
  const download = async (b: Backup) => {
    setBusy(b.name);
    try { await api.download('GET', `/backups/${b.name}/download`, undefined, b.name); } catch (e) { toast.error((e as ApiError).message); } finally { setBusy(''); }
  };

  const downloadEnquiries = async () => {
    setBusy('enquiries');
    try { await api.download('GET', '/backups/export/enquiries', undefined, 'enquiries.xlsx'); } catch (e) { toast.error((e as ApiError).message); } finally { setBusy(''); }
  };

  // Enquiries (Excel) backups
  const eq = useQuery({ queryKey: ['enquiry-backups'], queryFn: () => api.get('/enquiry-backups') });
  const [delEnq, setDelEnq] = useState<EnquiryBackup | null>(null);
  const createEnq = useMutation({
    mutationFn: () => api.post('/enquiry-backups'),
    onSuccess: () => { toast.success('Enquiries backup saved'); qc.invalidateQueries({ queryKey: ['enquiry-backups'] }); },
    onError: (e) => toast.error((e as ApiError).message),
  });
  const removeEnq = useMutation({
    mutationFn: (name: string) => api.del(`/enquiry-backups/${name}`),
    onSuccess: () => { toast.success('Backup deleted'); setDelEnq(null); qc.invalidateQueries({ queryKey: ['enquiry-backups'] }); },
    onError: (e) => toast.error((e as ApiError).message),
  });
  const downloadEnqBackup = async (b: EnquiryBackup) => {
    setBusy(b.name);
    try { await api.download('GET', `/enquiry-backups/${b.name}/download`, undefined, b.name); } catch (e) { toast.error((e as ApiError).message); } finally { setBusy(''); }
  };
  const enqRows: EnquiryBackup[] = eq.data?.data ?? [];

  const rows: Backup[] = q.data?.data ?? [];
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader title="Database backup" subtitle="A full copy of all your data: leads, website enquiries, bookings, payments, users and settings, plus uploaded photos and files." />

      <Card title="Enquiries data (Excel)">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="max-w-2xl text-sm text-muted">
            All website enquiries received so far{q.data?.meta ? <> (<strong className="text-fg">{q.data.meta.enquiries}</strong> in total)</> : null}, in one Excel sheet:
            name, email, phone, project, message, how they know us, source, status and date and time. “Download Excel” gives you a fresh sheet now; “Take backup now” also keeps a copy in the table below (automatic every 24 hours). This is separate from the full backup.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button className="btn-secondary" loading={busy === 'enquiries'} onClick={downloadEnquiries}><FileSpreadsheet className="h-4 w-4" /> Download Excel</Button>
            <Button className="btn-primary" loading={createEnq.isPending} onClick={() => createEnq.mutate()}><DatabaseBackup className="h-4 w-4" /> Take backup now</Button>
          </div>
        </div>

        <h3 className="mb-2 mt-5 text-sm font-semibold">Saved enquiry backups</h3>
        {eq.isLoading ? <Skeleton className="h-16" /> : enqRows.length === 0 ? (
          <EmptyState title="No enquiry backup yet" hint="Press “Take backup now” above. The Excel file is saved on this computer." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs uppercase text-muted">
                <th className="py-1.5 pr-3">Date and time</th><th className="pr-3">Type</th><th className="pr-3">Enquiries</th><th className="pr-3">Size</th><th />
              </tr></thead>
              <tbody>
                {enqRows.map((b) => (
                  <tr key={b.name} className="border-t border-line">
                    <td className="py-2 pr-3"><div className="font-medium">{exactTime(b.createdAt)}</div>{b.createdBy && <div className="text-xs text-muted">by {b.createdBy}</div>}</td>
                    <td className="pr-3">{b.kind === 'auto' ? <Badge tone="info">Automatic</Badge> : <Badge tone="neutral">Manual</Badge>}</td>
                    <td className="pr-3">{b.count}</td>
                    <td className="pr-3 whitespace-nowrap">{size(b.size)}</td>
                    <td className="whitespace-nowrap py-2 text-right">
                      <Button className="btn-secondary py-1" loading={busy === b.name} onClick={() => downloadEnqBackup(b)}><Download className="h-4 w-4" /> Download</Button>
                      <button className="btn-ghost py-1 text-danger" onClick={() => setDelEnq(b)} aria-label={`Delete enquiry backup ${exactTime(b.createdAt)}`}><Trash2 className="h-4 w-4" /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Full database backup"
        actions={<Button className="btn-primary" loading={create.isPending} onClick={() => create.mutate()}><DatabaseBackup className="h-4 w-4" /> Take backup now</Button>}>
        {q.isLoading ? <Skeleton className="h-24" /> : rows.length === 0 ? (
          <EmptyState title="No backup yet" hint="Press “Take backup now”. It takes a few seconds." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs uppercase text-muted">
                <th className="py-1.5 pr-3">Date and time</th><th className="pr-3">Type</th><th className="pr-3">Leads</th><th className="pr-3">Enquiries</th><th className="pr-3">Bookings</th><th className="pr-3">Files</th><th className="pr-3">Size</th><th />
              </tr></thead>
              <tbody>
                {rows.map((b) => (
                  <tr key={b.name} className="border-t border-line">
                    <td className="py-2 pr-3"><div className="font-medium">{exactTime(b.createdAt)}</div>{b.createdBy && <div className="text-xs text-muted">by {b.createdBy}</div>}</td>
                    <td className="pr-3">{b.kind === 'auto' ? <Badge tone="info">Automatic</Badge> : <Badge tone="neutral">Manual</Badge>}</td>
                    <td className="pr-3">{b.counts.leads ?? '—'}</td>
                    <td className="pr-3">{b.counts.enquiries ?? '—'}</td>
                    <td className="pr-3">{b.counts.bookings ?? '—'}</td>
                    <td className="pr-3">{b.files}</td>
                    <td className="pr-3 whitespace-nowrap">{size(b.size)}</td>
                    <td className="whitespace-nowrap py-2 text-right">
                      <Button className="btn-secondary py-1" loading={busy === b.name} onClick={() => download(b)}><Download className="h-4 w-4" /> Download</Button>
                      <button className="btn-ghost py-1 text-danger" onClick={() => setDel(b)} aria-label={`Delete backup ${exactTime(b.createdAt)}`}><Trash2 className="h-4 w-4" /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Good to know">
        <ul className="list-disc space-y-1.5 pl-5 text-sm">
          <li><strong>Automatic:</strong> a backup is taken by itself every 24 hours while the CRM is running. The newest 30 automatic backups are kept. Manual backups are never deleted by the system.</li>
          <li><strong>Saved on this computer</strong> in the folder <code className="rounded bg-subtle px-1 py-0.5 text-xs">{q.data?.meta?.folder ?? 'Backups'}</code>. Use <em>Download</em> and keep a copy on a pen drive or Google Drive, in case this computer fails.</li>
          <li><strong>Private:</strong> a backup contains all customer details. Only Admin and Super Admin can see this page. Do not share the files.</li>
          <li><strong>To restore</strong> a backup, ask your developer. It replaces the current data, so it is done carefully, with a safety copy first.</li>
        </ul>
      </Card>

      <ConfirmModal open={!!del} onClose={() => setDel(null)} danger confirmLabel="Delete" title="Delete this backup?" loading={remove.isPending} onConfirm={() => del && remove.mutate(del.name)}
        message={del ? `The backup from ${exactTime(del.createdAt)} will be deleted from this computer. Make sure you have another copy if you need it.` : ''} />
      <ConfirmModal open={!!delEnq} onClose={() => setDelEnq(null)} danger confirmLabel="Delete" title="Delete this enquiries backup?" loading={removeEnq.isPending} onConfirm={() => delEnq && removeEnq.mutate(delEnq.name)}
        message={delEnq ? `The enquiries backup from ${exactTime(delEnq.createdAt)} will be deleted from this computer. Make sure you have another copy if you need it.` : ''} />
    </div>
  );
}
