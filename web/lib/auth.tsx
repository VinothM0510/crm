'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState, ReactNode } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { api, refreshSession, setAccessToken, setAuthLostHandler } from './api';

export type Scope = 'own' | 'team' | 'all';
export interface User {
  id: number;
  uuid: string;
  name: string;
  email: string;
  phone: string | null;
  designation: string | null;
  hasPhoto: boolean;
  lastLoginAt: string | null;
  memberSince: string | null;
  role: { id: number; name: string };
  team: { id: number; name: string } | null;
  mustChangePassword: boolean;
  notificationPrefs: { email?: boolean };
  permissions: Record<string, Scope>;
  /** extra pages given on top of the role */
  pageAccess: string[] | null;
  /** every page this person can open (the role's pages plus extra pages) */
  pages: string[];
}

interface AuthState {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  reload: () => Promise<void>;
  can: (perm: string) => boolean;
  /** any-of */
  canAny: (...perms: string[]) => boolean;
  scope: (perm: string) => Scope | null;
  /** may this person open this menu page? */
  canPage: (page: string) => boolean;
}

const Ctx = createContext<AuthState | null>(null);
const IDLE_LOGOUT_MS = 30 * 60_000;

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    setAuthLostHandler(() => {
      setAccessToken(null);
      setUser(null);
    });
    let cancelled = false;
    refreshSession()
      .then((s) => { if (!cancelled) setUser(s?.user ?? null); })
      .catch(() => undefined)
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; setAuthLostHandler(null); };
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const res = await api.post('/auth/login', { email, password });
    setAccessToken(res.data.accessToken);
    setUser(res.data.user);
  }, []);

  const logout = useCallback(async () => {
    try { await api.post('/auth/logout'); } catch { /* already signed out */ }
    setAccessToken(null);
    setUser(null);
    router.replace('/login');
  }, [router]);

  // Sign out by itself after 30 minutes without any activity (a computer left open must not stay signed in).
  useEffect(() => {
    if (!user) return;
    let timer: ReturnType<typeof setTimeout>;
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => { void logout(); }, IDLE_LOGOUT_MS); };
    const events = ['mousedown', 'keydown', 'touchstart', 'scroll'] as const;
    events.forEach((e) => window.addEventListener(e, arm, { passive: true }));
    arm();
    return () => { clearTimeout(timer); events.forEach((e) => window.removeEventListener(e, arm)); };
  }, [user, logout]);

  const reload = useCallback(async () => {
    const res = await api.get('/auth/me');
    setUser(res.data);
  }, []);

  const value = useMemo<AuthState>(() => ({
    user, loading, login, logout, reload,
    can: (p) => !!user && p in user.permissions,
    canAny: (...ps) => !!user && ps.some((p) => p in user.permissions),
    scope: (p) => user?.permissions[p] ?? null,
    canPage: (page) => !!user && (!user.pages || user.pages.includes(page)),
  }), [user, loading, login, logout, reload]);

  // remember where the user was headed when the session ended
  useEffect(() => {
    if (!loading && !user && pathname && !['/login', '/forgot-password', '/reset-password'].includes(pathname)) {
      router.replace(`/login?next=${encodeURIComponent(pathname)}`);
    }
  }, [loading, user, pathname, router]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth must be used inside <AuthProvider>');
  return v;
}

