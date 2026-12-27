'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Plus } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { Badge, Button, ConfirmModal, EmptyState, Field, Modal, Card } from './ui';
import { MultiSelect } from './MultiSelect';

export interface FieldDef {
  key: string;
  label: string;
  type?: 'text' | 'number' | 'select' | 'color' | 'checkbox' | 'users';
  options?: Array<[string, string]>;
  required?: boolean;
  placeholder?: string;
  /** for type 'users': text shown when nobody is ticked, and the hint under the box */
  emptyLabel?: string;
  hint?: string;
}

/** Generic admin editor for a managed list (sources, services, lost reasons, tags…). Deleting is a soft delete. */
export function ListManager({ title, path, hint, fields, columns, defaults }: {
  title: string; path: string; hint?: string; fields: FieldDef[]; columns: Array<{ key: string; label: string; render?: (row: any) => React.ReactNode }>; defaults?: Record<string, any>;
}) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['manage', path], queryFn: () => api.get(path).then((r) => r.data as any[]) });
  const needsUsers = fields.some((f) => f.type === 'users');
  const people = useQuery({ queryKey: ['users-pick'], enabled: needsUsers, queryFn: () => api.get('/users', { active: true, limit: 200 }).then((r) => (r.data as any[]).map((u) => ({ id: u.id as number, name: u.name as string, sub: u.email as string }))) });
  const [edit, setEdit] = useState<any | null>(null);
  const [form, setForm] = useState<Record<string, any>>({});
  const [del, setDel] = useState<any>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const open = (row?: any) => {
    setErrors({});
    setEdit(row ?? {});
    setForm(row
      ? Object.fromEntries(fields.map((f) => [f.key, f.type === 'users' ? (row[f.key] ?? []).map((u: any) => u.id) : row[f.key] ?? (f.type === 'checkbox' ? false : '')]))
      : { ...Object.fromEntries(fields.map((f) => [f.key, f.type === 'checkbox' ? true : f.type === 'users' ? [] : ''])), ...defaults });
  };
  const body = () => Object.fromEntries(fields.map((f) => {
    const v = form[f.key];
    if (f.type === 'users') return [`${f.key}Ids`, v ?? []]; // e.g. salesTeam -> salesTeamIds
    if (f.type === 'number') return [f.key, v === '' ? null : Number(v)];
    if (v === '' && !f.required) return [f.key, f.type === 'select' ? undefined : null];
    return [f.key, v];
  }).filter(([, v]) => v !== undefined));

  const save = useMutation({
    mutationFn: () => (edit?.id ? api.patch(`${path}/${edit.id}`, body()) : api.post(path, body())),
    onSuccess: () => { toast.success('Saved'); qc.invalidateQueries(); setEdit(null); },
    onError: (e) => { const err = e as ApiError; setErrors(err.fieldErrors); toast.error(err.message); },
  });
  const remove = useMutation({ mutationFn: () => api.del(`${path}/${del.id}`), onSuccess: () => { toast.success('Removed'); qc.invalidateQueries(); setDel(null); }, onError: (e) => toast.error((e as ApiError).message) });

  return (
    <Card title={title} actions={<button className="btn-primary py-1" onClick={() => open()}><Plus className="h-4 w-4" /> Add</button>}>
      {hint && <p className="mb-3 text-sm text-muted">{hint}</p>}
      {q.data?.length === 0 ? <EmptyState title="Nothing here yet" /> : (
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs uppercase text-muted">{columns.map((c) => <th key={c.key} className="py-1.5 pr-3">{c.label}</th>)}<th /></tr></thead>
          <tbody>
            {q.data?.map((row) => (
              <tr key={row.id} className="border-t border-line">
                {columns.map((c) => <td key={c.key} className="py-2 pr-3">{c.render ? c.render(row) : String(row[c.key] ?? '—')}</td>)}
                <td className="py-2 text-right"><button className="btn-ghost py-1" onClick={() => open(row)}>Edit</button><button className="btn-ghost py-1 text-danger" onClick={() => setDel(row)}>Remove</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? `Edit ${title.toLowerCase()}` : `Add to ${title.toLowerCase()}`}
        footer={<><button className="btn-secondary" onClick={() => setEdit(null)}>Cancel</button><Button className="btn-primary" loading={save.isPending} onClick={() => save.mutate()}>Save</Button></>}>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          {fields.map((f) => (
            f.type === 'checkbox'
              ? <label key={f.key} className="flex items-center gap-2"><input type="checkbox" checked={!!form[f.key]} onChange={(e) => setForm({ ...form, [f.key]: e.target.checked })} /> {f.label}</label>
              : <Field key={f.key} label={f.label} required={f.required} error={errors[f.key]} hint={f.hint}>
                  {f.type === 'users' ? <MultiSelect label={f.label} options={people.data ?? []} value={form[f.key] ?? []} onChange={(ids) => setForm({ ...form, [f.key]: ids })} allLabel={f.emptyLabel} placeholder="Choose names…" unit="people" />
                    : f.type === 'select' ? <select className="input" value={form[f.key] ?? ''} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}>{!f.required && <option value="">—</option>}{f.options?.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
                    : f.type === 'color' ? <input className="h-9 w-16 rounded border border-line" type="color" value={form[f.key] || '#64748b'} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />
                    : <input className="input" type={f.type === 'number' ? 'number' : 'text'} placeholder={f.placeholder} value={form[f.key] ?? ''} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />}
                </Field>
          ))}
        </form>
      </Modal>
      <ConfirmModal open={!!del} onClose={() => setDel(null)} danger confirmLabel="Remove" title="Remove this item?" loading={remove.isPending} onConfirm={() => remove.mutate()}
        message="It will no longer be offered in dropdowns. Existing leads and deals keep their label for history and reports." />
    </Card>
  );
}

export const ActiveBadge = ({ row }: { row: any }) => <Badge tone={row.isActive === 0 || row.isActive === false ? 'neutral' : 'ok'}>{row.isActive === 0 || row.isActive === false ? 'Inactive' : 'Active'}</Badge>;
