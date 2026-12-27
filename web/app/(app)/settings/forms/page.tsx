'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Copy, Plus } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { useServices, useSources, useTemplates } from '@/lib/hooks';
import { Badge, Button, Card, ConfirmModal, Field, Modal, PageHeader, RelTime } from '@/components/ui';

const SNIPPET = (formKey: string) => `// app/api/enquiry/route.ts  (Next.js route handler — runs on the server, so the API key never reaches the browser)
export async function POST(req: Request) {
  const body = await req.json();
  const res = await fetch(\`\${process.env.CRM_URL}/api/v1/public/enquiries\`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': process.env.CRM_API_KEY!,
      'Idempotency-Key': body.submissionId,            // prevents double submits
    },
    body: JSON.stringify({
      ...body,
      formKey: '${formKey}',
      clientIp: req.headers.get('x-forwarded-for')?.split(',')[0]?.trim(),
      clientUserAgent: req.headers.get('user-agent'),
    }),
  });
  return new Response(await res.text(), { status: res.status, headers: { 'Content-Type': 'application/json' } });
}

// In the form, send: name, email, phone, countryCode, message, productId (from the Products screen),
// consent: { given: true, policyVersion: 'v1' }, pageUrl, landingPage, referrer, utm_source/medium/campaign…,
// gclid, fbclid, captchaToken (Turnstile) and an empty hidden field named "_hp" (honeypot).`;

/** Where the website sends enquiries. A live server sets NEXT_PUBLIC_API_URL to its own https address. */
const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:4000';
const POST_URL = `${API_BASE}/api/v1/public/enquiries`;

export default function Forms() {
  const qc = useQueryClient();
  const forms = useQuery({ queryKey: ['forms'], queryFn: () => api.get('/forms').then((r) => r.data as any[]) });
  const keys = useQuery({ queryKey: ['api-keys'], queryFn: () => api.get('/api-keys').then((r) => r.data as any[]) });
  const sources = useSources(); const services = useServices(); const templates = useTemplates();
  const [edit, setEdit] = useState<any | null>(null);
  const [f, setF] = useState<any>({});
  const [newKey, setNewKey] = useState<{ name: string; origins: string } | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [revoke, setRevoke] = useState<any>(null);
  const [snippet, setSnippet] = useState<string | null>(null);
  // the key created during this visit, so the POST example can show it (it is never stored or shown again)
  const [freshKey, setFreshKey] = useState('');
  const [apiForm, setApiForm] = useState('');
  const [apiProject, setApiProject] = useState('');
  const formKey = apiForm || forms.data?.find((x) => x.isActive)?.formKey || 'contact-us';
  const productId = apiProject || (services.data?.[0] as any)?.productCode || 'PR001';
  const key = freshKey || 'YOUR_API_KEY';
  const body = JSON.stringify({ formKey, name: 'Asha Kumar', email: 'asha@example.com', phone: '9876543210', productId, heardFrom: 'Instagram', message: 'I want details' }, null, 2);
  const request = `POST ${POST_URL}\nContent-Type: application/json\nX-API-Key: ${key}\n\n${body}`;
  const curl = `curl -X POST ${POST_URL} \\\n  -H "Content-Type: application/json" \\\n  -H "X-API-Key: ${key}" \\\n  -d '${body.replace(/\n\s*/g, '')}'`;

  const open = (x?: any) => { setEdit(x ?? {}); setF(x ? { name: x.name, site: x.site ?? '', defaultSourceId: x.defaultSourceId ?? '', defaultServiceId: x.defaultServiceId ?? '', autoReplyTemplateId: x.autoReplyTemplateId ?? '', isActive: !!x.isActive } : { name: '', site: '', formKey: '', defaultSourceId: '', defaultServiceId: '', autoReplyTemplateId: '', isActive: true }); };
  const num = (v: any) => (v ? Number(v) : null);
  const save = useMutation({
    mutationFn: () => { const b: any = { name: f.name, site: f.site || null, defaultSourceId: num(f.defaultSourceId), defaultServiceId: num(f.defaultServiceId), autoReplyTemplateId: num(f.autoReplyTemplateId), isActive: f.isActive }; if (!edit?.id && f.formKey) b.formKey = f.formKey; return edit?.id ? api.patch(`/forms/${edit.id}`, b) : api.post('/forms', b); },
    onSuccess: () => { toast.success('Form saved'); qc.invalidateQueries(); setEdit(null); }, onError: (e) => toast.error((e as ApiError).fieldErrors.formKey ?? (e as ApiError).message),
  });
  const createKey = useMutation({
    mutationFn: () => api.post('/api-keys', { name: newKey!.name, allowedOrigins: newKey!.origins.split(/[\s,]+/).filter(Boolean) }),
    onSuccess: (r) => { setShown(r.data.key); setFreshKey(r.data.key); setNewKey(null); qc.invalidateQueries(); }, onError: (e) => toast.error((e as ApiError).message),
  });
  const revokeKey = useMutation({ mutationFn: () => api.del(`/api-keys/${revoke.id}`), onSuccess: () => { toast.success('Key revoked'); qc.invalidateQueries(); setRevoke(null); } });
  const copy = (t: string) => navigator.clipboard.writeText(t).then(() => toast.success('Copied'));

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="Website forms & API keys" subtitle="Every form on every site posts to one endpoint: POST /api/v1/public/enquiries" />
      <Card title="POST API for your website form" actions={<button className="btn-primary py-1" onClick={() => setNewKey({ name: '', origins: '' })}><Plus className="h-4 w-4" /> Create API key</button>}>
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2"><span className="w-20 font-medium">URL</span><Badge tone="info">POST</Badge><code className="flex-1 break-all rounded bg-subtle px-2 py-1 text-xs">{POST_URL}</code><button className="btn-secondary py-1" onClick={() => copy(POST_URL)}><Copy className="h-4 w-4" /> Copy URL</button></div>
          <div className="flex flex-wrap items-center gap-2"><span className="w-20 font-medium">API key</span>
            {freshKey
              ? <><code className="flex-1 break-all rounded bg-subtle px-2 py-1 text-xs">{freshKey}</code><button className="btn-secondary py-1" onClick={() => copy(freshKey)}><Copy className="h-4 w-4" /> Copy key</button></>
              : <span className="text-muted">For safety a key is shown only once. Press “Create API key” and it appears here.</span>}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Form"><select className="input" value={formKey} onChange={(e) => setApiForm(e.target.value)}>{forms.data?.map((x) => <option key={x.id} value={x.formKey}>{x.name}</option>)}</select></Field>
            <Field label="Project"><select className="input" value={productId} onChange={(e) => setApiProject(e.target.value)}>{(services.data as any[] | undefined)?.map((s) => <option key={s.id} value={s.productCode}>{s.name} ({s.productCode})</option>)}</select></Field>
          </div>
          <pre className="overflow-auto rounded bg-subtle p-3 text-xs">{request}</pre>
          <div className="flex flex-wrap gap-2">
            <button className="btn-secondary" onClick={() => copy(request)}><Copy className="h-4 w-4" /> Copy request</button>
            <button className="btn-secondary" onClick={() => copy(curl)}><Copy className="h-4 w-4" /> Copy as cURL</button>
          </div>
          <p className="text-xs text-muted">Required: formKey, name, and email or phone. Keep the API key on your website’s server, never in the page code. A website on another computer or hosting can reach this only after the CRM is online.</p>
        </div>
      </Card>

      <Card title="Forms" actions={<button className="btn-primary py-1" onClick={() => open()}><Plus className="h-4 w-4" /> Add form</button>}>
        <table className="w-full text-sm"><thead><tr className="text-left text-xs uppercase text-muted"><th className="py-1.5">Form</th><th>Key</th><th>Defaults</th><th>Enquiries</th><th>Last</th><th /></tr></thead>
          <tbody>{forms.data?.map((x) => (
            <tr key={x.id} className="border-t border-line"><td className="py-2"><div className="font-medium">{x.name} {!x.isActive && <Badge>Off</Badge>}</div><div className="text-xs text-muted">{x.site}</div></td>
              <td><code className="rounded bg-subtle px-1.5 py-0.5 text-xs">{x.formKey}</code></td><td className="text-xs">{[x.defaultSourceName, x.defaultServiceName].filter(Boolean).join(' · ') || '—'}</td><td>{x.enquiryCount}</td><td><RelTime date={x.lastEnquiryAt} className="text-xs text-muted" /></td>
              <td className="text-right"><button className="btn-ghost py-1" onClick={() => setSnippet(x.formKey)}>Integrate</button><button className="btn-ghost py-1" onClick={() => open(x)}>Edit</button></td></tr>))}</tbody></table>
      </Card>

      <Card title="API keys" actions={<button className="btn-primary py-1" onClick={() => setNewKey({ name: '', origins: '' })}><Plus className="h-4 w-4" /> New key</button>}>
        <p className="mb-3 text-sm text-muted">Use one key per website. Keep it on your website’s server. If you also allow browser calls, list the allowed origins.</p>
        <table className="w-full text-sm"><thead><tr className="text-left text-xs uppercase text-muted"><th className="py-1.5">Name</th><th>Key</th><th>Allowed origins</th><th>Last used</th><th /></tr></thead>
          <tbody>{keys.data?.map((k) => (
            <tr key={k.id} className="border-t border-line"><td className="py-2 font-medium">{k.name} {k.revokedAt && <Badge tone="danger">Revoked</Badge>}</td><td><code className="text-xs">{k.keyPrefix}…</code></td><td className="text-xs">{k.allowedOrigins?.length ? k.allowedOrigins.join(', ') : 'Any (server-to-server)'}</td><td><RelTime date={k.lastUsedAt} className="text-xs text-muted" /></td>
              <td className="text-right">{!k.revokedAt && <button className="btn-ghost py-1 text-danger" onClick={() => setRevoke(k)}>Revoke</button>}</td></tr>))}</tbody></table>
      </Card>

      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? 'Edit form' : 'Add form'} footer={<><button className="btn-secondary" onClick={() => setEdit(null)}>Cancel</button><Button className="btn-primary" loading={save.isPending} disabled={!f.name} onClick={() => save.mutate()}>Save</Button></>}>
        <div className="space-y-3">
          <Field label="Form name" required><input className="input" value={f.name ?? ''} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Site"><input className="input" value={f.site ?? ''} onChange={(e) => setF({ ...f, site: e.target.value })} placeholder="www.example.com" /></Field>
          {!edit?.id && <Field label="Form key" hint="Sent by the website as formKey. Leave empty to generate."><input className="input" value={f.formKey ?? ''} onChange={(e) => setF({ ...f, formKey: e.target.value })} /></Field>}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Default source"><select className="input" value={f.defaultSourceId ?? ''} onChange={(e) => setF({ ...f, defaultSourceId: e.target.value })}><option value="">—</option>{sources.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
            <Field label="Default project"><select className="input" value={f.defaultServiceId ?? ''} onChange={(e) => setF({ ...f, defaultServiceId: e.target.value })}><option value="">—</option>{services.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
          </div>
          <Field label="Acknowledgement email"><select className="input" value={f.autoReplyTemplateId ?? ''} onChange={(e) => setF({ ...f, autoReplyTemplateId: e.target.value })}><option value="">Automatic (project-specific or generic)</option>{templates.data?.map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
          <label className="flex items-center gap-2"><input type="checkbox" checked={!!f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Accepting submissions</label>
        </div>
      </Modal>
      <Modal open={!!newKey} onClose={() => setNewKey(null)} title="New API key" footer={<><button className="btn-secondary" onClick={() => setNewKey(null)}>Cancel</button><Button className="btn-primary" loading={createKey.isPending} disabled={!newKey?.name} onClick={() => createKey.mutate()}>Create key</Button></>}>
        {newKey && <div className="space-y-3"><Field label="Name" required><input className="input" value={newKey.name} onChange={(e) => setNewKey({ ...newKey, name: e.target.value })} placeholder="Marketing website" /></Field>
          <Field label="Allowed origins (optional)" hint="Space or comma separated, e.g. https://www.example.com — only needed if browsers call the API directly"><input className="input" value={newKey.origins} onChange={(e) => setNewKey({ ...newKey, origins: e.target.value })} /></Field></div>}
      </Modal>
      <Modal open={!!shown} onClose={() => setShown(null)} title="Copy your API key now" footer={<button className="btn-primary" onClick={() => setShown(null)}>I have saved it</button>}>
        <p className="mb-2 text-sm text-warn">This is the only time the full key is shown. Store it as a server-side environment variable.</p>
        <div className="flex items-center gap-2"><code className="block flex-1 break-all rounded bg-subtle p-2 text-xs">{shown}</code><button className="btn-secondary" onClick={() => shown && copy(shown)} aria-label="Copy key"><Copy className="h-4 w-4" /></button></div>
      </Modal>
      <Modal open={!!snippet} onClose={() => setSnippet(null)} title="Connect your website form" wide>
        <pre className="max-h-96 overflow-auto rounded bg-subtle p-3 text-xs">{snippet && SNIPPET(snippet)}</pre>
        <button className="btn-secondary mt-2" onClick={() => snippet && copy(SNIPPET(snippet))}><Copy className="h-4 w-4" /> Copy code</button>
      </Modal>
      <ConfirmModal open={!!revoke} onClose={() => setRevoke(null)} danger confirmLabel="Revoke" title={`Revoke “${revoke?.name}”?`} loading={revokeKey.isPending} onConfirm={() => revokeKey.mutate()} message="Websites using this key will stop delivering enquiries immediately." />
    </div>
  );
}
