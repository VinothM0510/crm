'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Plus } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Badge, Button, Card, ConfirmModal, Field, Modal, PageHeader, RelTime, Tabs } from '@/components/ui';
import { DataTable, Column } from '@/components/DataTable';
import { MultiSelect } from '@/components/MultiSelect';
import { RolesTab } from '@/components/RolesTab';
import { useServices } from '@/lib/hooks';
import { NAV } from '@/components/AppShell';

// every menu page that can be given or taken away, in menu order
const PAGE_INFO = NAV.flatMap((g) => g.items).filter((i) => i.page).map((i) => ({ id: i.page!, name: i.label, perm: i.perm ?? [] }));
/** the pages a role has by default */
const pagesOf = (role: any) => PAGE_INFO.filter((p) => !p.perm.length || p.perm.some((k) => k in (role?.permissions ?? {})));

type Tab = 'users' | 'teams' | 'roles';

export default function UsersPage() {
  const { can, user: me } = useAuth();
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>('users');
  const users = useQuery({ queryKey: ['users-admin'], queryFn: () => api.get('/users', { limit: 200 }).then((r) => r.data as any[]) });
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api.get('/roles').then((r) => r.data as any[]) });
  const teams = useQuery({ queryKey: ['teams-admin'], queryFn: () => api.get('/teams').then((r) => r.data as any[]) });
  const projects = useServices();
  const [edit, setEdit] = useState<any | null>(null);
  const [f, setF] = useState<any>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [deact, setDeact] = useState<any>(null);
  const [del, setDel] = useState<any>(null);
  const [team, setTeam] = useState<any | null>(null);
  const [tf, setTf] = useState({ name: '', managerId: '' });

  const roleOf = (id: unknown) => roles.data?.find((r) => String(r.id) === String(id));
  const isSuper = me?.role.name === 'Super Admin';
  const open = (u?: any) => {
    setErrors({}); setEdit(u ?? {});
    setF(u ? { name: u.name, phone: u.phone ?? '', roleId: u.roleId, teamId: u.teamId ?? '', serviceIds: u.serviceIds ?? [], pageAccess: u.pageAccess ?? pagesOf(roleOf(u.roleId)).map((p) => p.id), receivesLeads: !!u.receivesLeads, isActive: !!u.isActive } : { name: '', email: '', password: '', phone: '', roleId: roles.data?.find((r) => r.name === 'Sales Executive')?.id ?? '', teamId: '', serviceIds: [], pageAccess: pagesOf(roles.data?.find((r) => r.name === 'Sales Executive')).map((p) => p.id), receivesLeads: true });
  };
  const save = useMutation({
    mutationFn: () => {
      // ticked pages: the role's pages are ticked by default; untick to hide, tick another page for extra access (Super Admin only)
      const ticked: string[] = (f.pageAccess ?? []).filter((k: string) => accessOptions.some((o) => o.id === k));
      if (!ticked.length) return Promise.reject(new ApiError(400, 'VALIDATION_ERROR', 'Tick at least one page in Access', [{ path: 'pageAccess', message: 'Tick at least one page' }]));
      const same = ticked.length === rolePages.length && rolePages.every((k) => ticked.includes(k)); // same as the role = role default
      const body: any = { ...f, roleId: Number(f.roleId), teamId: f.teamId ? Number(f.teamId) : null, phone: f.phone || null, pageAccess: same ? null : ticked };
      if (!edit?.id) body.mustChangePassword = true; // the temporary password you type here must be replaced on first sign-in
      return edit?.id ? api.patch(`/users/${edit.id}`, body) : api.post('/users', body);
    },
    onSuccess: () => { toast.success('User saved'); qc.invalidateQueries(); setEdit(null); },
    onError: (e) => { const err = e as ApiError; setErrors(err.fieldErrors); toast.error(err.message); },
  });
  const deactivate = useMutation({ mutationFn: () => api.post(`/users/${deact.id}/deactivate`), onSuccess: () => { toast.success('User deactivated'); qc.invalidateQueries(); setDeact(null); }, onError: (e) => toast.error((e as ApiError).message) });
  const remove = useMutation({ mutationFn: () => api.del(`/users/${del.id}`), onSuccess: () => { toast.success('User deleted'); qc.invalidateQueries(); setDel(null); }, onError: (e) => toast.error((e as ApiError).message) });
  const reset = useMutation({ mutationFn: (id: number) => api.post(`/users/${id}/reset-password`), onSuccess: () => toast.success('A 6-digit code was sent to the user\'s email. They enter it on the Forgot password page.'), onError: (e) => toast.error((e as ApiError).message) });
  const saveTeam = useMutation({
    mutationFn: () => { const b = { name: tf.name, managerId: tf.managerId ? Number(tf.managerId) : null }; return team?.id ? api.patch(`/teams/${team.id}`, b) : api.post('/teams', b); },
    onSuccess: () => { toast.success('Team saved'); qc.invalidateQueries(); setTeam(null); },
    onError: (e) => toast.error((e as ApiError).message),
  });

  // every menu page is listed. The role's pages are ticked by default and can be unticked; other pages are extra access (only a Super Admin can tick those)
  const rolePages = pagesOf(roleOf(f.roleId)).map((p) => p.id);
  const accessOptions = PAGE_INFO.filter((p) => isSuper || rolePages.includes(p.id) || (f.pageAccess ?? []).includes(p.id)).map((p) => ({ id: p.id, name: p.name, sub: rolePages.includes(p.id) ? undefined : 'extra access' }));

  const columns: Column<any>[] = [
    { key: 'name', header: 'Name', cell: (u) => <div><div className="font-medium">{u.name}</div><div className="text-xs text-muted">{u.email}</div></div> },
    { key: 'role', header: 'Role', cell: (u) => u.roleName },
    { key: 'team', header: 'Team', cell: (u) => u.teamName ?? '—' },
    { key: 'projects', header: 'Projects', cell: (u) => u.serviceNames?.length ? <span title={u.serviceNames.join(', ')}>{u.serviceNames.join(', ')}</span> : <span className="text-muted">All projects</span> },
    { key: 'access', header: 'Access', cell: (u) => { const own = pagesOf(roleOf(u.roleId)).map((p) => p.id); if (!u.pageAccess?.length) return <span className="text-muted">Role default</span>; const names = (ids: string[]) => PAGE_INFO.filter((p) => ids.includes(p.id)).map((p) => p.name).join(', '); const extra = u.pageAccess.filter((k: string) => !own.includes(k)); const hidden = own.filter((k) => !u.pageAccess.includes(k)); return <div className="max-w-[16rem] text-xs">{extra.length > 0 && <div className="text-warn">Extra: {names(extra)}</div>}{hidden.length > 0 && <div className="text-muted">Hidden: {names(hidden)}</div>}</div>; } },
    { key: 'leads', header: 'Receives leads', cell: (u) => u.receivesLeads ? <Badge tone="info">Yes</Badge> : <span className="text-muted">No</span> },
    { key: 'status', header: 'Status', cell: (u) => <Badge tone={u.isActive ? 'ok' : 'neutral'}>{u.isActive ? 'Active' : 'Disabled'}</Badge> },
    { key: 'login', header: 'Last sign-in', cell: (u) => <RelTime date={u.lastLoginAt} className="text-xs text-muted" /> },
    // one dropdown per row; a native list is never cut off by the table's scroll area and works with keyboard and touch
    { key: 'actions', header: 'Action', cell: (u) => (
      <select className="input w-32 py-1" aria-label={`Action for ${u.name}`} value="" onChange={(e) => {
        const a = e.target.value;
        if (a === 'edit') open(u); else if (a === 'reset') reset.mutate(u.id); else if (a === 'deactivate') setDeact(u); else if (a === 'delete') setDel(u);
      }}>
        <option value="" disabled>Actions</option>
        <option value="edit">Edit</option>
        <option value="reset">Reset password</option>
        {u.isActive && u.id !== me?.id ? <option value="deactivate">Deactivate</option> : null}
        {u.id !== me?.id && (isSuper || u.roleName !== 'Super Admin') ? <option value="delete">Delete</option> : null}
      </select>) },
  ];

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Users & teams" actions={tab === 'users' ? <button className="btn-primary" onClick={() => open()}><Plus className="h-4 w-4" /> Add user</button> : tab === 'teams' && can('teams:manage') && <button className="btn-primary" onClick={() => { setTeam({}); setTf({ name: '', managerId: '' }); }}><Plus className="h-4 w-4" /> Add team</button>} />
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ id: 'users', label: 'Users' }, { id: 'teams', label: 'Teams' }, ...(can('roles:manage') ? [{ id: 'roles' as const, label: 'Roles' }] : [])]} />
      <div className="mt-3">
        {tab === 'roles' ? <RolesTab /> : tab === 'users' ? <DataTable columns={columns} rows={users.data} loading={users.isLoading} error={users.error} rowKey={(u) => u.id} empty={{ title: 'No users' }} /> : (
          <Card><table className="w-full text-sm"><thead><tr className="text-left text-xs uppercase text-muted"><th className="py-1.5">Team</th><th>Manager</th><th>Members</th><th /></tr></thead>
            <tbody>{teams.data?.map((t) => <tr key={t.id} className="border-t border-line"><td className="py-2 font-medium">{t.name}</td><td>{t.managerName ?? '—'}</td><td>{t.memberCount}</td><td className="text-right"><button className="btn-ghost py-1" onClick={() => { setTeam(t); setTf({ name: t.name, managerId: t.managerId ?? '' }); }}>Edit</button></td></tr>)}</tbody></table></Card>
        )}
      </div>

      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? 'Edit user' : 'Add user'} wide
        footer={<><button className="btn-secondary" onClick={() => setEdit(null)}>Cancel</button><Button className="btn-primary" loading={save.isPending} onClick={() => save.mutate()}>Save</Button></>}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" required error={errors.name}><input className="input" value={f.name ?? ''} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          {!edit?.id && <Field label="Email" required error={errors.email}><input className="input" type="email" value={f.email ?? ''} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>}
          {!edit?.id && <Field label="Temporary password" required error={errors.password} hint="8+ characters with a letter and a number"><input className="input" type="text" value={f.password ?? ''} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>}
          <Field label="Phone"><input className="input" value={f.phone ?? ''} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <Field label="Role" required><select className="input" value={f.roleId ?? ''} onChange={(e) => setF({ ...f, roleId: e.target.value, pageAccess: pagesOf(roleOf(e.target.value)).map((p) => p.id) })}><option value="">Choose…</option>{roles.data?.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></Field>
          <Field label="Team"><select className="input" value={f.teamId ?? ''} onChange={(e) => setF({ ...f, teamId: e.target.value })}><option value="">No team</option>{teams.data?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
          <div className="sm:col-span-2">
            <Field label="Projects" hint="Tick every project this person handles. New leads of those projects go to them. Leave empty = all projects.">
              <MultiSelect label="Projects" options={projects.data ?? []} value={f.serviceIds ?? []} onChange={(ids) => setF({ ...f, serviceIds: ids })} allLabel="All projects" />
            </Field>
          </div>
          {roles.data?.find((r) => String(r.id) === String(f.roleId))?.name !== 'Super Admin' && (
            <div className="sm:col-span-2">
              <Field label="Access (pages)" hint={isSuper ? "The pages of the role are ticked by default. Untick a page to hide it from this person, or tick a page marked extra access to give them more." : "The pages of the role are ticked by default. Untick the ones this person should not see."} error={errors.pageAccess}>
                <MultiSelect label="Pages" options={accessOptions} value={f.pageAccess ?? []} onChange={(keys) => setF({ ...f, pageAccess: keys })} unit="pages" />
              </Field>
            </div>
          )}
          <label className="flex items-center gap-2 sm:col-span-2"><input type="checkbox" checked={!!f.receivesLeads} onChange={(e) => setF({ ...f, receivesLeads: e.target.checked })} /> Receives new leads (included in auto-assignment)</label>
          {edit?.id && <label className="flex items-center gap-2 sm:col-span-2"><input type="checkbox" checked={!!f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Active</label>}
        </div>
      </Modal>
      <Modal open={!!team} onClose={() => setTeam(null)} title={team?.id ? 'Edit team' : 'Add team'} footer={<><button className="btn-secondary" onClick={() => setTeam(null)}>Cancel</button><Button className="btn-primary" loading={saveTeam.isPending} disabled={!tf.name} onClick={() => saveTeam.mutate()}>Save</Button></>}>
        <div className="space-y-3"><Field label="Name" required><input className="input" value={tf.name} onChange={(e) => setTf({ ...tf, name: e.target.value })} /></Field>
          <Field label="Manager"><select className="input" value={tf.managerId} onChange={(e) => setTf({ ...tf, managerId: e.target.value })}><option value="">None</option>{users.data?.filter((u) => u.isActive).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field></div>
      </Modal>
      <ConfirmModal open={!!deact} onClose={() => setDeact(null)} danger confirmLabel="Deactivate" title={`Deactivate ${deact?.name}?`} loading={deactivate.isPending} onConfirm={() => deactivate.mutate()}
        message="They are signed out immediately and can no longer log in. Their leads stay assigned until you reassign them." />
      <ConfirmModal open={!!del} onClose={() => setDel(null)} danger confirmLabel="Delete" title={`Delete ${del?.name}?`} loading={remove.isPending} onConfirm={() => remove.mutate()}
        message="They are removed from the user list and can no longer sign in. Past records keep their name. This cannot be undone from the screen; use Deactivate if they may come back." />
    </div>
  );
}

