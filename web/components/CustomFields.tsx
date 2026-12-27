'use client';

import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api';
import { Card } from './ui';

/** Business-specific fields (industry, tech stack, referral name…) defined by admins in Settings, with autosave. */
export function CustomFields({ entityType, entityId, canEdit }: { entityType: 'lead' | 'contact' | 'company' | 'deal'; entityId: number; canEdit: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['custom-values', entityType, entityId], queryFn: () => api.get('/custom-field-values', { entityType, entityId }).then((r) => r.data as any[]) });
  const [saved, setSaved] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: ({ key, value }: { key: string; value: string | boolean | null }) => api.put('/custom-field-values', { entityType, entityId, values: { [key]: value } }),
    onSuccess: (_r, v) => { setSaved(v.key); qc.invalidateQueries({ queryKey: ['custom-values', entityType, entityId] }); setTimeout(() => setSaved(null), 1500); },
    onError: (e) => toast.error((e as ApiError).message),
  });
  if (!q.data?.length) return null; // no custom fields defined for this record type: render nothing at all
  return (
    <Card title="Custom fields">
      <div className="space-y-2.5">
        {q.data.map((f) => (
          <FieldRow key={f.fieldKey} f={f} canEdit={canEdit} saved={saved === f.fieldKey} onSave={(value) => save.mutate({ key: f.fieldKey, value })} />
        ))}
      </div>
    </Card>
  );
}

function FieldRow({ f, canEdit, saved, onSave }: { f: any; canEdit: boolean; saved: boolean; onSave: (v: string | boolean | null) => void }) {
  const [v, setV] = useState<string>(f.value ?? '');
  useEffect(() => setV(f.value ?? ''), [f.value]);
  const commit = (next: string) => { if (next !== (f.value ?? '')) onSave(next === '' ? null : next); };
  return (
    <label className="block text-sm">
      <span className="mb-0.5 flex items-center justify-between text-xs text-muted">{f.label}{saved && <span className="flex items-center gap-1 text-ok"><Check className="h-3 w-3" /> Saved</span>}</span>
      {!canEdit ? <span>{v || '—'}</span> : f.type === 'select' ? (
        <select className="input py-1.5" value={v} onChange={(e) => { setV(e.target.value); commit(e.target.value); }}><option value="">—</option>{(f.options ?? []).map((o: string) => <option key={o}>{o}</option>)}</select>
      ) : f.type === 'boolean' ? (
        <input type="checkbox" checked={v === 'true'} onChange={(e) => { setV(String(e.target.checked)); commit(String(e.target.checked)); }} />
      ) : (
        <input className="input py-1.5" type={f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text'} value={v} onChange={(e) => setV(e.target.value)} onBlur={(e) => commit(e.target.value)} />
      )}
    </label>
  );
}
