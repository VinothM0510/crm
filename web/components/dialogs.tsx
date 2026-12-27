'use client';

import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertTriangle } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { useSources, useServices, useLostReasons, useUsers, useTemplates } from '@/lib/hooks';
import { fromLocalInput, toLocalInput, fullName, exactTime } from '@/lib/format';
import { NEEDS_FOLLOW_UP, CHANNELS } from '@/lib/constants';
import { Modal, Field, Button, useDebounced, Spinner } from './ui';
import { EmailPreview } from './EmailPreview';
import { DateTimeField } from './DateTimeField';

function useInvalidateAll() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries();
}

function errMsg(e: unknown) {
  return (e as ApiError)?.message ?? 'Something went wrong';
}

const tomorrow10 = () => {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(10, 0, 0, 0);
  return toLocalInput(d);
};

// =====================================================================================================
// Lead form (used by the quick-add modal and the /leads/new page)
// =====================================================================================================
const COUNTRY = 'IN';

// Only what a sales person needs to record a lead. Everything else can be added later on the lead page.
const leadSchema = z.object({
  name: z.string().trim().min(1, 'Full name is required'),
  email: z.string().trim().email('Enter a valid email').optional().or(z.literal('')),
  phone: z.string().trim().refine((v) => v.replace(/\D/g, '').length >= 7, 'Enter the phone number'),
  serviceId: z.coerce.number({ invalid_type_error: 'Choose a project' }).int().positive('Choose a project'),
  sourceId: z.coerce.number({ invalid_type_error: 'Choose a source' }).int().positive('Choose a source'),
  message: z.string().trim().optional(),
});

type LeadFormValues = z.input<typeof leadSchema>;

export function LeadForm({ onDone, onCancel }: { onDone: (id: number) => void; onCancel?: () => void }) {
  const sources = useSources();
  const services = useServices();
  const invalidate = useInvalidateAll();
  const [dup, setDup] = useState<any>(null);
  const [allowDup, setAllowDup] = useState(false);

  const { register, handleSubmit, watch, setError, formState: { errors, isSubmitting } } = useForm<LeadFormValues>({
    resolver: zodResolver(leadSchema),
  });
  const email = useDebounced(watch('email') ?? '', 500);
  const phone = useDebounced(watch('phone') ?? '', 500);
  const country = COUNTRY;

  useEffect(() => {
    if (!email && !phone) { setDup(null); return; }
    if (email && !/^\S+@\S+\.\S+$/.test(email) && !phone) return;
    let live = true;
    api.get('/leads/check-duplicate', { email: /^\S+@\S+\.\S+$/.test(email) ? email : undefined, phone: phone.length >= 6 ? phone : undefined, country })
      .then((r) => live && setDup(r.data.duplicate ? r.data : null)).catch(() => undefined);
    return () => { live = false; };
  }, [email, phone, country]);

  const onSubmit = async (v: LeadFormValues) => {
    try {
      const [firstName, ...rest] = v.name.trim().split(/\s+/);
      const res = await api.post('/leads', {
        firstName, lastName: rest.join(' ') || undefined, email: v.email || undefined, phone: v.phone, countryCode: COUNTRY,
        sourceId: Number(v.sourceId), serviceId: Number(v.serviceId), priority: 'medium',
        primaryRequirements: v.message || undefined, allowDuplicate: allowDup || undefined,
      });
      toast.success('Lead created');
      invalidate();
      onDone(res.data.id);
    } catch (e) {
      const err = e as ApiError;
      if (err.code === 'DUPLICATE_LEAD') { setDup({ duplicate: true, openLeadId: err.details?.leadId, openLeadExists: true, level: 'hard', blocked: true }); return; }
      for (const [k, m] of Object.entries(err.fieldErrors ?? {})) setError(k as any, { message: m });
      toast.error(errMsg(e));
    }
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-3" noValidate>
      {dup && (
        <div className="flex gap-2 rounded-md border border-warn/40 bg-warn-soft p-3 text-sm text-warn" role="alert">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            {dup.level === 'soft' ? 'Someone with the same phone number already exists.' : 'A lead with this email or phone already exists.'}{' '}
            {dup.contact && <strong>{dup.contact.name}</strong>}
            {dup.openLeadId && <> — <Link className="underline" href={`/leads/${dup.openLeadId}`}>open the existing lead</Link></>}
            {dup.openLeadExists && !dup.openLeadId && ' (it belongs to a colleague)'}
            {dup.blocked && (
              <label className="mt-2 flex items-center gap-2 text-fg"><input type="checkbox" checked={allowDup} onChange={(e) => setAllowDup(e.target.checked)} /> Create another lead anyway</label>
            )}
          </div>
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Full name" required error={errors.name?.message}><input className="input" {...register('name')} autoComplete="off" /></Field>
        <Field label="Phone number" required error={errors.phone?.message}><input className="input" inputMode="tel" {...register('phone')} autoComplete="off" /></Field>
        <Field label="Email" error={errors.email?.message}><input className="input" type="email" {...register('email')} autoComplete="off" /></Field>
        <Field label="Project" required error={errors.serviceId?.message}>
          <select className="input" {...register('serviceId')} defaultValue=""><option value="" disabled>Choose…</option>{services.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
        </Field>
        <Field label="Source (how they know us)" required error={errors.sourceId?.message}>
          <select className="input" {...register('sourceId')} defaultValue=""><option value="" disabled>Choose…</option>{sources.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
        </Field>
      </div>
      <Field label="Message"><textarea className="input min-h-[80px]" {...register('message')} /></Field>
      <div className="flex justify-end gap-2 pt-1">
        {onCancel && <button type="button" className="btn-secondary" onClick={onCancel}>Cancel</button>}
        <Button type="submit" className="btn-primary" loading={isSubmitting}>Create lead</Button>
      </div>
    </form>
  );
}

export function LeadFormModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  return (
    <Modal open={open} onClose={onClose} title="Add lead" wide>
      <LeadForm onCancel={onClose} onDone={(id) => { onClose(); router.push(`/leads/${id}`); }} />
    </Modal>
  );
}

// =====================================================================================================
// Change status (reason from the managed list + next follow-up date where the workflow requires it)
// =====================================================================================================
export function StatusDialog({ lead, to, onClose }: { lead: any; to: string | null; onClose: () => void }) {
  const reasons = useLostReasons();
  const invalidate = useInvalidateAll();
  const [reason, setReason] = useState('');
  const [lostReasonId, setLostReasonId] = useState('');
  const [when, setWhen] = useState(tomorrow10());
  const [type, setType] = useState('call');
  const [error, setError] = useState('');

  useEffect(() => { setReason(''); setLostReasonId(''); setWhen(tomorrow10()); setError(''); }, [to]);
  const isClosing = to === 'Lost' || to === 'Unqualified';
  const needsDate = !!to && NEEDS_FOLLOW_UP.includes(to);
  const list = (reasons.data ?? []).filter((r) => r.appliesTo === (to === 'Lost' ? 'lead' : 'unqualified'));

  const m = useMutation({
    mutationFn: () => api.post(`/leads/${lead.id}/status`, {
      status: to, reason: reason || undefined, lostReasonId: isClosing ? Number(lostReasonId) : undefined,
      nextFollowUpAt: needsDate ? fromLocalInput(when) : undefined, followUpType: needsDate ? type : undefined,
    }),
    onSuccess: () => { toast.success(`Status changed to ${to}`); invalidate(); onClose(); },
    onError: (e) => setError(errMsg(e)),
  });

  return (
    <Modal open={!!to} onClose={onClose} title={`Change status to ${to}`}
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><Button className="btn-primary" loading={m.isPending} onClick={() => m.mutate()} disabled={isClosing && !lostReasonId}>Change status</Button></>}>
      <div className="space-y-3">
        {isClosing && (
          <Field label="Reason" required hint="Reasons come from a managed list so reports can show why leads fail">
            <select className="input" value={lostReasonId} onChange={(e) => setLostReasonId(e.target.value)}>
              <option value="">Choose a reason…</option>{list.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </Field>
        )}
        {needsDate && (
          <div className="grid gap-3">
            <Field label={to === 'Nurturing' ? 'Resurface on' : 'Next follow-up'} required hint={to === 'Nurturing' ? 'The lead returns to sales on this date' : 'Every active lead needs a next step'}>
              <DateTimeField value={when} onChange={setWhen} />
            </Field>
            <Field label="Type"><select className="input" value={type} onChange={(e) => setType(e.target.value)}>{CHANNELS.map((c) => <option key={c}>{c}</option>)}</select></Field>
          </div>
        )}
        <Field label="Note (optional)"><textarea className="input min-h-[70px]" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
      </div>
    </Modal>
  );
}

// =====================================================================================================
export function AssignDialog({ open, onClose, leadIds, current }: { open: boolean; onClose: () => void; leadIds: number[]; current?: number | null }) {
  const users = useUsers(open);
  const invalidate = useInvalidateAll();
  const [owner, setOwner] = useState('');
  const m = useMutation({
    mutationFn: async () => {
      if (leadIds.length === 1) return api.post(`/leads/${leadIds[0]}/assign`, { ownerId: owner ? Number(owner) : null });
      return api.post('/leads/bulk', { ids: leadIds, action: 'assign', ownerId: Number(owner) });
    },
    onSuccess: (r) => {
      const failed = r?.data?.failed;
      if (failed) toast.warning(`${r.data.succeeded} assigned, ${failed} failed`); else toast.success('Assigned');
      invalidate(); onClose();
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <Modal open={open} onClose={onClose} title={leadIds.length > 1 ? `Assign ${leadIds.length} leads` : 'Assign lead'}
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><Button className="btn-primary" loading={m.isPending} disabled={leadIds.length > 1 && !owner} onClick={() => m.mutate()}>Assign</Button></>}>
      <Field label="Sales person">
        <select className="input" value={owner} onChange={(e) => setOwner(e.target.value)}>
          <option value="">{leadIds.length === 1 ? 'Unassigned' : 'Choose…'}</option>
          {users.data?.map((u: any) => <option key={u.id} value={u.id}>{u.name}{u.id === current ? ' (current)' : ''} — {u.roleName}</option>)}
        </select>
      </Field>
    </Modal>
  );
}

// =====================================================================================================
// Schedule follow-up
// =====================================================================================================
export function FollowUpDialog({ entityType, entityId, open, onClose, initialType = 'call' }: { entityType: 'lead' | 'deal'; entityId: number; open: boolean; onClose: () => void; initialType?: string }) {
  const invalidate = useInvalidateAll();
  const [when, setWhen] = useState(tomorrow10());
  const [type, setType] = useState(initialType);
  const [notes, setNotes] = useState('');
  const m = useMutation({
    mutationFn: () => api.post('/follow-ups', { entityType, entityId, dueAt: fromLocalInput(when), type, notes: notes || undefined }),
    onSuccess: () => { toast.success('Follow-up scheduled'); invalidate(); setNotes(''); onClose(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <Modal open={open} onClose={onClose} title={initialType === 'site_visit' ? 'Schedule site visit' : 'Schedule follow-up'}
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><Button className="btn-primary" loading={m.isPending} onClick={() => m.mutate()}>Schedule</Button></>}>
      <div className="space-y-3">
        <div className="grid gap-3">
          <Field label="When" required><DateTimeField value={when} onChange={setWhen} /></Field>
          <Field label="Type"><select className="input" value={type} onChange={(e) => setType(e.target.value)}>{CHANNELS.map((c) => <option key={c} value={c}>{c.replace('_', ' ')}</option>)}</select></Field>
        </div>
        <Field label="Notes"><textarea className="input min-h-[70px]" value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

/** Move the lead's next (pending) follow-up to a new date, for example when it is overdue. */
export function RescheduleFollowUpDialog({ leadId, open, onClose }: { leadId: number; open: boolean; onClose: () => void }) {
  const invalidate = useInvalidateAll();
  const [when, setWhen] = useState(tomorrow10());
  const pending = useQuery({
    queryKey: ['follow-ups', 'lead', leadId, 'pending'], enabled: open,
    queryFn: () => api.get('/follow-ups', { entityType: 'lead', entityId: leadId, status: 'pending', sort: 'due_at', limit: 1 }).then((r) => r.data[0] ?? null),
  });
  const f = pending.data;
  // overdue: start from tomorrow 10:00; still in the future: start from the current date
  useEffect(() => { if (open && f) setWhen(new Date(f.dueAt) < new Date() ? tomorrow10() : toLocalInput(f.dueAt)); }, [open, f?.id, f?.dueAt]);
  // quick choices count from the current time (rounded up to the next quarter hour), so they are never in the past
  const later = (hours: number, days = 0) => {
    const d = new Date(Date.now() + hours * 3_600_000);
    d.setDate(d.getDate() + days);
    d.setSeconds(0, 0);
    d.setMinutes(d.getMinutes() + ((15 - (d.getMinutes() % 15)) % 15));
    return toLocalInput(d);
  };
  const QUICK: Array<[string, string]> = [['Tomorrow', later(0, 1)], ['Next week', later(0, 7)]];
  const m = useMutation({
    mutationFn: () => api.patch(`/follow-ups/${f.id}`, { dueAt: fromLocalInput(when) }),
    onSuccess: () => { toast.success('Follow-up rescheduled'); invalidate(); onClose(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const past = !!when && new Date(when) < new Date();
  return (
    <Modal open={open} onClose={onClose} title="Reschedule follow-up"
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><Button className="btn-primary" loading={m.isPending} disabled={!f || !when || past} onClick={() => m.mutate()}>Save new date</Button></>}>
      {pending.isLoading ? <Spinner /> : !f ? <p className="text-sm text-muted">There is no pending follow-up to change.</p> : (
        <div className="space-y-3">
          <p className="text-sm text-muted">Now set for <strong className="text-fg">{exactTime(f.dueAt)}</strong> ({String(f.type).replace('_', ' ')}).</p>
          <Field label="New date and time" required error={past ? 'Choose a time in the future' : undefined}><DateTimeField value={when} onChange={setWhen} /></Field>
          <div className="flex flex-wrap gap-2">
            {QUICK.map(([label, value]) => (
              <button key={label} type="button" className="btn-secondary py-1" title={exactTime(value)} onClick={() => setWhen(value)}>{label}</button>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}

/** Log the outcome of a follow-up. A new date is optional (tick/untick the box); some lead statuses require one. */
export function CompleteFollowUpDialog({ followUp, onClose }: { followUp: any | null; onClose: () => void }) {
  const invalidate = useInvalidateAll();
  const [outcome, setOutcome] = useState('');
  const [when, setWhen] = useState(tomorrow10());
  // Done means finished: no new date is set unless the person asks for one.
  const [skipNext, setSkipNext] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => { setOutcome(''); setWhen(tomorrow10()); setSkipNext(true); setError(''); }, [followUp?.id]);
  const m = useMutation({
    mutationFn: (status: 'done' | 'missed') => api.post(`/follow-ups/${followUp.id}/complete`, {
      // after a site visit the next step is normally a phone call
      outcome, status, next: skipNext ? undefined : { dueAt: fromLocalInput(when), type: followUp.type === 'site_visit' ? 'call' : followUp.type },
    }),
    onSuccess: () => { toast.success('Follow-up logged'); invalidate(); onClose(); },
    onError: (e) => {
      // some statuses (Contacted, Qualifying, Nurturing) must always keep a next date: open the date field
      if ((e as ApiError)?.code === 'FOLLOW_UP_REQUIRED') setSkipNext(false);
      setError(errMsg(e));
    },
  });
  return (
    <Modal open={!!followUp} onClose={onClose} title="Log outcome"
      footer={<>
        <Button className="btn-secondary" loading={m.isPending} disabled={!outcome.trim()} onClick={() => m.mutate('missed')}>Mark missed</Button>
        <Button className="btn-primary" loading={m.isPending} disabled={!outcome.trim()} onClick={() => m.mutate('done')}>Save outcome</Button>
      </>}>
      <div className="space-y-3">
        <Field label="What happened?" required><textarea className="input min-h-[80px]" value={outcome} onChange={(e) => setOutcome(e.target.value)} placeholder="e.g. Spoke to client, wants a revised quote" /></Field>
        {!skipNext && <Field label="Next follow-up" hint="Schedule the next step now"><DateTimeField value={when} onChange={setWhen} /></Field>}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={skipNext} onChange={(e) => setSkipNext(e.target.checked)} /> No further follow-up needed (mark as completed)</label>
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
      </div>
    </Modal>
  );
}

// =====================================================================================================
export function LogCommunicationDialog({ entityType, entityId, open, onClose, channel: initial = 'call' }: { entityType: string; entityId: number; open: boolean; onClose: () => void; channel?: string }) {
  const invalidate = useInvalidateAll();
  const [channel, setChannel] = useState(initial);
  const [direction, setDirection] = useState('outbound');
  const [outcome, setOutcome] = useState('');
  const [body, setBody] = useState('');
  const [minutes, setMinutes] = useState('');
  const [when, setWhen] = useState(tomorrow10());
  const [skip, setSkip] = useState(entityType !== 'lead' && entityType !== 'deal');
  useEffect(() => setChannel(initial), [initial, open]);
  const m = useMutation({
    mutationFn: () => api.post('/communications', {
      entityType, entityId, channel, direction, outcome: outcome || undefined, body: body || undefined, duration: minutes ? Number(minutes) * 60 : undefined,
      next: skip ? undefined : { dueAt: fromLocalInput(when), type: 'call' },
    }),
    onSuccess: () => { toast.success('Logged'); invalidate(); setOutcome(''); setBody(''); setMinutes(''); onClose(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const canSchedule = entityType === 'lead' || entityType === 'deal';
  return (
    <Modal open={open} onClose={onClose} title="Log call / meeting"
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><Button className="btn-primary" loading={m.isPending} disabled={!outcome.trim()} onClick={() => m.mutate()}>Save</Button></>}>
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-2">
          <Field label="Channel"><select className="input" value={channel} onChange={(e) => setChannel(e.target.value)}>{['call', 'meeting', 'whatsapp', 'sms', 'email'].map((c) => <option key={c}>{c}</option>)}</select></Field>
          <Field label="Direction"><select className="input" value={direction} onChange={(e) => setDirection(e.target.value)}><option value="outbound">Outbound</option><option value="inbound">Inbound</option></select></Field>
        </div>
        <Field label="Outcome" required><input className="input" value={outcome} onChange={(e) => setOutcome(e.target.value)} placeholder="Connected · Not reachable · Voicemail · Interested…" /></Field>
        <div className="grid grid-cols-[110px_1fr] gap-2">
          <Field label="Minutes"><input className="input" type="number" min={0} value={minutes} onChange={(e) => setMinutes(e.target.value)} /></Field>
          <Field label="Notes"><input className="input" value={body} onChange={(e) => setBody(e.target.value)} /></Field>
        </div>
        {canSchedule && (
          <>
            {!skip && <Field label="Next follow-up"><DateTimeField value={when} onChange={setWhen} /></Field>}
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} /> Do not schedule a follow-up</label>
          </>
        )}
      </div>
    </Modal>
  );
}

// =====================================================================================================
export function EmailDialog({ entityType, entityId, open, onClose, defaultTo }: { entityType: string; entityId: number; open: boolean; onClose: () => void; defaultTo?: string | null }) {
  const templates = useTemplates();
  const invalidate = useInvalidateAll();
  const [templateId, setTemplateId] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const preview = useQuery({
    queryKey: ['tpl-preview', templateId], enabled: !!templateId,
    queryFn: () => api.post(`/email-templates/${templateId}/preview`, {}).then((r) => r.data),
  });
  const m = useMutation({
    mutationFn: () => api.post('/emails/send', templateId && !body && !subject ? { entityType, entityId, templateId: Number(templateId) } : { entityType, entityId, templateId: templateId ? Number(templateId) : undefined, subject: subject || preview.data?.subject, body: body || undefined }),
    onSuccess: () => { toast.success('Email queued'); invalidate(); setTemplateId(''); setSubject(''); setBody(''); onClose(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const valid = templateId || (subject.trim() && body.trim());
  return (
    <Modal open={open} onClose={onClose} title="Send email" wide
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><Button className="btn-primary" loading={m.isPending} disabled={!valid} onClick={() => m.mutate()}>Send</Button></>}>
      <div className="space-y-3">
        {defaultTo && <p className="text-sm text-muted">To: <strong className="text-fg">{defaultTo}</strong></p>}
        <Field label="Template" hint="Variables like {{first_name}} are filled in automatically">
          <select className="input" value={templateId} onChange={(e) => setTemplateId(e.target.value)}><option value="">Write my own…</option>{templates.data?.map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
        </Field>
        {templateId && preview.data && !body && (
          <EmailPreview subject={preview.data.subject} html={preview.data.bodyHtml} height={240} />
        )}
        <Field label="Subject"><input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder={templateId ? 'Uses the template subject' : ''} /></Field>
        <Field label={templateId ? 'Override message (optional)' : 'Message'}><textarea className="input min-h-[120px]" value={body} onChange={(e) => setBody(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

// =====================================================================================================
export function MergeDialog({ lead, open, onClose }: { lead: any; open: boolean; onClose: () => void }) {
  const invalidate = useInvalidateAll();
  const router = useRouter();
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const res = useQuery({ queryKey: ['merge-search', dq], enabled: open && dq.length >= 2, queryFn: () => api.get('/leads', { q: dq, open: true, limit: 8 }) });
  const [target, setTarget] = useState<any>(null);
  const m = useMutation({
    mutationFn: () => api.post(`/leads/${lead.id}/merge`, { targetLeadId: target.id }),
    onSuccess: () => { toast.success('Leads merged'); invalidate(); onClose(); router.push(`/leads/${target.id}`); },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <Modal open={open} onClose={onClose} title="Merge into another lead"
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><Button className="btn-danger" loading={m.isPending} disabled={!target} onClick={() => m.mutate()}>Merge</Button></>}>
      <div className="space-y-3">
        <p className="text-sm text-muted">“{lead.title}” becomes a Duplicate. Its enquiries, notes, files and follow-ups move to the lead you choose.</p>
        <Field label="Find the original lead"><input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, email, phone or title" /></Field>
        {res.isFetching && <Spinner />}
        <ul className="max-h-48 divide-y divide-line overflow-y-auto rounded-md border border-line">
          {res.data?.data.filter((l: any) => l.id !== lead.id).map((l: any) => (
            <li key={l.id}>
              <button className={`block w-full px-3 py-2 text-left hover:bg-subtle ${target?.id === l.id ? 'bg-accent-soft' : ''}`} onClick={() => setTarget(l)}>
                <div className="font-medium">{l.title}</div><div className="text-xs text-muted">{fullName(l)} · {l.email ?? l.phoneE164} · {l.status}</div>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}
