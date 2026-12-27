'use client';

import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useAuth } from '@/lib/auth';
import { ApiError } from '@/lib/api';
import { Button, Field } from '@/components/ui';

const schema = z.object({ email: z.string().trim().email('Enter your work email'), password: z.string().min(1, 'Enter your password') });

function LoginForm() {
  const { login, user, loading } = useAuth();
  const router = useRouter();
  const next = useSearchParams().get('next') || '/';
  const [error, setError] = useState('');
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema) });

  useEffect(() => { if (!loading && user) router.replace(next.startsWith('/') ? next : '/'); }, [loading, user, next, router]);

  const onSubmit = async (v: z.infer<typeof schema>) => {
    setError('');
    try {
      await login(v.email, v.password);
    } catch (e) {
      setError((e as ApiError).message || 'Could not sign in');
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <form onSubmit={handleSubmit(onSubmit)} className="card w-full max-w-sm space-y-4 p-6" noValidate>
        <div><h1 className="text-xl font-semibold text-accent">Website CRM</h1><p className="text-sm text-muted">Sign in to continue</p></div>
        {error && <div role="alert" className="rounded-md bg-danger-soft p-3 text-sm text-danger">{error}</div>}
        <Field label="Email" error={errors.email?.message}><input className="input" type="email" autoComplete="username" autoFocus {...register('email')} /></Field>
        <Field label="Password" error={errors.password?.message}><input className="input" type="password" autoComplete="current-password" {...register('password')} /></Field>
        <Button type="submit" className="btn-primary w-full" loading={isSubmitting}>Sign in</Button>
        <p className="text-center text-sm"><Link href="/forgot-password" className="text-accent hover:underline">Forgot password?</Link></p>
      </form>
    </main>
  );
}

export default function LoginPage() {
  return <Suspense><LoginForm /></Suspense>;
}
