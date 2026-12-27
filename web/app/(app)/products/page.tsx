'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Copy } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Card, PageHeader } from '@/components/ui';
import { ListManager, ActiveBadge } from '@/components/ListManager';

const snippet = (productId: string) => `<!-- Put this inside the enquiry form of this product's page -->
<input type="hidden" name="productId" value="${productId}">`;

export default function Products() {
  const { user } = useAuth();
  const isSuper = user?.role.name === 'Super Admin'; // only a Super Admin can add, edit or remove products
  const products = useQuery({ queryKey: ['manage', '/services'], queryFn: () => api.get('/services').then((r) => r.data as any[]) });
  const [selected, setSelected] = useState('');
  const code = selected || products.data?.[0]?.productCode || 'PRODUCT-ID';
  const copy = () => navigator.clipboard.writeText(snippet(code)).then(() => toast.success('Copied'));

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <PageHeader title="Products" subtitle="Each product has its own Product ID. Your website form sends that ID, so every enquiry is stored under the right product. Leads screens show this as “Project”." />
      {isSuper ? (
        <ListManager title="Products" path="/services"
          fields={[{ key: 'productCode', label: 'Product ID', required: true, placeholder: 'e.g. JRQ01 (no spaces)' }, { key: 'name', label: 'Product name', required: true }, { key: 'salesTeam', label: 'Assign', type: 'users', emptyLabel: 'Nobody assigned', hint: 'Tick the sales people who handle this project. New leads of this project go to them.' }, { key: 'isActive', label: 'Active', type: 'checkbox' }]}
          columns={[
            { key: 'productCode', label: 'Product ID', render: (r) => <code className="rounded bg-subtle px-1.5 py-0.5 text-xs font-semibold">{r.productCode}</code> },
            { key: 'name', label: 'Product name' },
            { key: 'salesTeam', label: 'Assign', render: (r) => r.salesTeam?.length
              ? <span className="text-sm" title={r.salesTeam.map((u: any) => u.name).join(', ')}>{r.salesTeam.map((u: any) => u.name).join(', ')}</span>
              : <span className="text-xs text-muted">Not assigned</span> },
            { key: 'enquiries', label: 'Enquiries', render: (r) => <Count path="/enquiries" params={{ serviceId: r.id }} href={`/enquiries?serviceId=${r.id}`} /> },
            { key: 'leads', label: 'Leads', render: (r) => <Count path="/leads" params={{ service: r.id }} href={`/leads?service=${r.id}`} /> },
            { key: 'isActive', label: 'Status', render: (r) => <ActiveBadge row={r} /> },
          ]} />
      ) : (
        <Card title="Products">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs uppercase text-muted"><th className="py-1.5 font-medium">Product ID</th><th className="font-medium">Product name</th><th className="font-medium">Assign</th></tr></thead>
            <tbody>{products.data?.map((p) => (
              <tr key={p.id} className="border-t border-line">
                <td className="py-2"><code>{p.productCode}</code></td><td>{p.name}</td>
                <td>{p.salesTeam?.length ? p.salesTeam.map((u: any) => u.name).join(', ') : <span className="text-xs text-muted">Not assigned</span>}</td>
              </tr>
            ))}</tbody>
          </table>
        </Card>
      )}

      <Card title="Connect your website form">
        <p className="mb-3 text-sm text-muted">Add one hidden line to each product’s enquiry form. Choose the product to get its line:</p>
        <select className="input mb-3 max-w-sm" aria-label="Product" value={code} onChange={(e) => setSelected(e.target.value)}>
          {products.data?.map((p) => <option key={p.id} value={p.productCode}>{p.name} — {p.productCode}</option>)}
        </select>
        <pre className="overflow-auto rounded bg-subtle p-3 text-xs">{snippet(code)}</pre>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <button className="btn-secondary" onClick={copy}><Copy className="h-4 w-4" /> Copy</button>
          <Link href="/settings/forms" className="text-sm text-accent hover:underline">How the website sends the form to the CRM</Link>
        </div>
      </Card>
    </div>
  );
}

function Count({ path, params, href }: { path: string; params: Record<string, number>; href: string }) {
  const q = useQuery({ queryKey: ['product-count', path, params], queryFn: () => api.get(path, { ...params, limit: 1 }).then((r) => r.meta.total as number) });
  return <Link href={href} className="font-medium text-accent hover:underline">{q.data ?? '…'}</Link>;
}
