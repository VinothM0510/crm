'use client';

import { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Image as ImageIcon, StickyNote, Phone, Mail, RefreshCw, Sparkles, UserPlus, Flag, CalendarClock, Paperclip, MessageSquare, Pin, Trash2, Download, CheckCircle2, Upload, Handshake,
} from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';

import { dueState, exactTime, fromLocalInput, toLocalInput } from '@/lib/format';
import { Badge, Button, DueBadge, EmptyState, Field, Modal, RelTime, Skeleton, ConfirmModal } from './ui';
import { CompleteFollowUpDialog, FollowUpDialog } from './dialogs';
import { DateTimeField } from './DateTimeField';

/** Change the date/time of a pending follow-up in place; a Save button appears once it differs. */
function InlineReschedule({ dueAt, onSave, saving }: { dueAt: string; onSave: (iso: string) => void; saving: boolean }) {
  const original = toLocalInput(dueAt);
  const [v, setV] = useState(original);
  useEffect(() => setV(original), [original]);
  const changed = !!v && v !== original;
  return (
    <div className="flex flex-wrap items-center gap-1">
      <DateTimeField compact label="Reschedule" value={v} onChange={setV} />
      {changed && <Button className="btn-secondary py-1 text-xs" loading={saving} onClick={() => onSave(fromLocalInput(v))}>Save time</Button>}
    </div>
  );
}

type EntityType = 'lead' | 'contact' | 'company' | 'deal';

const errMsg = (e: unknown) => (e as ApiError)?.message ?? 'Something went wrong';

// =====================================================================================================
// Timeline: notes, status changes, emails, calls and system events in one place
// =====================================================================================================
const ICONS: Record<string, any> = {
  note_added: StickyNote, call_logged: Phone, meeting_logged: Phone, whatsapp_logged: MessageSquare, sms_logged: MessageSquare, email_logged: Mail,
  email_sent: Mail, ack_sent: Mail, status_changed: Flag, stage_changed: Flag, converted: Sparkles, became_customer: Sparkles, assigned: UserPlus,
  followup_scheduled: CalendarClock, followup_completed: CheckCircle2, followup_rescheduled: CalendarClock, file_attached: Paperclip, deal_won: Handshake,
  enquiry_received: Mail, enquiry_repeat: RefreshCw, lead_created: Sparkles,
};

const GROUPS: Record<string, { label: string; types: string[] }> = {
  all: { label: 'All', types: [] },
  notes: { label: 'Notes', types: ['note_added'] },
  calls: { label: 'Calls & meetings', types: ['call_logged', 'meeting_logged', 'whatsapp_logged', 'sms_logged', 'email_logged'] },
  emails: { label: 'Emails', types: ['email_sent', 'ack_sent', 'enquiry_received', 'enquiry_repeat'] },
  status: { label: 'Status', types: ['status_changed', 'stage_changed', 'converted', 'merged', 'merge_received'] },
  followups: { label: 'Follow-ups', types: ['followup_scheduled', 'followup_completed', 'followup_missed', 'followup_rescheduled'] },
};

export function Timeline({ entityType, entityId }: { entityType: EntityType; entityId: number }) {
  const [group, setGroup] = useState('all');
  const types = GROUPS[group].types;
  const q = useQuery({
    queryKey: ['timeline', entityType, entityId, group],
    queryFn: () => api.get('/activities', { entityType, entityId, type: types, limit: 100 }),
  });
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-1.5">
        {Object.entries(GROUPS).map(([k, g]) => (
          <button key={k} onClick={() => setGroup(k)} className={clsx('rounded-full px-2.5 py-1 text-xs', group === k ? 'bg-accent text-accent-fg' : 'bg-subtle text-muted hover:text-fg')}>{g.label}</button>
        ))}
      </div>
      {q.isLoading && <div className="space-y-3">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-10" />)}</div>}
      {q.data?.data.length === 0 && <EmptyState title="No activity yet" hint="Notes, calls, emails and status changes appear here." />}
      <ol className="relative space-y-4 border-l border-line pl-5">
        {q.data?.data.map((a: any) => {
          const Icon = ICONS[a.type] ?? Flag;
          return (
            <li key={a.id} className="relative">
              <span className="absolute -left-[31px] flex h-6 w-6 items-center justify-center rounded-full border border-line bg-surface text-muted"><Icon className="h-3 w-3" /></span>
              <div className="text-sm">{a.summary}</div>
              <div className="mt-0.5 text-xs text-muted">
                {a.actorName ?? 'System'} · <RelTime date={a.occurredAt} />
                {a.entityType !== entityType && <span className="ml-1">· via {a.entityType}</span>}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

// =====================================================================================================
export function NotesPanel({ entityType, entityId, canWrite }: { entityType: EntityType; entityId: number; canWrite: boolean }) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const [body, setBody] = useState('');
  const [del, setDel] = useState<any>(null);
  const q = useQuery({ queryKey: ['notes', entityType, entityId], queryFn: () => api.get('/notes', { entityType, entityId }).then((r) => r.data as any[]) });
  const refresh = () => { qc.invalidateQueries({ queryKey: ['notes'] }); qc.invalidateQueries({ queryKey: ['timeline'] }); };
  const add = useMutation({ mutationFn: () => api.post('/notes', { entityType, entityId, body }), onSuccess: () => { setBody(''); refresh(); toast.success('Note added'); }, onError: (e) => toast.error(errMsg(e)) });
  const pin = useMutation({ mutationFn: (n: any) => api.patch(`/notes/${n.id}`, { isPinned: !n.isPinned }), onSuccess: refresh });
  const rm = useMutation({ mutationFn: (n: any) => api.del(`/notes/${n.id}`), onSuccess: () => { setDel(null); refresh(); toast.success('Note deleted'); }, onError: (e) => toast.error(errMsg(e)) });

  return (
    <div className="space-y-3">
      {canWrite && (
        <div>
          <textarea className="input min-h-[80px]" placeholder="Write a note…  (Ctrl+Enter to save)" value={body} onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && body.trim()) add.mutate(); }} />
          <div className="mt-2 flex justify-end"><Button className="btn-primary" loading={add.isPending} disabled={!body.trim()} onClick={() => add.mutate()}>Add note</Button></div>
        </div>
      )}
      {q.data?.length === 0 && <EmptyState title="No notes yet" hint="Capture what was discussed so the whole team can pick up the thread." />}
      {q.data?.map((n) => (
        <article key={n.id} className={clsx('rounded-md border p-3', n.isPinned ? 'border-warn/40 bg-warn-soft/40' : 'border-line')}>
          <p className="whitespace-pre-wrap text-sm">{n.body}</p>
          <footer className="mt-2 flex items-center justify-between text-xs text-muted">
            <span>{n.createdByName ?? 'Unknown'} · <RelTime date={n.createdAt} /></span>
            <span className="flex gap-1">
              {canWrite && <button className="btn-ghost p-1" onClick={() => pin.mutate(n)} aria-label={n.isPinned ? 'Unpin note' : 'Pin note'}><Pin className={clsx('h-3.5 w-3.5', n.isPinned && 'fill-current')} /></button>}
              {canWrite && n.createdBy === user?.id && <button className="btn-ghost p-1" onClick={() => setDel(n)} aria-label="Delete note"><Trash2 className="h-3.5 w-3.5" /></button>}
            </span>
          </footer>
        </article>
      ))}
      <ConfirmModal open={!!del} title="Delete note?" danger confirmLabel="Delete" message="This note will be removed from the record. This action is recorded in the audit log." loading={rm.isPending} onClose={() => setDel(null)} onConfirm={() => rm.mutate(del)} />
    </div>
  );
}

// =====================================================================================================
export function FollowUpsPanel({ entityType, entityId, canWrite }: { entityType: 'lead' | 'deal'; entityId: number; canWrite: boolean }) {
  const [open, setOpen] = useState(false);
  const [completing, setCompleting] = useState<any>(null);
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['follow-ups', entityType, entityId], queryFn: () => api.get('/follow-ups', { entityType, entityId, limit: 50, sort: '-due_at' }) });
  const resched = useMutation({
    mutationFn: ({ id, dueAt }: { id: number; dueAt: string }) => api.patch(`/follow-ups/${id}`, { dueAt }),
    onSuccess: () => { qc.invalidateQueries(); toast.success('Rescheduled'); },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <div className="space-y-3">
      {canWrite && <div className="flex justify-end"><button className="btn-primary" onClick={() => setOpen(true)}><CalendarClock className="h-4 w-4" /> Schedule follow-up</button></div>}
      {q.data?.data.length === 0 && <EmptyState title="No follow-ups" hint="Every active lead should always have a next step scheduled." />}
      {q.data?.data.map((f: any) => (
        <div key={f.id} className="rounded-md border border-line p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {f.status === 'pending' ? <DueBadge state={dueState(f.dueAt)}>{exactTime(f.dueAt)}</DueBadge> : <Badge tone={f.status === 'done' ? 'ok' : 'neutral'}>{f.status}</Badge>}
              <span className="text-sm capitalize">{f.type.replace('_', ' ')}</span><span className="text-xs text-muted">· {f.assignedToName}</span>
            </div>
            {canWrite && f.status === 'pending' && (
              <div className="flex items-center gap-1">
                <InlineReschedule dueAt={f.dueAt} onSave={(dueAt) => resched.mutate({ id: f.id, dueAt })} saving={resched.isPending} />
                <button className="btn-secondary py-1" onClick={() => setCompleting(f)}><CheckCircle2 className="h-4 w-4" /> Log outcome</button>
              </div>
            )}
          </div>
          {f.notes && <p className="mt-1 text-sm text-muted">{f.notes}</p>}
          {f.outcome && <p className="mt-1 text-sm"><span className="text-muted">Outcome:</span> {f.outcome}</p>}
        </div>
      ))}
      <FollowUpDialog entityType={entityType} entityId={entityId} open={open} onClose={() => setOpen(false)} />
      <CompleteFollowUpDialog followUp={completing} onClose={() => setCompleting(null)} />
    </div>
  );
}

// =====================================================================================================
const isImage = (f: { mime?: string | null }) => !!f.mime && f.mime.startsWith('image/');

/** A photo loaded with the sign-in header, shown small; click to see it big. */
function Photo({ id, name, big }: { id: number; name: string; big?: boolean }) {
  const q = useQuery({
    queryKey: ['file-blob', id], staleTime: Infinity, gcTime: 10 * 60_000,
    queryFn: async () => URL.createObjectURL(await api.blob(`/attachments/${id}`)),
  });
  if (q.isLoading) return <Skeleton className={big ? 'h-64 w-full' : 'h-12 w-12'} />;
  if (!q.data) return <div className="flex h-12 w-12 items-center justify-center rounded bg-subtle text-xs text-muted">No preview</div>;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={q.data} alt={name} className={big ? 'max-h-[70vh] w-full rounded object-contain' : 'h-12 w-12 rounded object-cover'} />;
}

export function FilesPanel({ entityType, entityId, canWrite }: { entityType: EntityType; entityId: number; canWrite: boolean }) {
  const qc = useQueryClient();
  const photoInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<any>(null);
  const q = useQuery({ queryKey: ['files', entityType, entityId], queryFn: () => api.get('/attachments', { entityType, entityId }).then((r) => r.data as any[]) });
  const up = useMutation({
    mutationFn: async (files: File[]) => {
      for (const file of files) { // one at a time: the server takes one file per request
        const f = new FormData(); f.append('entityType', entityType); f.append('entityId', String(entityId)); f.append('file', file);
        await api.upload('/attachments', f);
      }
      return files.length;
    },
    onSuccess: (n) => { toast.success(n > 1 ? `${n} files uploaded` : 'File uploaded'); },
    onError: (e) => toast.error(errMsg(e)),
    onSettled: () => { qc.invalidateQueries({ queryKey: ['files'] }); qc.invalidateQueries({ queryKey: ['timeline'] }); qc.invalidateQueries({ queryKey: ['lead'] }); },
  });
  const pick = (e: React.ChangeEvent<HTMLInputElement>) => { const list = Array.from(e.target.files ?? []); if (list.length) up.mutate(list); e.target.value = ''; };
  const rm = useMutation({ mutationFn: (id: number) => api.del(`/attachments/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['files'] }) });
  return (
    <div className="space-y-3" id="lead-files">
      {canWrite && (
        <div className="flex flex-wrap justify-end gap-2">
          <input ref={photoInput} type="file" accept="image/*" multiple hidden onChange={pick} />
          <input ref={fileInput} type="file" multiple hidden onChange={pick} />
          <Button className="btn-secondary" loading={up.isPending} onClick={() => photoInput.current?.click()}><ImageIcon className="h-4 w-4" /> Upload photo</Button>
          <Button className="btn-primary" loading={up.isPending} onClick={() => fileInput.current?.click()}><Upload className="h-4 w-4" /> Upload file</Button>
        </div>
      )}
      {q.data?.length === 0 && <EmptyState title="No photos or files yet" hint="Attach photos, ID proof, payment receipts, agreements and other documents." />}
      <ul className="divide-y divide-line rounded-md border border-line">
        {q.data?.map((f) => (
          <li key={f.id} className="flex items-center justify-between gap-2 px-3 py-2">
            <div className="flex min-w-0 items-center gap-3">
              {isImage(f) && <button type="button" onClick={() => setView(f)} aria-label={`View ${f.fileName}`}><Photo id={f.id} name={f.fileName} /></button>}
              <div className="min-w-0"><div className="truncate font-medium">{f.fileName}</div><div className="text-xs text-muted">{(f.size / 1024).toFixed(1)} KB · {f.uploadedByName} · <RelTime date={f.createdAt} /></div></div>
            </div>
            <div className="flex gap-1">
              <button className="btn-ghost p-1.5" aria-label={`Download ${f.fileName}`} onClick={() => api.download('GET', `/attachments/${f.id}`, undefined, f.fileName).catch((e) => toast.error(errMsg(e)))}><Download className="h-4 w-4" /></button>
              {canWrite && <button className="btn-ghost p-1.5" aria-label={`Delete ${f.fileName}`} onClick={() => rm.mutate(f.id)}><Trash2 className="h-4 w-4" /></button>}
            </div>
          </li>
        ))}
      </ul>
      <Modal open={!!view} onClose={() => setView(null)} title={view?.fileName ?? 'Photo'} wide>
        {view && <Photo id={view.id} name={view.fileName} big />}
      </Modal>
    </div>
  );
}

// =====================================================================================================
export function EmailsPanel({ entityType, entityId }: { entityType: EntityType; entityId: number }) {
  const q = useQuery({ queryKey: ['email-logs', entityType, entityId], queryFn: () => api.get('/email-logs', { entityType, entityId, limit: 50 }) });
  const comms = useQuery({ queryKey: ['comms', entityType, entityId], queryFn: () => api.get('/communications', { entityType, entityId }).then((r) => r.data as any[]) });
  return (
    <div className="space-y-4">
      <section>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Emails</h3>
        {q.data?.data.length === 0 && <p className="text-sm text-muted">No emails sent yet.</p>}
        <ul className="divide-y divide-line rounded-md border border-line">
          {q.data?.data.map((e: any) => (
            <li key={e.id} className="flex items-center justify-between gap-2 px-3 py-2">
              <div className="min-w-0"><div className="truncate font-medium">{e.subject}</div><div className="text-xs text-muted">to {e.toEmail} · <RelTime date={e.createdAt} /></div></div>
              <Badge tone={e.status === 'sent' ? 'ok' : e.status === 'failed' ? 'danger' : 'warn'}>{e.status === 'logged' ? 'Not delivered (test mode)' : e.status}</Badge>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Calls, meetings & messages</h3>
        {comms.data?.length === 0 && <p className="text-sm text-muted">Nothing logged yet.</p>}
        <ul className="divide-y divide-line rounded-md border border-line">
          {comms.data?.map((c) => (
            <li key={c.id} className="px-3 py-2">
              <div className="flex items-center justify-between"><span className="font-medium capitalize">{c.channel} · {c.direction}</span><RelTime date={c.occurredAt} className="text-xs text-muted" /></div>
              {(c.outcome || c.body) && <p className="text-sm text-muted">{[c.outcome, c.body].filter(Boolean).join(' — ')}</p>}
              <p className="text-xs text-muted">{c.userName}{c.duration ? ` · ${Math.round(c.duration / 60)} min` : ''}</p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

// =====================================================================================================
export function EnquiriesPanel({ leadId }: { leadId: number }) {
  const q = useQuery({ queryKey: ['lead-enquiries', leadId], queryFn: () => api.get(`/leads/${leadId}/enquiries`).then((r) => r.data as any[]) });
  return (
    <div className="space-y-3">
      {q.data?.length === 0 && <EmptyState title="No enquiries" hint="Website form submissions linked to this lead show up here." />}
      {q.data?.map((e) => (
        <article key={e.id} className="rounded-md border border-line p-3 text-sm">
          <div className="flex items-center justify-between gap-2"><span className="font-medium">{e.name ?? 'Visitor'} {e.isRepeat ? <Badge tone="info" className="ml-1">Repeat</Badge> : null}</span><RelTime date={e.createdAt} className="text-xs text-muted" /></div>
          {e.message && <p className="mt-1 whitespace-pre-wrap">{e.message}</p>}
          <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-0.5 text-xs text-muted">
            {e.budgetRange && <><dt>Budget</dt><dd className="text-fg">{e.budgetRange}</dd></>}
            {e.timeline && <><dt>Timeline</dt><dd className="text-fg">{e.timeline}</dd></>}
            {e.pageUrl && <><dt>Page</dt><dd className="truncate text-fg">{e.pageUrl}</dd></>}
            {e.utmCampaign && <><dt>Campaign</dt><dd className="text-fg">{e.utmSource}/{e.utmMedium}/{e.utmCampaign}</dd></>}
          </dl>
        </article>
      ))}
    </div>
  );
}
