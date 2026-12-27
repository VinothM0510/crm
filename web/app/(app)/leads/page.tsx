'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Download, Kanban, List, Plus, Save, SlidersHorizontal, Columns3 } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useSources, useServices, useTags, useUsers } from '@/lib/hooks';
import { useUrlState } from '@/lib/urlstate';
import { dueState, exactTime, fullName, money, relTime } from '@/lib/format';
import { LEAD_STATUSES, OPEN_BOARD_STATUSES, PRIORITIES } from '@/lib/constants';
import { DataTable, Column } from '@/components/DataTable';
import { Badge, Button, Card, ConfirmModal, DueBadge, FilterChip, Modal, Field, Owner, PageHeader, PriorityBadge, RelTime, StatusBadge, Tabs, useDebounced } from '@/components/ui';
import { AssignDialog, StatusDialog } from '@/components/dialogs';

function Leads() {
  const { can } = useAuth();
  const router = useRouter();
  const qc = useQueryClient();
  const u = useUrlState();
  const sources = useSources();
  const services = useServices();
  const tags = useTags();
  const users = useUsers(can('leads:assign') || can('users:view'));

  const mode = u.get('mode') === 'board' ? 'board' : 'table';
  const [search, setSearch] = useState(u.get('q'));
  const dsearch = useDebounced(search, 350);
  useEffect(() => { if (dsearch !== u.get('q')) u.set({ q: dsearch }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [dsearch]);

  // saved view -> filters
  const viewId = u.get('viewId');
  const view = useQuery({ queryKey: ['saved-view', viewId], enabled: !!viewId, queryFn: () => api.get('/saved-views', { entityType: 'lead' }).then((r) => (r.data as any[]).find((v) => String(v.id) === viewId)) });
  useEffect(() => {
    if (view.data?.filters) u.set({ ...view.data.filters, viewId: view.data.id, sort: view.data.sort ?? null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.data?.id]);

  const filters = {
    status: u.get('status'), owner: u.get('owner'), source: u.get('source'), service: u.get('service'), priority: u.get('priority'),
    followUpDue: u.get('followUpDue'), from: u.get('from'), to: u.get('to'), tag: u.get('tag'), open: u.get('open'), slaBreached: u.get('slaBreached'), noFollowUp: u.get('noFollowUp'),
    possibleDuplicate: u.get('possibleDuplicate'), campaign: u.get('campaign'), mainSource: u.get('mainSource'),
  };
  const page = Number(u.get('page') || 1);
  const sort = u.get('sort') || null;
  const params = { ...filters, q: u.get('q'), page, sort, limit: mode === 'board' ? 200 : 25, ...(mode === 'board' ? { open: 'true', status: filters.status } : {}), tzOffset: new Date().getTimezoneOffset() };

  const list = useQuery({ queryKey: ['leads', params], queryFn: () => api.get('/leads', params), placeholderData: (p) => p });

  // counts for the All / Fresh Leads / Not Interested tabs (every filter except status)
  const countParams = { ...filters, status: undefined, open: undefined, q: u.get('q'), tzOffset: new Date().getTimezoneOffset() };
  const counts = useQuery({ queryKey: ['leads-counts', countParams], queryFn: () => api.get('/leads/counts', countParams).then((r) => r.data), placeholderData: (p) => p });
  const statusTab = filters.status === 'New,Assigned' ? 'fresh' : filters.status === 'Lost,Unqualified' ? 'notInterested' : filters.status ? 'custom' : 'all';
  const dayFrom = (d: string) => (d ? new Date(`${d}T00:00:00`).toISOString() : '');
  const dayTo = (d: string) => (d ? new Date(`${d}T23:59:59`).toISOString() : '');

  // selection + bulk actions
  const [selected, setSelected] = useState<Set<number>>(new Set());
  useEffect(() => setSelected(new Set()), [u.sp.toString()]);
  const [assignOpen, setAssignOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [colsOpen, setColsOpen] = useState(false);
  const [visible, setVisible] = useState<Record<string, boolean>>({});
  useEffect(() => { try { setVisible(JSON.parse(localStorage.getItem('crm.leads.cols') ?? '{}')); } catch { /* ignore */ } }, []);
  const setCol = (k: string, v: boolean) => { const n = { ...visible, [k]: v }; setVisible(n); try { localStorage.setItem('crm.leads.cols', JSON.stringify(n)); } catch { /* ignore */ } };

  const bulk = useMutation({
    mutationFn: (body: any) => api.post('/leads/bulk', { ids: [...selected], ...body }),
    onSuccess: (r) => { const f = r.data.failed; f ? toast.warning(`${r.data.succeeded} done, ${f} failed`) : toast.success(`${r.data.succeeded} leads updated`); setSelected(new Set()); setConfirmDelete(false); qc.invalidateQueries({ queryKey: ['leads'] }); },
    onError: (e) => toast.error((e as ApiError).message),
  });

  const columns: Column<any>[] = [
    { key: 'name', header: 'Lead', sort: 'name', cell: (l) => (
      <div className="min-w-0 max-w-[240px]">
        <Link href={`/leads/${l.id}`} className="block truncate font-medium text-accent hover:underline">{fullName(l)}</Link>
        <div className="truncate text-xs text-muted">{l.companyName ?? l.title}</div>
        {l.tags?.length > 0 && <div className="mt-0.5 flex gap-1">{l.tags.slice(0, 3).map((t: any) => <span key={t.id} className="rounded px-1.5 text-[10px] text-white" style={{ background: t.color }}>{t.name}</span>)}</div>}
      </div>) },
    { key: 'mobile', header: 'Mobile', sort: 'mobile', cell: (l) => <span className="whitespace-nowrap text-xs">{l.phoneRaw ?? l.phoneE164 ?? '—'}</span> },
    { key: 'email', header: 'Email', hidden: visible.email === false, cell: (l) => <span className="block max-w-[200px] truncate text-xs" title={l.email}>{l.email ?? '—'}</span> },
    { key: 'project', header: 'Project', sort: 'project', hidden: visible.project === false, cell: (l) => <span className="text-xs font-medium">{l.serviceName ?? '—'}</span> },
    { key: 'source', header: 'Source', sort: 'source', hidden: visible.source === false, cell: (l) => <span className="text-xs">{l.sourceName ?? '—'}<div className="text-muted">{[l.mainSource, l.utmCampaign].filter(Boolean).join(' · ')}</div></span> },
    { key: 'status', header: 'Status', sort: 'status', cell: (l) => <div className="flex flex-col items-start gap-1"><StatusBadge status={l.status} />{l.slaBreachedAt && !l.firstResponseAt && ['New', 'Assigned'].includes(l.status) && <Badge tone="danger">SLA breached</Badge>}{l.possibleDuplicateOfId && <Badge tone="warn">Possible duplicate</Badge>}</div> },
    { key: 'owner', header: 'Sales person', sort: 'owner', cell: (l) => <Owner name={l.ownerName} /> },
    { key: 'next', header: 'Next follow-up', sort: 'next_follow_up_at', cell: (l) => l.nextFollowUpAt ? <span title={exactTime(l.nextFollowUpAt)}><DueBadge state={['Lost', 'Converted', 'Unqualified', 'Duplicate'].includes(l.status) ? 'later' : dueState(l.nextFollowUpAt)}>{relTime(l.nextFollowUpAt)}</DueBadge></span> : <span className="text-xs text-muted">{['Lost', 'Converted', 'Unqualified', 'Duplicate'].includes(l.status) ? '—' : 'None set'}</span> },
    { key: 'created', header: 'Created time', sort: 'created_at', hidden: visible.created === false, cell: (l) => <span className="whitespace-nowrap text-xs">{exactTime(l.createdAt)}</span> },
    { key: 'activity', header: 'Act date', sort: 'last_activity_at', hidden: visible.activity === false, cell: (l) => <span className="whitespace-nowrap text-xs">{exactTime(l.lastActivityAt)}</span> },
    { key: 'priority', header: 'Priority', sort: 'priority', hidden: visible.priority !== true, cell: (l) => <PriorityBadge priority={l.priority} /> },
    { key: 'value', header: 'Value', sort: 'expected_value', hidden: visible.value !== true || !can('deals:value'), cell: (l) => <span className="text-xs">{money(l.expectedValue)}</span> },
  ];

  const clear = (k: string) => u.set({ [k]: null, viewId: null });
  const chips: Array<[string, string]> = [];
  const nameOf = (list: any[] | undefined, id: string) => list?.find((x) => String(x.id) === id)?.name ?? id;
  if (filters.status) chips.push(['status', `Status: ${filters.status.split(',').join(', ')}`]);
  if (filters.owner) chips.push(['owner', `Sales person: ${filters.owner === 'unassigned' ? 'Unassigned' : filters.owner === 'me' ? 'Me' : nameOf(users.data, filters.owner)}`]);
  if (filters.source) chips.push(['source', `Source: ${nameOf(sources.data, filters.source)}`]);
  if (filters.service) chips.push(['service', `Project: ${nameOf(services.data, filters.service)}`]);
  if (filters.mainSource) chips.push(['mainSource', `Main source: ${filters.mainSource}`]);
  if (filters.priority) chips.push(['priority', `Priority: ${filters.priority}`]);
  if (filters.followUpDue) chips.push(['followUpDue', `Follow-up: ${filters.followUpDue}`]);
  if (filters.tag) chips.push(['tag', `Tag: ${nameOf(tags.data, filters.tag)}`]);
  if (filters.campaign) chips.push(['campaign', `Campaign: ${filters.campaign}`]);
  if (filters.from) chips.push(['from', `From ${filters.from.slice(0, 10)}`]);
  if (filters.to) chips.push(['to', `To ${filters.to.slice(0, 10)}`]);
  if (filters.slaBreached) chips.push(['slaBreached', 'SLA breached']);
  if (filters.noFollowUp) chips.push(['noFollowUp', 'No next step']);
  if (filters.possibleDuplicate) chips.push(['possibleDuplicate', 'Possible duplicates']);
  if (filters.open) chips.push(['open', 'Open leads only']);

  const exportLeads = (format: 'xlsx' | 'csv') => api.download('GET', `/leads/export?${new URLSearchParams(Object.entries({ ...params, limit: undefined, page: undefined, format } as any).filter(([, v]) => v !== undefined && v !== null && v !== '') as any).toString()}`, undefined, `leads.${format}`).catch((e) => toast.error((e as ApiError).message));

  return (
    <div className="mx-auto max-w-[1400px]">
      <PageHeader title="Leads" subtitle={list.data ? `${list.data.meta.total} leads` : undefined}
        actions={<>
          <div className="inline-flex rounded-md border border-line bg-surface p-0.5" role="group" aria-label="View">
            <button className={`btn px-2.5 py-1 ${mode === 'table' ? 'bg-accent-soft text-accent' : 'text-muted'}`} aria-pressed={mode === 'table'} onClick={() => u.set({ mode: null }, true)}><List className="h-4 w-4" /> Table</button>
            <button className={`btn px-2.5 py-1 ${mode === 'board' ? 'bg-accent-soft text-accent' : 'text-muted'}`} aria-pressed={mode === 'board'} onClick={() => u.set({ mode: 'board' }, true)}><Kanban className="h-4 w-4" /> Board</button>
          </div>
          {can('leads:export') && <button className="btn-secondary" onClick={() => exportLeads('xlsx')}><Download className="h-4 w-4" /> Export</button>}
          {can('leads:create') && <Link href="/leads/new" className="btn-primary"><Plus className="h-4 w-4" /> Add lead</Link>}
        </>} />

      {/* filter bar */}
      <div className="card mb-3 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <input className="input w-full sm:w-56" placeholder="Search name, mobile, email…" aria-label="Search leads" value={search} onChange={(e) => setSearch(e.target.value)} />
          <Sel label="Sales person" value={filters.owner} onChange={(v) => u.set({ owner: v, viewId: null })} options={[['me', 'Me'], ['unassigned', 'Unassigned'], ...(users.data?.map((x: any) => [String(x.id), x.name] as [string, string]) ?? [])]} />
          <Sel label="Main source" value={filters.mainSource} onChange={(v) => u.set({ mainSource: v, viewId: null })} options={[['Digital Marketing', 'Digital Marketing'], ['Offline', 'Offline'], ['Referral', 'Referral']]} />
          <Sel label="Source" value={filters.source} onChange={(v) => u.set({ source: v, viewId: null })} options={sources.data?.map((x) => [String(x.id), x.name]) ?? []} />
          <Sel label="Status" value={filters.status.split(',').length === 1 ? filters.status : ''} onChange={(v) => u.set({ status: v, viewId: null })} options={LEAD_STATUSES.map((s) => [s, s])} />
          <Sel label="Project" value={filters.service} onChange={(v) => u.set({ service: v, viewId: null })} options={services.data?.map((x) => [String(x.id), x.name]) ?? []} />
          <Sel label="Priority" value={filters.priority} onChange={(v) => u.set({ priority: v, viewId: null })} options={PRIORITIES.map((p) => [p, p])} />
          <Sel label="Tag" value={filters.tag} onChange={(v) => u.set({ tag: v, viewId: null })} options={tags.data?.map((x) => [String(x.id), x.name]) ?? []} />
          <div className="flex items-center gap-1 text-xs text-muted" role="group" aria-label="Created date range">
            Created
            <input type="date" className="input w-auto py-1.5" aria-label="Created from" value={filters.from ? filters.from.slice(0, 10) : ''} onChange={(e) => u.set({ from: dayFrom(e.target.value), viewId: null })} />
            –
            <input type="date" className="input w-auto py-1.5" aria-label="Created to" value={filters.to ? new Date(filters.to).toLocaleDateString('en-CA') : ''} onChange={(e) => u.set({ to: dayTo(e.target.value), viewId: null })} />
          </div>
          <div className="ml-auto flex gap-1">
            <div className="relative">
              <button className="btn-ghost" onClick={() => setColsOpen(!colsOpen)} aria-label="Choose columns"><Columns3 className="h-4 w-4" /></button>
              {colsOpen && (
                <div className="card absolute right-0 z-20 mt-1 w-44 p-2 shadow-pop">
                  {[['email', 'Email'], ['project', 'Project'], ['source', 'Source'], ['created', 'Created time'], ['activity', 'Act date']].map(([k, l]) => (
                    <label key={k} className="flex items-center gap-2 px-1 py-1"><input type="checkbox" checked={visible[k] !== false} onChange={(e) => setCol(k, e.target.checked)} /> {l}</label>
                  ))}
                  {[['priority', 'Priority'], ['value', 'Value']].map(([k, l]) => (
                    <label key={k} className="flex items-center gap-2 px-1 py-1"><input type="checkbox" checked={visible[k] === true} onChange={(e) => setCol(k, e.target.checked)} /> {l}</label>
                  ))}
                </div>
              )}
            </div>
            <button className="btn-ghost" onClick={() => setSaveOpen(true)}><Save className="h-4 w-4" /> Save view</button>
          </div>
        </div>
        {chips.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <SlidersHorizontal className="h-3.5 w-3.5 text-muted" />
            {chips.map(([k, l]) => <FilterChip key={k} label={l} onClear={() => clear(k)} />)}
            <button className="text-xs text-muted underline" onClick={() => u.set(Object.fromEntries([...chips.map(([k]) => [k, null]), ['viewId', null], ['q', null]]))}>Clear all</button>
          </div>
        )}
      </div>

      {/* follow-up tabs (same as the daily work list) + lead-group tabs with counts */}
      {mode === 'table' && (
        <div className="mb-3 space-y-2">
          <Tabs value={filters.followUpDue || 'overall'} onChange={(v) => u.set({ followUpDue: v === 'overall' ? null : v, viewId: null })}
            tabs={[{ id: 'overall', label: 'Overall' }, { id: 'today', label: 'Today' }, { id: 'tomorrow', label: 'Tomorrow' }, { id: 'overdue', label: <span className="text-danger">Overdue</span> }, { id: 'upcoming', label: 'Upcoming' }]} />
          <Tabs value={statusTab === 'custom' ? 'all' : statusTab}
            onChange={(v) => u.set({ status: v === 'fresh' ? 'New,Assigned' : v === 'notInterested' ? 'Lost,Unqualified' : null, viewId: null })}
            tabs={[{ id: 'all', label: 'All', count: counts.data?.all }, { id: 'fresh', label: 'Fresh Leads', count: counts.data?.fresh }, { id: 'notInterested', label: 'Not Interested', count: counts.data?.notInterested }]} />
        </div>
      )}

      {/* bulk action bar */}
      {selected.size > 0 && (
        <div className="sticky top-0 z-10 mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-accent/30 bg-accent-soft px-3 py-2 text-sm" role="region" aria-label="Bulk actions">
          <strong>{selected.size} selected</strong>
          {can('leads:assign') && <button className="btn-secondary py-1" onClick={() => setAssignOpen(true)}>Assign</button>}
          {can('leads:update') && (
            <>
              <select className="input w-auto py-1" aria-label="Set priority" defaultValue="" onChange={(e) => { if (e.target.value) bulk.mutate({ action: 'priority', priority: e.target.value }); e.target.value = ''; }}>
                <option value="" disabled>Set priority…</option>{PRIORITIES.map((p) => <option key={p}>{p}</option>)}
              </select>
              <select className="input w-auto py-1" aria-label="Add tag" defaultValue="" onChange={(e) => { if (e.target.value) bulk.mutate({ action: 'tag', tagId: Number(e.target.value) }); e.target.value = ''; }}>
                <option value="" disabled>Add tag…</option>{tags.data?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </>
          )}
          {can('leads:delete') && <button className="btn-danger py-1" onClick={() => setConfirmDelete(true)}>Delete</button>}
          <button className="btn-ghost ml-auto py-1" onClick={() => setSelected(new Set())}>Clear</button>
        </div>
      )}

      {mode === 'table' ? (
        <DataTable columns={columns} rows={list.data?.data} loading={list.isLoading} error={list.error} retry={() => list.refetch()} rowKey={(l) => l.id}
          onRowClick={(l) => router.push(`/leads/${l.id}`)} sort={sort} onSort={(s) => u.set({ sort: s })} meta={list.data?.meta} onPage={(p) => u.set({ page: p }, true)}
          selection={can('leads:update') || can('leads:assign') ? { selected, onChange: setSelected, id: (l) => l.id } : undefined}
          empty={{ title: chips.length || search ? 'No leads match these filters' : 'No leads yet', hint: chips.length || search ? 'Try removing a filter.' : 'Leads from your website forms appear here automatically.', action: can('leads:create') ? <Link href="/leads/new" className="btn-primary">Add a lead</Link> : undefined }} />
      ) : (
        <Board leads={list.data?.data ?? []} loading={list.isLoading} />
      )}

      <AssignDialog open={assignOpen} onClose={() => { setAssignOpen(false); setSelected(new Set()); }} leadIds={[...selected]} />
      <ConfirmModal open={confirmDelete} title={`Delete ${selected.size} leads?`} danger confirmLabel="Delete" loading={bulk.isPending} onClose={() => setConfirmDelete(false)} onConfirm={() => bulk.mutate({ action: 'delete' })}
        message="The leads are soft-deleted and recorded in the audit log. They can be restored by an administrator." />
      <SaveViewModal open={saveOpen} onClose={() => setSaveOpen(false)} filters={Object.fromEntries(Object.entries(filters).filter(([, v]) => v))} sort={sort} />
    </div>
  );
}

function Sel({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: Array<readonly [string, string]> | string[][] }) {
  return (
    <select className="input w-auto" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{label}: all</option>
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );
}

function SaveViewModal({ open, onClose, filters, sort }: { open: boolean; onClose: () => void; filters: Record<string, string>; sort: string | null }) {
  const [name, setName] = useState('');
  const [pin, setPin] = useState(true);
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: () => api.post('/saved-views', { name, entityType: 'lead', filters, sort, isPinned: pin }),
    onSuccess: () => { toast.success('View saved'); qc.invalidateQueries({ queryKey: ['saved-views'] }); setName(''); onClose(); },
    onError: (e) => toast.error((e as ApiError).message),
  });
  return (
    <Modal open={open} onClose={onClose} title="Save this view" footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><Button className="btn-primary" loading={m.isPending} disabled={!name.trim()} onClick={() => m.mutate()}>Save</Button></>}>
      <div className="space-y-3">
        <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. My new leads" /></Field>
        <label className="flex items-center gap-2"><input type="checkbox" checked={pin} onChange={(e) => setPin(e.target.checked)} /> Pin to the sidebar</label>
        <p className="text-xs text-muted">Saves the current filters and sort order.</p>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------------ board
function Board({ leads, loading }: { leads: any[]; loading: boolean }) {
  const [drag, setDrag] = useState<any>(null);
  const [pending, setPending] = useState<{ lead: any; to: string } | null>(null);
  const { can } = useAuth();
  const router = useRouter();
  const columns = useMemo(() => OPEN_BOARD_STATUSES.map((s) => ({ status: s, items: leads.filter((l) => l.status === s) })), [leads]);
  if (loading) return <div className="skeleton h-64" />;
  return (
    <>
      <div className="flex gap-3 overflow-x-auto pb-3">
        {columns.map((c) => (
          <section key={c.status} className="w-64 shrink-0 rounded-lg bg-subtle/60 p-2" aria-label={`${c.status} column`}
            onDragOver={(e) => e.preventDefault()} onDrop={() => { if (drag && drag.status !== c.status) setPending({ lead: drag, to: c.status }); setDrag(null); }}>
            <header className="mb-2 flex items-center justify-between px-1"><StatusBadge status={c.status} /><span className="text-xs text-muted">{c.items.length}</span></header>
            <div className="space-y-2">
              {c.items.map((l) => (
                <article key={l.id} draggable={can('leads:status')} onDragStart={() => setDrag(l)} onClick={() => router.push(`/leads/${l.id}`)}
                  className="card cursor-pointer p-2.5 text-sm hover:shadow-pop">
                  <div className="font-medium">{l.title}</div>
                  <div className="text-xs text-muted">{fullName(l)}</div>
                  <div className="mt-1.5 flex items-center justify-between"><Owner name={l.ownerName} />{l.nextFollowUpAt && <DueBadge state={dueState(l.nextFollowUpAt)}>{relTime(l.nextFollowUpAt)}</DueBadge>}</div>
                </article>
              ))}
              {c.items.length === 0 && <p className="px-1 py-4 text-center text-xs text-muted">Drop a lead here</p>}
            </div>
          </section>
        ))}
      </div>
      <p className="text-xs text-muted">Drag a card to change its status — a dialog asks for any required fields (reason, next follow-up). Invalid moves are rejected by the workflow rules.</p>
      <StatusDialog lead={pending?.lead} to={pending?.to ?? null} onClose={() => setPending(null)} />
    </>
  );
}

export default function LeadsPage() {
  return <Suspense><Leads /></Suspense>;
}
