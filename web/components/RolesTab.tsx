'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Plus } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { Button, Card, ConfirmModal, Field, Modal } from '@/components/ui';

type Scope = 'own' | 'team' | 'all';
type Perms = Record<string, Scope>;
/** scoped = the person can be limited to their own or their team's records; otherwise it is simply yes or no */
interface Item { key: string; label: string; scoped?: boolean }

/** Only what the current screens use. Anything else a role already holds is kept unchanged when it is saved. */
const GROUPS: Array<{ title: string; items: Item[] }> = [
  { title: 'Dashboard', items: [{ key: 'dashboard:view', label: 'See the dashboard', scoped: true }] },
  {
    title: 'Leads, Sales and Products',
    items: [
      { key: 'leads:view', label: 'View leads, sales and products', scoped: true },
      { key: 'leads:create', label: 'Add leads', scoped: true },
      { key: 'leads:update', label: 'Edit leads', scoped: true },
      { key: 'leads:status', label: 'Change lead status', scoped: true },
      { key: 'leads:assign', label: 'Assign or reassign leads', scoped: true },
      { key: 'leads:convert', label: 'Book a unit (convert a lead)', scoped: true },
      { key: 'leads:reopen', label: 'Reopen closed leads and cancel bookings', scoped: true },
      { key: 'leads:merge', label: 'Merge duplicate leads', scoped: true },
      { key: 'leads:delete', label: 'Delete leads', scoped: true },
      { key: 'leads:export', label: 'Export leads', scoped: true },
      { key: 'deals:value', label: 'See money amounts', scoped: true },
    ],
  },
  {
    title: 'Notes and follow-ups',
    items: [
      { key: 'notes:view', label: 'View notes and history', scoped: true },
      { key: 'notes:create', label: 'Add notes and log calls', scoped: true },
      { key: 'followups:view', label: 'View follow-ups', scoped: true },
      { key: 'followups:create', label: 'Schedule follow-ups', scoped: true },
      { key: 'followups:update', label: 'Complete follow-ups', scoped: true },
    ],
  },
  { title: 'Website enquiries', items: [{ key: 'enquiries:view', label: 'View enquiries' }, { key: 'enquiries:manage', label: 'Manage enquiries (spam, block, link)' }] },
  {
    title: 'Email',
    items: [
      { key: 'emails:send', label: 'Send emails and see the email log' },
      { key: 'templates:view', label: 'Use templates' },
      { key: 'templates:manage', label: 'Create and edit templates' },
      { key: 'campaigns:manage', label: 'Create and send campaigns' },
    ],
  },
  {
    title: 'Settings',
    items: [
      { key: 'users:view', label: 'View users' },
      { key: 'users:manage', label: 'Add and edit users' },
      { key: 'teams:manage', label: 'Manage teams' },
      { key: 'settings:manage', label: 'Website forms, API keys, company, backup' },
    ],
  },
];

const SHOWN = GROUPS.flatMap((g) => g.items.map((i) => i.key));
const SCOPE_LABEL: Record<Scope, string> = { own: 'Own records', team: 'Team records', all: 'All records' };

interface Role { id: number; name: string; description: string | null; isSystem: number | boolean; userCount: number; permissions: Perms }

export function RolesTab() {
  const qc = useQueryClient();
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api.get('/roles').then((r) => r.data as Role[]) });
  const [edit, setEdit] = useState<Partial<Role> | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [perms, setPerms] = useState<Perms>({});
  const [remove, setRemove] = useState<Role | null>(null);

  const open = (r?: Role) => {
    setEdit(r ?? {}); setName(r?.name ?? ''); setDescription(r?.description ?? ''); setPerms({ ...(r?.permissions ?? {}) });
  };
  const setPerm = (key: string, scope: Scope | '') => setPerms((old) => {
    const next = { ...old };
    if (scope) next[key] = scope; else delete next[key];
    // doing something with leads needs seeing them; turning "view" off turns the other lead rights off too
    if (scope && key.startsWith('leads:') && !next['leads:view']) next['leads:view'] = scope;
    if (!scope && key === 'leads:view') for (const k of Object.keys(next)) if (k.startsWith('leads:')) delete next[k];
    return next;
  });

  const save = useMutation({
    mutationFn: () => {
      const body = { name: name.trim(), description: description.trim() || null, permissions: perms };
      return edit?.id ? api.patch(`/roles/${edit.id}`, body) : api.post('/roles', body);
    },
    onSuccess: () => { toast.success('Role saved'); qc.invalidateQueries(); setEdit(null); },
    onError: (e) => toast.error((e as ApiError).message),
  });
  const del = useMutation({
    mutationFn: () => api.del(`/roles/${remove!.id}`),
    onSuccess: () => { toast.success('Role deleted'); qc.invalidateQueries(); setRemove(null); },
    onError: (e) => toast.error((e as ApiError).message),
  });

  const chosen = SHOWN.filter((k) => k in perms).length;

  return (
    <>
      <div className="mb-3 flex justify-end"><button className="btn-primary" onClick={() => open()}><Plus className="h-4 w-4" /> Add role</button></div>
      <Card>
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs uppercase text-muted"><th className="py-1.5">Role</th><th>Description</th><th>Users</th><th /></tr></thead>
          <tbody>{roles.data?.map((r) => (
            <tr key={r.id} className="border-t border-line">
              <td className="py-2 pr-3 font-medium">{r.name}</td>
              <td className="pr-3 text-xs text-muted">{r.description ?? '—'}</td>
              <td className="pr-3">{r.userCount}</td>
              <td className="whitespace-nowrap text-right">
                {r.name === 'Super Admin' ? <span className="text-xs text-muted">Full access</span> : <button className="btn-ghost py-1" onClick={() => open(r)}>Edit</button>}
                {!r.isSystem && <button className="btn-ghost py-1 text-danger" onClick={() => setRemove(r)}>Delete</button>}
              </td>
            </tr>
          ))}</tbody>
        </table>
        {roles.error ? <p className="mt-2 text-sm text-danger">{(roles.error as Error).message}</p> : null}
      </Card>

      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? 'Edit role' : 'Add role'} wide
        footer={<><button className="btn-secondary" onClick={() => setEdit(null)}>Cancel</button><Button className="btn-primary" loading={save.isPending} disabled={name.trim().length < 2 || chosen === 0} onClick={() => save.mutate()}>Save</Button></>}>
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Name" required hint={edit?.isSystem ? 'Built-in roles cannot be renamed' : 'For example: Telecaller'}>
              <input className="input" value={name} disabled={!!edit?.isSystem} onChange={(e) => setName(e.target.value)} />
            </Field>
            {!edit?.id && (
              <Field label="Start from" hint="Copies another role's ticks, then change what you need">
                <select className="input" defaultValue="" onChange={(e) => setPerms({ ...(roles.data?.find((r) => String(r.id) === e.target.value)?.permissions ?? {}) })}>
                  <option value="">Nothing ticked</option>
                  {roles.data?.filter((r) => r.name !== 'Super Admin').map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
              </Field>
            )}
          </div>
          <Field label="Description"><input className="input" value={description} maxLength={255} onChange={(e) => setDescription(e.target.value)} /></Field>
          {GROUPS.map((g) => (
            <fieldset key={g.title}>
              <legend className="mb-1 text-xs font-semibold uppercase text-muted">{g.title}</legend>
              {g.items.map((i) => (
                <div key={i.key} className="flex items-center justify-between gap-3 border-t border-line py-1.5 text-sm">
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={i.key in perms} onChange={(e) => setPerm(i.key, e.target.checked ? (i.scoped ? 'own' : 'all') : '')} />
                    {i.label}
                  </label>
                  {i.scoped && i.key in perms && (
                    <select aria-label={`${i.label}: which records`} className="input w-40 shrink-0" value={perms[i.key]} onChange={(e) => setPerm(i.key, e.target.value as Scope)}>
                      {(Object.keys(SCOPE_LABEL) as Scope[]).map((s) => <option key={s} value={s}>{SCOPE_LABEL[s]}</option>)}
                    </select>
                  )}
                </div>
              ))}
            </fieldset>
          ))}
        </div>
      </Modal>

      <ConfirmModal open={!!remove} onClose={() => setRemove(null)} danger confirmLabel="Delete" title={`Delete ${remove?.name}?`} loading={del.isPending} onConfirm={() => del.mutate()}
        message={remove?.userCount ? `${remove.userCount} user(s) still have this role. Give them another role first.` : 'This role will be removed.'} />
    </>
  );
}
