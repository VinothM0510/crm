'use client';

import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api';
import { useAppSettings } from '@/lib/hooks';
import { Button, Card, Field, PageHeader } from '@/components/ui';

export default function CompanySettings() {
  const qc = useQueryClient();
  const s = useAppSettings();
  const [f, setF] = useState<any>(null);
  useEffect(() => { if (s.data && !f) setF(JSON.parse(JSON.stringify(s.data))); }, [s.data, f]);
  const save = useMutation({
    mutationFn: () => { const { businessHours, ...rest } = f; return api.patch('/settings', { ...rest, business_hours: businessHours }); },
    onSuccess: () => { toast.success('Settings saved'); qc.invalidateQueries(); },
    onError: (e) => toast.error((e as ApiError).message),
  });
  if (!f) return null;
  const set = (section: string, key: string, v: any) => setF({ ...f, [section]: { ...f[section], [key]: v } });
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title="Company & email" actions={<Button className="btn-primary" loading={save.isPending} onClick={() => save.mutate()}>Save changes</Button>} />
      <Card title="Company profile">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Company name"><input className="input" value={f.company.name} onChange={(e) => set('company', 'name', e.target.value)} /></Field>
          <Field label="Website"><input className="input" value={f.company.website ?? ''} onChange={(e) => set('company', 'website', e.target.value)} /></Field>
          <Field label="Support email"><input className="input" type="email" value={f.company.supportEmail ?? ''} onChange={(e) => set('company', 'supportEmail', e.target.value)} /></Field>
          <Field label="Time zone" hint="e.g. Asia/Kolkata"><input className="input" value={f.company.timezone} onChange={(e) => set('company', 'timezone', e.target.value)} placeholder="Asia/Kolkata" /></Field>
          <Field label="Currency"><input className="input" maxLength={3} value={f.company.currency} onChange={(e) => set('company', 'currency', e.target.value.toUpperCase())} /></Field>
        </div>
      </Card>
      <Card title="Printed on invoices">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Phone"><input className="input" value={f.company.phone ?? ''} onChange={(e) => set('company', 'phone', e.target.value)} /></Field>
          <Field label="GSTIN"><input className="input" value={f.company.gstNo ?? ''} onChange={(e) => set('company', 'gstNo', e.target.value)} /></Field>
          <Field label="RERA number"><input className="input" value={f.company.reraNo ?? ''} onChange={(e) => set('company', 'reraNo', e.target.value)} /></Field>
        </div>
        <div className="mt-3"><Field label="Company address"><textarea className="input min-h-[70px]" value={f.company.address ?? ''} onChange={(e) => set('company', 'address', e.target.value)} /></Field></div>
      </Card>
      <Card title="Leads & privacy">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="High-value threshold" hint="Managers are copied above this value"><input className="input" type="number" min={0} value={f.leads.highValueThreshold} onChange={(e) => set('leads', 'highValueThreshold', Number(e.target.value))} /></Field>
          <Field label="Default phone country" hint="ISO code, e.g. IN"><input className="input" maxLength={2} value={f.leads.defaultCountry} onChange={(e) => set('leads', 'defaultCountry', e.target.value.toUpperCase())} /></Field>
          <Field label="Privacy policy version" hint="Stored with each enquiry's consent"><input className="input" value={f.leads.privacyPolicyVersion} onChange={(e) => set('leads', 'privacyPolicyVersion', e.target.value)} /></Field>
        </div>
      </Card>
      <Card title="Email sender">
        <div className="grid gap-3 sm:grid-cols-2"><Field label="From name"><input className="input" value={f.email.fromName} onChange={(e) => set('email', 'fromName', e.target.value)} /></Field><Field label="Reply-to"><input className="input" type="email" value={f.email.replyTo ?? ''} onChange={(e) => set('email', 'replyTo', e.target.value)} /></Field></div>
        <p className="mt-2 text-xs text-muted">The SMTP / provider credentials are server environment variables (see the README), not editable here.</p>
      </Card>
    </div>
  );
}

