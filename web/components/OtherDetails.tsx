'use client';

import { useEffect, useState, ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { exactTime, shortDate } from '@/lib/format';
import { Card } from './ui';

/** The "Other details" panel of a lead: the same fields the sales team already uses, editable in place. */
export function OtherDetails({ lead, readOnly }: { lead: any; readOnly: boolean }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const [saved, setSaved] = useState('');
  const canContact = can('contacts:update') && !readOnly;
  const canLead = can('leads:update') && !readOnly;

  const save = useMutation({
    mutationFn: ({ target, body }: { target: 'contact' | 'lead'; body: Record<string, unknown>; key: string }) =>
      target === 'contact' ? api.patch(`/contacts/${lead.contactId}`, body) : api.patch(`/leads/${lead.id}`, body),
    onSuccess: (_r, v) => { setSaved(v.key); qc.invalidateQueries(); setTimeout(() => setSaved(''), 1500); },
    onError: (e) => toast.error((e as ApiError).message),
  });
  const contactField = (key: string, field: string) => (v: string) => save.mutate({ target: 'contact', key, body: { [field]: v || null } });
  const leadField = (key: string, field: string) => (v: string) => save.mutate({ target: 'lead', key, body: { [field]: v || null } });

  return (
    <Card title="Other details">
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        <Tile label="Company name" value={lead.companyName} />
        <Tile label="Re-engagement count" value={String(lead.reEngagementCount ?? 0)} hint="Times the same person enquired again" />
        <Tile label="Times of call" value={String(lead.timesOfCall ?? 0)} hint="Calls logged on this lead" />
        <Tile label="Alternate number" k="alt" value={lead.alternateNumber} edit={canContact} onSave={contactField('alt', 'alternateNumber')} saved={saved === 'alt'} />
        <Tile label="Main source" value={lead.mainSource} />
        <Tile label="Source type" value={lead.sourceName} />
        <Tile label="Email id" value={lead.email} />
        <Tile label="Originally created" value={lead.originallyCreatedBy ?? 'Website (automatic)'} />
        <Tile label="Location" k="loc" value={lead.location} edit={canContact} onSave={contactField('loc', 'location')} saved={saved === 'loc'} />
        <Tile label="City" k="city" value={lead.city} edit={canContact} onSave={contactField('city', 'city')} saved={saved === 'city'} />
        <Tile label="Created date" value={shortDate(lead.createdAt)} />
        <Tile label="Created time" value={exactTime(lead.createdAt).split(', ')[1]} />
        <Tile label="Campaign name" k="camp" value={lead.utmCampaign} edit={canLead} onSave={leadField('camp', 'utmCampaign')} saved={saved === 'camp'} />
        <Tile label="Ad name" k="ad" value={lead.adName} edit={canLead} onSave={leadField('ad', 'adName')} saved={saved === 'ad'} />
        <Tile label="Primary requirements" k="req" value={lead.primaryRequirements} edit={canLead} multiline wide onSave={leadField('req', 'primaryRequirements')} saved={saved === 'req'} />
      </div>
    </Card>
  );
}

function Tile({ label, value, hint, edit, multiline, wide, onSave, saved }: {
  label: string; value?: string | null; hint?: string; k?: string; edit?: boolean; multiline?: boolean; wide?: boolean; onSave?: (v: string) => void; saved?: boolean;
}) {
  const [v, setV] = useState(value ?? '');
  useEffect(() => setV(value ?? ''), [value]);
  const commit = () => { if (onSave && v !== (value ?? '')) onSave(v.trim()); };
  let body: ReactNode;
  if (edit) {
    body = multiline
      ? <textarea className="input mt-0.5 min-h-[60px] py-1.5 text-sm" aria-label={label} value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} />
      : <input className="input mt-0.5 py-1.5 text-sm" aria-label={label} value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} placeholder="—" />;
  } else {
    body = <div className="mt-0.5 min-h-[1.5rem] break-words text-sm font-medium">{value || <span className="text-muted">—</span>}</div>;
  }
  return (
    <div className={`rounded-md border border-line bg-subtle/40 px-3 py-2 ${wide ? 'sm:col-span-2 xl:col-span-3' : ''}`} title={hint}>
      <div className="flex items-center justify-between text-xs text-muted">{label}{saved && <span className="flex items-center gap-0.5 text-ok"><Check className="h-3 w-3" /> Saved</span>}</div>
      {body}
    </div>
  );
}
