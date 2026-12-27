'use client';

import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Card, PageHeader } from '@/components/ui';
import { LeadForm } from '@/components/dialogs';

export default function NewLead() {
  const router = useRouter();
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader breadcrumb={<><Link href="/leads" className="hover:underline">Leads</Link> / New</>} title="Add lead" subtitle="For phone, WhatsApp, walk-in and referral enquiries. Website forms create leads automatically." />
      <Card><LeadForm onCancel={() => router.back()} onDone={(id) => router.push(`/leads/${id}`)} /></Card>
    </div>
  );
}
