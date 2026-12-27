'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Eye, Plus } from 'lucide-react';
import { EmailPreview } from '@/components/EmailPreview';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useServices } from '@/lib/hooks';
import { Badge, Button, ConfirmModal, EmptyState, ErrorState, Field, Modal, PageHeader, Card, Skeleton } from '@/components/ui';

export default function Templates() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const services = useServices();
  const list = useQuery({ queryKey: ['templates-admin'], queryFn: () => api.get('/email-templates').then((r) => r.data as any[]) });
  const [edit, setEdit] = useState<any | null>(null);
  const [del, setDel] = useState<any>(null);
  const blank = { tplKey: '', name: '', category: 'general', subject: '', bodyHtml: '<p>Hi {{first_name}},</p>\n<p></p>\n<p>Regards,<br>{{owner_name}}</p>', serviceId: '', isActive: true };
  const [f, setF] = useState<any>(blank);
  const preview = useQuery({ queryKey: ['tpl-live-preview', edit?.id], enabled: !!edit?.id, queryFn: () => api.post(`/email-templates/${edit.id}/preview`, {}).then((r) => r.data) });

  const save = useMutation({
    mutationFn: () => { const body = { ...f, serviceId: f.serviceId ? Number(f.serviceId) : null }; return edit?.id ? api.patch(`/email-templates/${edit.id}`, body) : api.post('/email-templates', body); },
    onSuccess: () => { toast.success('Template saved'); qc.invalidateQueries(); setEdit(null); },
    onError: (e) => toast.error((e as ApiError).fieldErrors.tplKey ?? (e as ApiError).message),
  });
  const remove = useMutation({ mutationFn: () => api.del(`/email-templates/${del.id}`), onSuccess: () => { toast.success('Template deleted'); qc.invalidateQueries(); setDel(null); } });
  const manage = can('templates:manage');
  // Preview popup: the saved template filled with demo data
  const [show, setShow] = useState<any>(null);
  const demo = useQuery({ queryKey: ['tpl-popup-preview', show?.id], enabled: !!show, queryFn: () => api.post(`/email-templates/${show.id}/preview`, {}).then((r) => r.data) });
  const open = (t?: any) => { setEdit(t ?? {}); setF(t ? { tplKey: t.tplKey, name: t.name, category: t.category ?? 'general', subject: t.subject, bodyHtml: t.bodyHtml, serviceId: t.serviceId ?? '', isActive: !!t.isActive } : blank); };

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title="Email templates" subtitle="Variables: {{first_name}} {{name}} {{project}} {{company_name}} {{owner_name}} {{unsubscribe_link}}.The template with key “enquiry_ack” is the automatic reply to website enquiries; add one for a specific project to override it."
        actions={manage && <button className="btn-primary" onClick={() => open()}><Plus className="h-4 w-4" /> New template</button>} />
      {list.data?.length === 0 ? <Card><EmptyState title="No templates" /></Card> : (
        <div className="grid gap-3 md:grid-cols-2">
          {list.data?.map((t) => (
            <Card key={t.id}>
              <div className="flex items-start justify-between gap-2">
                <div><div className="font-medium">{t.name}</div><div className="text-xs text-muted">key: {t.tplKey}{t.serviceName ? ` · project: ${t.serviceName}` : ''}</div></div>
                <span className="flex gap-1">{t.category === 'campaign' && <Badge tone="accent">Campaign</Badge>}<Badge tone={t.isActive ? 'ok' : 'neutral'}>{t.isActive ? 'Active' : 'Inactive'}</Badge></span>
              </div>
              <p className="mt-2 truncate text-sm">{t.subject}</p>
              <div className="mt-3 flex gap-2">
                <button className="btn-secondary py-1" onClick={() => setShow(t)}><Eye className="h-4 w-4" /> Preview</button>
                {manage && <><button className="btn-secondary py-1" onClick={() => open(t)}>Edit</button><button className="btn-ghost py-1 text-danger" onClick={() => setDel(t)}>Delete</button></>}
              </div>
            </Card>
          ))}
        </div>
      )}
      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? 'Edit template' : 'New template'} wide
        footer={<><button className="btn-secondary" onClick={() => setEdit(null)}>Cancel</button><Button className="btn-primary" loading={save.isPending} disabled={!f.name || !f.tplKey || !f.subject || !f.bodyHtml} onClick={() => save.mutate()}>Save</Button></>}>
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Name" required><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
            <Field label="Used for"><select className="input" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}><option value="general">Emails to a single lead</option><option value="campaign">Email campaigns (bulk)</option><option value="system">Automatic system emails</option></select></Field>
            <Field label="Key" required hint="e.g. enquiry_ack"><input className="input" value={f.tplKey} onChange={(e) => setF({ ...f, tplKey: e.target.value })} /></Field>
            <Field label="Project (optional)"><select className="input" value={f.serviceId} onChange={(e) => setF({ ...f, serviceId: e.target.value })}><option value="">Generic</option>{services.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
            <label className="mt-6 flex items-center gap-2"><input type="checkbox" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Active</label>
          </div>
          <Field label="Subject" required><input className="input" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /></Field>
          <Field label="Body (HTML)" required><textarea className="input min-h-[160px] font-mono text-xs" value={f.bodyHtml} onChange={(e) => setF({ ...f, bodyHtml: e.target.value })} /></Field>
          {edit?.id && preview.data && <div><div className="mb-1 text-xs font-semibold uppercase text-muted">Preview of saved version</div><EmailPreview html={preview.data.bodyHtml} height={300} /></div>}
        </div>
      </Modal>
      <Modal open={!!show} onClose={() => setShow(null)} title={`Preview: ${show?.name ?? ''}`} wide
        footer={<button className="btn-secondary" onClick={() => setShow(null)}>Close</button>}>
        {demo.isLoading && <Skeleton className="h-64" />}
        {demo.error && <ErrorState error={demo.error} retry={() => demo.refetch()} />}
        {demo.data && (
          <div className="space-y-2">
            <EmailPreview subject={demo.data.subject} html={demo.data.bodyHtml} height={340} />
            <p className="text-xs text-muted">Demo only: names are sample values. Nothing is sent.</p>
          </div>
        )}
      </Modal>
      <ConfirmModal open={!!del} onClose={() => setDel(null)} title="Delete template?" danger confirmLabel="Delete" loading={remove.isPending} onConfirm={() => remove.mutate()} message={`“${del?.name}” will no longer be used.`} />
    </div>
  );
}
