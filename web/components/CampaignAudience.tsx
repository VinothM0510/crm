'use client';

import { useQuery } from '@tanstack/react-query';
import { Users } from 'lucide-react';
import { api } from '@/lib/api';
import { useServices, useSources, useTags } from '@/lib/hooks';
import { LEAD_STATUSES } from '@/lib/constants';
import { Field, Skeleton, useDebounced } from './ui';

export type AudienceFilters = Record<string, string>;

/** Who receives the campaign: the same filters as the Leads page, with a live count of people who can be emailed. */
export function AudiencePicker({ filters, onChange, templateId, subject, bodyHtml, readOnly }: {
  filters: AudienceFilters; onChange?: (f: AudienceFilters) => void; templateId?: number | null; subject?: string; bodyHtml?: string; readOnly?: boolean;
}) {
  const sources = useSources();
  const services = useServices();
  const tags = useTags();
  const set = (k: string, v: string) => onChange?.({ ...filters, [k]: v });
  const dfilters = useDebounced(filters, 400);

  const preview = useQuery({
    queryKey: ['campaign-audience', dfilters, templateId, subject, bodyHtml],
    queryFn: () => api.post('/campaigns/preview', { filters: dfilters, templateId: templateId || undefined, subject: subject || undefined, bodyHtml: bodyHtml || undefined }).then((r) => r.data),
    placeholderData: (p) => p,
  });
  const a = preview.data?.audience;
  const dis = !!readOnly;
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Main source"><select className="input" disabled={dis} value={filters.mainSource ?? ''} onChange={(e) => set('mainSource', e.target.value)}><option value="">Any</option><option>Digital Marketing</option><option>Offline</option><option>Referral</option></select></Field>
        <Field label="Source"><select className="input" disabled={dis} value={filters.source ?? ''} onChange={(e) => set('source', e.target.value)}><option value="">Any</option>{sources.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
        <Field label="Project"><select className="input" disabled={dis} value={filters.service ?? ''} onChange={(e) => set('service', e.target.value)}><option value="">Any</option>{services.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
        <Field label="Lead status"><select className="input" disabled={dis} value={filters.status ?? ''} onChange={(e) => set('status', e.target.value)}>
          <option value="">Any</option><option value="New,Assigned">Fresh leads (New / Assigned)</option><option value="Lost,Unqualified">Not interested (Lost / Unqualified)</option>{LEAD_STATUSES.map((s) => <option key={s}>{s}</option>)}</select></Field>
        <Field label="Created from"><input type="date" className="input" disabled={dis} value={filters.from ? filters.from.slice(0, 10) : ''} onChange={(e) => set('from', e.target.value ? new Date(`${e.target.value}T00:00:00`).toISOString() : '')} /></Field>
        <Field label="Created to"><input type="date" className="input" disabled={dis} value={filters.to ? new Date(filters.to).toLocaleDateString('en-CA') : ''} onChange={(e) => set('to', e.target.value ? new Date(`${e.target.value}T23:59:59`).toISOString() : '')} /></Field>
        <Field label="Tag"><select className="input" disabled={dis} value={filters.tag ?? ''} onChange={(e) => set('tag', e.target.value)}><option value="">Any</option>{tags.data?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
        <Field label="Ad campaign name"><input className="input" disabled={dis} value={filters.campaign ?? ''} onChange={(e) => set('campaign', e.target.value)} placeholder="exact name" /></Field>
      </div>

      <div className="rounded-lg border border-accent/30 bg-accent-soft/50 p-4" aria-live="polite">
        {!a ? <Skeleton className="h-10" /> : (
          <div className="flex flex-wrap items-center gap-x-8 gap-y-2">
            <div className="flex items-center gap-3"><Users className="h-6 w-6 text-accent" /><div><div className="text-3xl font-semibold leading-none">{a.eligible}</div><div className="text-xs text-muted">people will receive this email</div></div></div>
            <div className="text-sm text-muted">{a.matching} matching contacts{a.noEmail > 0 && <> · <span className="text-warn">{a.noEmail} have no email</span></>}{a.optedOut > 0 && <> · <span className="text-warn">{a.optedOut} unsubscribed</span></>}</div>
          </div>
        )}
        {a && a.sample.length > 0 && <div className="mt-3 text-xs text-muted">Example recipients: {a.sample.map((s: any) => `${s.name} <${s.email}>`).slice(0, 4).join(' · ')}{a.eligible > 4 ? ' …' : ''}</div>}
        {a && a.eligible === 0 && <div className="mt-2 text-sm text-warn">No one matches yet. Loosen the filters (for example choose Main source = Digital Marketing).</div>}
      </div>
    </div>
  );
}
