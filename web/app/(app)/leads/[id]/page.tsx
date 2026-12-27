'use client';

import { use, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Image as ImageIcon, Phone, Mail, MessageCircle, StickyNote, CalendarClock, GitMerge, UserPlus, Check, Trash2, Building2 } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useTags, useServices } from '@/lib/hooks';
import { dueState, exactTime, fullName, relTime, shortDate } from '@/lib/format';
import { Badge, Card, ConfirmModal, DueBadge, ErrorState, Owner, PageHeader, PriorityBadge, RelTime, Skeleton, StatusBadge, Tabs } from '@/components/ui';
import { AssignDialog, EmailDialog, FollowUpDialog, LogCommunicationDialog, MergeDialog, RescheduleFollowUpDialog, StatusDialog } from '@/components/dialogs';
import { EmailsPanel, EnquiriesPanel, FilesPanel, FollowUpsPanel, NotesPanel, Timeline } from '@/components/panels';
import { CustomFields } from '@/components/CustomFields';
import { OtherDetails } from '@/components/OtherDetails';
import { LeadSales } from '@/components/sales';

type Tab = 'timeline' | 'notes' | 'followups' | 'emails' | 'files' | 'enquiries';

export default function LeadDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { can } = useAuth();
  const router = useRouter();
  const qc = useQueryClient();
  const tags = useTags();
  const services = useServices();
  const q = useQuery({ queryKey: ['lead', id], queryFn: () => api.get(`/leads/${id}`).then((r) => r.data) });
  const lead = q.data;
  // When the last follow-up was marked done and nothing new is scheduled, the lead shows "Completed" instead of a date.
  const doneFollowUp = useQuery({
    queryKey: ['follow-ups', 'lead', lead?.id, 'done'], enabled: !!lead && !lead.nextFollowUpAt,
    queryFn: () => api.get('/follow-ups', { entityType: 'lead', entityId: lead.id, status: 'done', limit: 1 }).then((r) => r.data[0] ?? null),
  });
  const completed = !lead?.nextFollowUpAt && !!doneFollowUp.data;

  const [tab, setTab] = useState<Tab>('timeline');
  const [statusTo, setStatusTo] = useState<string | null>(null);
  const [assign, setAssign] = useState(false);
  const [merge, setMerge] = useState(false);
  const [email, setEmail] = useState(false);
  const [call, setCall] = useState(false);
  const [followUp, setFollowUp] = useState(false);
  const [resched, setResched] = useState(false);
  const [del, setDel] = useState(false);
  const [saved, setSaved] = useState('');

  const refresh = () => qc.invalidateQueries();
  const patch = useMutation({
    mutationFn: (body: any) => api.patch(`/leads/${id}`, body),
    onSuccess: (_r, body) => { setSaved(Object.keys(body)[0]); refresh(); setTimeout(() => setSaved(''), 1500); },
    onError: (e) => toast.error((e as ApiError).message),
  });
  const setTags = useMutation({ mutationFn: (tagIds: number[]) => api.put(`/leads/${id}/tags`, { tagIds }), onSuccess: refresh });
  const remove = useMutation({
    mutationFn: () => api.del(`/leads/${id}`),
    onSuccess: () => { toast.success('Lead deleted'); qc.invalidateQueries(); router.replace('/leads'); },
    onError: (e) => toast.error((e as ApiError).message),
  });
  const dismissDup = useMutation({ mutationFn: () => api.post(`/leads/${id}/dismiss-duplicate`), onSuccess: () => { toast.success('Marked as not a duplicate'); refresh(); } });

  // keyboard shortcuts for the common actions
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'n') { e.preventDefault(); setTab('notes'); }
      if (e.key === 'f') { e.preventDefault(); setFollowUp(true); }
      if (e.key === 'e') { e.preventDefault(); setEmail(true); }
      if (e.key === 'c') { e.preventDefault(); setCall(true); }
    };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, []);

  if (q.isLoading) return <div className="mx-auto max-w-7xl space-y-3"><Skeleton className="h-8 w-64" /><Skeleton className="h-64" /></div>;
  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;

  const closed = ['Lost', 'Converted', 'Unqualified', 'Duplicate'].includes(lead.status);
  const readOnly = ['Converted', 'Duplicate'].includes(lead.status);
  const canEdit = can('leads:update') && !readOnly;
  const canStatus = can('leads:status');
  const phone = lead.phoneE164 ?? lead.phoneRaw;
  const wa = phone ? `https://wa.me/${String(phone).replace(/\D/g, '')}` : null;
  const reopen = ['Lost', 'Unqualified'].includes(lead.status) && can('leads:reopen');
  const transitions: string[] = reopen ? ['New', 'Assigned'].filter((s) => s !== 'Assigned' || lead.ownerId) : lead.allowedTransitions ?? [];
  const leadTagIds: number[] = lead.tags.map((t: any) => t.id);

  return (
    <div className="mx-auto max-w-[1400px]">
      <PageHeader
        breadcrumb={<><Link href="/leads" className="hover:underline">Leads</Link> / #{lead.id}</>}
        title={<span className="flex flex-wrap items-center gap-2">{lead.title} <StatusBadge status={lead.status} /> {lead.slaBreachedAt && !lead.firstResponseAt && ['New', 'Assigned'].includes(lead.status) && <Badge tone="danger">SLA breached</Badge>}</span>}
        subtitle={<>Project: <strong className="text-fg">{lead.serviceName ?? '-'}</strong> · Source type: {lead.sourceName ?? 'Unknown'} · Created <RelTime date={lead.createdAt} />{lead.counts.enquiries > 1 && ` · ${lead.counts.enquiries} enquiries`}</>}
        actions={<>
          {can('leads:merge') && !readOnly && <button className="btn-secondary" onClick={() => setMerge(true)}><GitMerge className="h-4 w-4" /> Merge</button>}
          {can('leads:delete') && <button className="btn-ghost text-danger" onClick={() => setDel(true)} aria-label="Delete lead"><Trash2 className="h-4 w-4" /></button>}
        </>}
      />

      {lead.possibleDuplicateOfId && !readOnly && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-warn/40 bg-warn-soft p-3 text-sm text-warn" role="alert">
          <span>This could be a duplicate of <Link className="font-medium underline" href={`/leads/${lead.possibleDuplicateOfId}`}>lead #{lead.possibleDuplicateOfId}</Link> (same phone, different email).</span>
          <span className="flex gap-2">{can('leads:merge') && <button className="btn-secondary py-1" onClick={() => setMerge(true)}>Review & merge</button>}{canEdit && <button className="btn-ghost py-1" onClick={() => dismissDup.mutate()}>Not a duplicate</button>}</span>
        </div>
      )}
      {lead.duplicateOfId && <div className="mb-3 rounded-md bg-subtle p-3 text-sm">Merged into <Link className="font-medium text-accent underline" href={`/leads/${lead.duplicateOfId}`}>lead #{lead.duplicateOfId}</Link>. This record is kept for history.</div>}
      {lead.status === 'Converted' && <div className="mb-3 rounded-md bg-ok-soft p-3 text-sm text-ok">Converted {relTime(lead.convertedAt)} — this enquiry became a customer.</div>}
      {lead.status === 'Lost' && <div className="mb-3 rounded-md bg-danger-soft p-3 text-sm text-danger">Lost{lead.lostReasonName ? ` — ${lead.lostReasonName}` : ''}{lead.lostNote ? `. ${lead.lostNote}` : ''}</div>}
      {!closed && !lead.nextFollowUpAt && !completed && !doneFollowUp.isLoading && lead.ownerId && can('followups:create') && (
        <div className="mb-3 flex items-center justify-between rounded-md bg-warn-soft p-3 text-sm text-warn"><span>No next step is scheduled for this lead.</span><button className="btn-secondary py-1" onClick={() => setFollowUp(true)}>Schedule follow-up</button></div>
      )}

      <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)_300px]">
        {/* ---------------- left: who */}
        <div className="order-2 space-y-4 lg:order-1">
          <Card title="Contact">
            <div className="space-y-2 text-sm">
              <div className="text-base font-medium">{fullName(lead)}</div>
              {lead.designation && <div className="text-muted">{lead.designation}</div>}
              {lead.email && <a href={`mailto:${lead.email}`} className="flex items-center gap-2 hover:underline"><Mail className="h-3.5 w-3.5 text-muted" />{lead.email}</a>}
              {phone && <a href={`tel:${phone}`} className="flex items-center gap-2 hover:underline"><Phone className="h-3.5 w-3.5 text-muted" />{phone}</a>}
              {lead.companyName && <div className="flex items-center gap-2"><Building2 className="h-3.5 w-3.5 text-muted" />{lead.companyName}</div>}
              {(lead.city || lead.country) && <div className="text-muted">{[lead.city, lead.country].filter(Boolean).join(', ')}</div>}
              {lead.consentAt && <div className="text-xs text-muted">Consent recorded {shortDate(lead.consentAt)}</div>}
            </div>
          </Card>
          <Card title="Source & campaign">
            <dl className="space-y-1.5 text-sm">
              <Row k="Source" v={lead.sourceName} /><Row k="Project" v={lead.services?.map((s: any) => s.name).join(', ') || lead.serviceName} />
              <Row k="Campaign" v={lead.utmCampaign} /><Row k="UTM source / medium" v={[lead.utmSource, lead.utmMedium].filter(Boolean).join(' / ')} />
              <Row k="Budget" v={lead.budgetRange} /><Row k="Timeline" v={lead.timeline} />
              <Row k="Landing page" v={lead.firstEnquiry?.landingPage} /><Row k="Referrer" v={lead.firstEnquiry?.referrer} /><Row k="Device" v={lead.firstEnquiry?.device} />
              {lead.firstEnquiry?.gclid && <Row k="Google click ID" v={lead.firstEnquiry.gclid} />}
            </dl>
          </Card>
          <Card title="Tags">
            <div className="flex flex-wrap gap-1.5">
              {tags.data?.map((t) => {
                const on = leadTagIds.includes(t.id);
                return <button key={t.id} disabled={!canEdit} onClick={() => setTags.mutate(on ? leadTagIds.filter((x) => x !== t.id) : [...leadTagIds, t.id])}
                  className="rounded-full border px-2 py-0.5 text-xs disabled:cursor-default" style={on ? { background: t.color, color: '#fff', borderColor: t.color } : undefined} aria-pressed={on}>{t.name}</button>;
              })}
              {!tags.data?.length && <span className="text-xs text-muted">No tags defined.</span>}
            </div>
          </Card>
          <CustomFields entityType="lead" entityId={lead.id} canEdit={canEdit} />
        </div>

        {/* ---------------- centre: history */}
        <div className="order-3 min-w-0 space-y-4 lg:order-2">
          <OtherDetails lead={lead} readOnly={readOnly} />
          <Card pad={false}>
            <span id="lead-tabs" />
            <Tabs<Tab> value={tab} onChange={setTab} tabs={[
              { id: 'timeline', label: 'Timeline' }, { id: 'notes', label: 'Notes', count: lead.counts.notes }, { id: 'followups', label: 'Follow-ups', count: lead.counts.pendingFollowUps },
              { id: 'emails', label: 'Emails & calls' }, { id: 'files', label: 'Files & photos', count: lead.counts.attachments }, { id: 'enquiries', label: 'Enquiries', count: lead.counts.enquiries },
            ]} />
            <div className="p-4">
              {tab === 'timeline' && <Timeline entityType="lead" entityId={lead.id} />}
              {tab === 'notes' && <NotesPanel entityType="lead" entityId={lead.id} canWrite={can('notes:create')} />}
              {tab === 'followups' && <FollowUpsPanel entityType="lead" entityId={lead.id} canWrite={can('followups:create') && !closed} />}
              {tab === 'emails' && <EmailsPanel entityType="lead" entityId={lead.id} />}
              {tab === 'files' && <FilesPanel entityType="lead" entityId={lead.id} canWrite={can('notes:create')} />}
              {tab === 'enquiries' && <EnquiriesPanel leadId={lead.id} />}
            </div>
          </Card>
        </div>

        {/* ---------------- right: work */}
        <div className="order-1 space-y-4 lg:order-3">
          <Card title="Status & sales person" actions={saved && <span className="flex items-center gap-1 text-xs text-ok"><Check className="h-3 w-3" /> Saved</span>}>
            <dl className="space-y-3 text-sm">
              <div className="flex items-center justify-between"><dt className="text-muted">Status</dt><dd><StatusBadge status={lead.status} /></dd></div>
              <div className="flex items-center justify-between gap-2"><dt className="whitespace-nowrap text-muted">Sales person</dt><dd className="flex items-center gap-2"><Owner name={lead.ownerName} />{can('leads:assign') && !closed && <button className="btn-ghost p-1" onClick={() => setAssign(true)} aria-label="Change sales person"><UserPlus className="h-4 w-4" /></button>}</dd></div>
              <div className="flex items-center justify-between gap-2"><dt className="text-muted">Priority</dt><dd>{canEdit
                ? <select className="input w-auto py-1" aria-label="Priority" value={lead.priority} onChange={(e) => patch.mutate({ priority: e.target.value })}>{['low', 'medium', 'high', 'urgent'].map((p) => <option key={p}>{p}</option>)}</select>
                : <PriorityBadge priority={lead.priority} />}</dd></div>
              <div className="flex items-center justify-between gap-2"><dt className="text-muted">Project</dt><dd>{canEdit
                ? <select className="input w-32 py-1" aria-label="Project" value={lead.serviceId ?? ''} onChange={(e) => patch.mutate({ serviceId: e.target.value ? Number(e.target.value) : null })}><option value="">—</option>{services.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                : lead.serviceName ?? '—'}</dd></div>
              <div className="flex items-center justify-between"><dt className="whitespace-nowrap text-muted">Next follow-up</dt><dd className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1">{lead.nextFollowUpAt && !closed ? <><span title={exactTime(lead.nextFollowUpAt)}><DueBadge state={dueState(lead.nextFollowUpAt)}>{relTime(lead.nextFollowUpAt)}</DueBadge></span>{can('followups:update') && <button className="text-xs text-accent underline" onClick={() => setResched(true)}>Reschedule</button>}</> : completed && !closed ? <span className="inline-flex items-center gap-1 rounded-full bg-ok-soft px-2 py-0.5 text-xs font-medium text-ok" title={doneFollowUp.data?.completedAt ? `Completed ${exactTime(doneFollowUp.data.completedAt)}` : undefined}><Check className="h-3 w-3" /> Completed</span> : <span className="text-muted">—</span>}</dd></div>
              <div className="flex items-center justify-between"><dt className="text-muted">First response</dt><dd>{lead.firstResponseAt ? <RelTime date={lead.firstResponseAt} /> : <span className="text-muted">Not yet</span>}</dd></div>
            </dl>
          </Card>

          <LeadSales lead={lead} />

          <Card title="Quick actions">
            <div className="grid grid-cols-2 gap-2">
              {phone && <a href={`tel:${phone}`} onClick={() => can('notes:create') && setTimeout(() => setCall(true), 400)} className="btn-secondary"><Phone className="h-4 w-4" /> Call</a>}
              {lead.email && can('emails:send') && <button className="btn-secondary" onClick={() => setEmail(true)}><Mail className="h-4 w-4" /> Email</button>}
              {wa && <a href={wa} target="_blank" rel="noreferrer" className="btn-secondary"><MessageCircle className="h-4 w-4" /> WhatsApp</a>}
              {can('notes:create') && <button className="btn-secondary" onClick={() => setTab('notes')}><StickyNote className="h-4 w-4" /> Add note</button>}
              {can('followups:create') && !closed && <button className="btn-secondary" onClick={() => setFollowUp(true)}><CalendarClock className="h-4 w-4" /> Follow-up</button>}
              {can('notes:create') && <button className="btn-secondary" onClick={() => setCall(true)}><Phone className="h-4 w-4" /> Log call</button>}
              {can('notes:create') && <button className="btn-secondary col-span-2" onClick={() => { setTab('files'); setTimeout(() => document.getElementById('lead-tabs')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50); }}><ImageIcon className="h-4 w-4" /> Photo / file</button>}
            </div>
            <p className="mt-2 text-[11px] text-muted">Shortcuts: <kbd>n</kbd> note · <kbd>f</kbd> follow-up · <kbd>e</kbd> email · <kbd>c</kbd> log call</p>
          </Card>

          {canStatus && transitions.length > 0 && (
            <Card title={reopen ? 'Reopen lead' : 'Change status'}>
              <div className="flex flex-wrap gap-2">{transitions.map((s) => <button key={s} className="btn-secondary" onClick={() => setStatusTo(s)}>{reopen ? `Reopen as ${s}` : s}</button>)}</div>
            </Card>
          )}
        </div>
      </div>

      <StatusDialog lead={lead} to={statusTo} onClose={() => setStatusTo(null)} />
      <AssignDialog open={assign} onClose={() => setAssign(false)} leadIds={[lead.id]} current={lead.ownerId} />
      <MergeDialog lead={lead} open={merge} onClose={() => setMerge(false)} />
      <EmailDialog entityType="lead" entityId={lead.id} open={email} onClose={() => setEmail(false)} defaultTo={lead.email} />
      <LogCommunicationDialog entityType="lead" entityId={lead.id} open={call} onClose={() => setCall(false)} />
      <FollowUpDialog entityType="lead" entityId={lead.id} open={followUp} onClose={() => setFollowUp(false)} />
      <RescheduleFollowUpDialog leadId={lead.id} open={resched} onClose={() => setResched(false)} />
      <ConfirmModal open={del} title="Delete this lead?" danger confirmLabel="Delete" loading={remove.isPending} onClose={() => setDel(false)} onConfirm={() => remove.mutate()}
        message="The lead is soft-deleted and the action is recorded in the audit log. An administrator can restore it." />
    </div>
  );
}

function Row({ k, v }: { k: string; v?: string | null }) {
  if (!v) return null;
  return <div className="flex justify-between gap-3"><dt className="shrink-0 text-muted">{k}</dt><dd className="min-w-0 truncate text-right" title={v}>{v}</dd></div>;
}

