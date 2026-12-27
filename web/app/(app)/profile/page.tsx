'use client';

import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, Minus } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { exactTime } from '@/lib/format';
import { Button, Card, Field, PageHeader } from '@/components/ui';
import { MyAvatar } from '@/components/MyAvatar';

export default function Profile() {
  const { user, reload, logout, can, scope } = useAuth();
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(user?.name ?? '');
  const [designation, setDesignation] = useState(user?.designation ?? '');
  const [phone, setPhone] = useState(user?.phone ?? '');
  const [emailNotif, setEmailNotif] = useState(user?.notificationPrefs?.email !== false);
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');

  const save = useMutation({
    mutationFn: () => api.patch('/auth/me', { name, designation: designation || null, phone: phone || null, notificationPrefs: { email: emailNotif } }),
    onSuccess: async () => { await reload(); toast.success('Profile saved'); },
    onError: (e) => toast.error((e as ApiError).fieldErrors.name ?? (e as ApiError).message),
  });
  const pw = useMutation({
    mutationFn: () => api.post('/auth/change-password', { currentPassword: cur, newPassword: next }),
    onSuccess: async () => { toast.success('Password changed. Please sign in again.'); await logout(); },
    onError: (e) => toast.error((e as ApiError).fieldErrors.newPassword ?? (e as ApiError).message),
  });
  const afterPhoto = async () => { await qc.invalidateQueries({ queryKey: ['my-photo'] }); await reload(); };
  const upload = useMutation({
    mutationFn: (file: File) => { const f = new FormData(); f.append('photo', file); return api.upload('/auth/me/photo', f); },
    onSuccess: async () => { await afterPhoto(); toast.success('Photo saved'); },
    onError: (e) => toast.error((e as ApiError).message),
  });
  const removePhoto = useMutation({
    mutationFn: () => api.del('/auth/me/photo'),
    onSuccess: async () => { await afterPhoto(); toast.success('Photo removed'); },
    onError: (e) => toast.error((e as ApiError).message),
  });

  const leadScope = scope('leads:view');
  const abilities: Array<{ label: string; on: boolean }> = [
    { label: leadScope === 'all' ? 'See all leads' : leadScope === 'team' ? 'See your team’s leads' : leadScope === 'own' ? 'See only your own leads' : 'See leads', on: !!leadScope },
    { label: 'Add and edit leads', on: can('leads:create') || can('leads:update') },
    { label: 'Give leads to a sales person', on: can('leads:assign') },
    { label: 'Change lead status', on: can('leads:status') },
    { label: 'Book units and take payments', on: can('leads:convert') },
    { label: 'Cancel a booking / reopen a lead', on: can('leads:reopen') },
    { label: 'See money amounts', on: can('deals:value') },
    { label: 'Send emails to leads', on: can('emails:send') },
    { label: 'Run email campaigns', on: can('campaigns:manage') },
    { label: 'Edit email templates', on: can('templates:manage') },
    { label: 'See website enquiries', on: can('enquiries:view') },
    { label: 'Download leads to Excel', on: can('leads:export') },
    { label: 'Products, forms and company settings', on: can('settings:manage') },
    { label: 'Add and manage users', on: can('users:manage') },
  ];

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <PageHeader title="My profile" subtitle="Your details. Only you can change them here." />
      {user?.mustChangePassword && <div role="status" className="rounded-md bg-warn-soft p-3 text-sm text-warn">For security, please choose a new password before continuing.</div>}

      <Card>
        <div className="flex flex-wrap items-center gap-4">
          <MyAvatar size={72} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-lg font-semibold">{user?.name}</div>
            <div className="text-sm text-muted">{user?.designation || user?.role.name}</div>
            <div className="truncate text-sm text-muted">{user?.email}</div>
            <div className="mt-2 flex flex-wrap gap-2">
              <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp" className="hidden" aria-label="Choose profile photo"
                onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) upload.mutate(f); }} />
              <Button className="btn-secondary" loading={upload.isPending} onClick={() => fileRef.current?.click()}>{user?.hasPhoto ? 'Change photo' : 'Add photo'}</Button>
              {user?.hasPhoto && <Button className="btn-ghost" loading={removePhoto.isPending} onClick={() => removePhoto.mutate()}>Remove photo</Button>}
            </div>
            <div className="mt-1 text-xs text-muted">PNG, JPG, GIF or WebP. Up to 2 MB.</div>
          </div>
        </div>
        <dl className="mt-4 grid gap-x-6 gap-y-2 border-t border-line pt-3 text-sm sm:grid-cols-2">
          <div className="flex justify-between gap-3"><dt className="text-muted">Role</dt><dd className="text-right font-medium">{user?.role.name}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-muted">Team</dt><dd className="text-right font-medium">{user?.team?.name ?? '—'}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-muted">Last sign in</dt><dd className="text-right font-medium">{user?.lastLoginAt ? exactTime(user.lastLoginAt) : '—'}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-muted">Member since</dt><dd className="text-right font-medium">{user?.memberSince ? exactTime(user.memberSince).split(',')[0] : '—'}</dd></div>
        </dl>
      </Card>

      <Card title="Personal details">
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label="Designation" hint="Example: Sales Manager"><input className="input" maxLength={80} value={designation} onChange={(e) => setDesignation(e.target.value)} /></Field>
            <Field label="Phone"><input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
            <Field label="Email (sign-in)" hint="To change it, ask your admin"><input className="input" value={user?.email ?? ''} readOnly disabled /></Field>
          </div>
          <label className="flex items-center gap-2"><input type="checkbox" checked={emailNotif} onChange={(e) => setEmailNotif(e.target.checked)} /> Email me about new leads, follow-ups and alerts <span className="text-xs text-muted">(in-app alerts are always on)</span></label>
          <div className="flex justify-end"><Button className="btn-primary" loading={save.isPending} disabled={!name.trim()} onClick={() => save.mutate()}>Save</Button></div>
        </div>
      </Card>

      <Card title="What you can do">
        <p className="mb-3 text-xs text-muted">Given by your role: {user?.role.name}</p>
        <ul className="grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
          {abilities.map((a) => (
            <li key={a.label} className={`flex items-center gap-2 ${a.on ? '' : 'text-muted'}`}>
              {a.on ? <Check size={15} className="shrink-0 text-ok" aria-label="Yes" /> : <Minus size={15} className="shrink-0" aria-label="No" />}
              {a.label}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-muted">Need something more? Ask your admin to change your role.</p>
      </Card>

      <Card title="Password">
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); pw.mutate(); }}>
          <Field label="Current password"><input className="input" type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} /></Field>
          <Field label="New password" hint="At least 8 characters with a letter and a number"><input className="input" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></Field>
          <div className="flex justify-end"><Button type="submit" className="btn-primary" loading={pw.isPending} disabled={!cur || !next}>Change password</Button></div>
        </form>
      </Card>
    </div>
  );
}
