'use client';

import { Suspense, useState } from 'react';
import Link from 'next/link';
import { useSearchParams, useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api';
import { Button, Field } from '@/components/ui';

function Form() {
  const params = useSearchParams();
  const router = useRouter();
  const [email, setEmail] = useState(params.get('email') ?? '');
  const [otp, setOtp] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState('');

  async function resend() {
    if (!email) { setError('Type your email first'); return; }
    setResending(true); setError('');
    try { await api.post('/auth/forgot-password', { email }); toast.success('A new code was sent to your email'); }
    catch (err) { setError((err as ApiError).message); } finally { setResending(false); }
  }

  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <form className="card w-full max-w-sm space-y-4 p-6" onSubmit={async (e) => {
        e.preventDefault(); setError('');
        if (password !== confirm) { setError('The two passwords are not the same'); return; }
        setBusy(true);
        try { await api.post('/auth/reset-password', { email, otp, password }); toast.success('Password updated. Please sign in.'); router.replace('/login'); }
        catch (err) { const ae = err as ApiError; setError(ae.fieldErrors?.password ?? ae.fieldErrors?.otp ?? ae.message); } finally { setBusy(false); }
      }}>
        <h1 className="text-xl font-semibold">Enter code and new password</h1>
        <p className="text-sm text-muted">If this email has an account, a 6-digit code was sent to it. The code works for 10 minutes.</p>
        <Field label="Email"><input className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="6-digit code">
          <input className="input tracking-[0.4em]" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required value={otp}
            onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))} autoFocus={!!email} />
        </Field>
        <Field label="New password" hint="At least 10 characters with a small letter, a capital letter and a number">
          <input className="input" type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Field label="Confirm new password">
          <input className="input" type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </Field>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <Button type="submit" className="btn-primary w-full" loading={busy} disabled={otp.length !== 6}>Update password</Button>
        <div className="flex justify-between text-sm">
          <button type="button" className="text-accent hover:underline disabled:opacity-50" onClick={resend} disabled={resending}>Send code again</button>
          <Link href="/login" className="text-accent hover:underline">Back to sign in</Link>
        </div>
      </form>
    </main>
  );
}

export default function ResetPassword() {
  return <Suspense><Form /></Suspense>;
}
