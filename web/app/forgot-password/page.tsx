'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { Button, Field } from '@/components/ui';

export default function ForgotPassword() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <form className="card w-full max-w-sm space-y-4 p-6" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setError('');
        try {
          await api.post('/auth/forgot-password', { email });
          router.push(`/reset-password?email=${encodeURIComponent(email.trim())}&sent=1`);
        } catch (err) { setError((err as ApiError).message); } finally { setBusy(false); }
      }}>
        <h1 className="text-xl font-semibold">Forgot password</h1>
        <p className="text-sm text-muted">Enter your email. We will send a 6-digit code to it.</p>
        <Field label="Email"><input className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus /></Field>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <Button type="submit" className="btn-primary w-full" loading={busy}>Send code</Button>
        <p className="text-center text-sm"><Link href="/login" className="text-accent hover:underline">Back to sign in</Link></p>
      </form>
    </main>
  );
}
