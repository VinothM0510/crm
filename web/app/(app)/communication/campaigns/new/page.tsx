'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api';
import { useTemplates } from '@/lib/hooks';
import { Button, Card, Field, PageHeader } from '@/components/ui';
import { AudiencePicker, AudienceFilters } from '@/components/CampaignAudience';
import { EmailPreview } from '@/components/EmailPreview';
import { useQuery } from '@tanstack/react-query';

const VARIABLES = ['{{first_name}}', '{{name}}', '{{project}}', '{{owner_name}}', '{{company_name}}'];

export default function NewCampaign() {
  const router = useRouter();
  const templates = useTemplates();
  const [name, setName] = useState('');
  const [templateId, setTemplateId] = useState<number | ''>('');
  const [subject, setSubject] = useState('');
  const [bodyHtml, setBodyHtml] = useState('');
  const [filters, setFilters] = useState<AudienceFilters>({ mainSource: 'Digital Marketing' });

  const chooseTemplate = (id: string) => {
    if (!id) { setTemplateId(''); return; }
    const t = templates.data?.find((x: any) => String(x.id) === id);
    setTemplateId(Number(id));
    if (t) { setSubject(t.subject); setBodyHtml(t.bodyHtml); if (!name) setName(t.name.replace(/^Campaign:\s*/, '')); }
  };

  const rendered = useQuery({
    queryKey: ['campaign-render', subject, bodyHtml],
    enabled: !!subject && !!bodyHtml,
    queryFn: () => api.post('/campaigns/preview', { filters, subject, bodyHtml }).then((r) => r.data.rendered as { subject: string; html: string } | null),
    placeholderData: (p) => p,
  });

  const create = useMutation({
    mutationFn: () => api.post('/campaigns', { name, templateId: templateId || undefined, subject, bodyHtml, filters }),
    onSuccess: (r) => { toast.success('Draft saved. Review it, send a test, then send.'); router.push(`/communication/campaigns/${r.data.id}`); },
    onError: (e) => toast.error((e as ApiError).message),
  });

  const sorted = [...(templates.data ?? [])].sort((a: any, b: any) => (b.category === 'campaign' ? 1 : 0) - (a.category === 'campaign' ? 1 : 0));
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader breadcrumb={<><Link href="/communication/campaigns" className="hover:underline">Email campaigns</Link> / New</>} title="New email campaign" subtitle="Step 1 – who gets it · Step 2 – what it says · Step 3 – review, test and send." />

      <Card title="1. Who should receive it?"><AudiencePicker filters={filters} onChange={setFilters} templateId={templateId || undefined} subject={subject} bodyHtml={bodyHtml} /></Card>

      <Card title="2. What should it say?">
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Campaign name (only you see this)" required><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Software Solution – November site visit" /></Field>
            <Field label="Start from a template">
              <select className="input" value={templateId} onChange={(e) => chooseTemplate(e.target.value)}>
                <option value="">Write my own…</option>
                {sorted.map((t: any) => <option key={t.id} value={t.id}>{t.category === 'campaign' ? '★ ' : ''}{t.name}</option>)}
              </select>
            </Field>
          </div>
          <Field label="Subject" required><input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Visit {{project}} this weekend, {{first_name}}" /></Field>
          <Field label="Message (HTML allowed)" required hint={`Fill-in fields: ${VARIABLES.join('  ')}. An unsubscribe link is added automatically at the bottom.`}>
            <textarea className="input min-h-[190px] font-mono text-xs" value={bodyHtml} onChange={(e) => setBodyHtml(e.target.value)} placeholder="<p>Dear {{first_name}},</p><p>Thank you for your interest in <strong>{{project}}</strong>…</p>" />
          </Field>
          {rendered.data && (
            <div><div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Preview (with an example recipient)</div><EmailPreview subject={rendered.data.subject} html={rendered.data.html} /></div>
          )}
        </div>
      </Card>

      <div className="flex justify-end gap-2">
        <Link href="/communication/campaigns" className="btn-secondary">Cancel</Link>
        <Button className="btn-primary" loading={create.isPending} disabled={!name.trim() || !subject.trim() || !bodyHtml.trim()} onClick={() => create.mutate()}>Save draft &amp; review →</Button>
      </div>
    </div>
  );
}
