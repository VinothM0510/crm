'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import clsx from 'clsx';
import { ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import {
  LayoutDashboard, Users, Inbox, Mail, IndianRupee, Settings, Menu, Search, Bell, Plus, Sun, Moon,
  PanelLeftClose, PanelLeftOpen, LogOut, UserCircle, X, Pin,
} from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/lib/auth';
import { api } from '@/lib/api';
import { MyAvatar } from './MyAvatar';
import { Card, EmptyState, Spinner, useDebounced, useLocalStorage, RelTime } from './ui';
import { LeadFormModal } from './dialogs';
import { VoiceAssistant } from './VoiceAssistant';

interface NavItem { href: string; label: string; page?: string; perm?: string[]; match?: 'exact' | 'prefix' }
interface NavGroup { label: string; icon: ReactNode; items: NavItem[] }

export const NAV: NavGroup[] = [
  { label: 'Home', icon: <LayoutDashboard className="h-4 w-4" />, items: [{ href: '/', label: 'Dashboard', page: 'dashboard', perm: ['dashboard:view'], match: 'exact' }] },
  { label: 'Leads', icon: <Users className="h-4 w-4" />, items: [{ href: '/leads', label: 'All leads', page: 'leads', perm: ['leads:view'] }] },
  { label: 'Sales', icon: <IndianRupee className="h-4 w-4" />, items: [{ href: '/sales', label: 'Sales', page: 'sales', perm: ['leads:view'] }] },
  { label: 'Website', icon: <Inbox className="h-4 w-4" />, items: [{ href: '/enquiries', label: 'Enquiries', page: 'enquiries', perm: ['enquiries:view'] }, { href: '/products', label: 'Products', page: 'products', perm: ['leads:view'] }] },
  { label: 'Email', icon: <Mail className="h-4 w-4" />, items: [{ href: '/communication/campaigns', label: 'Email campaigns', page: 'campaigns', perm: ['campaigns:manage'] }, { href: '/communication', label: 'Email log', page: 'emailLog', perm: ['emails:send', 'templates:manage'], match: 'exact' }, { href: '/communication/templates', label: 'Templates', page: 'templates', perm: ['templates:view', 'templates:manage'] }] },
  {
    label: 'Settings', icon: <Settings className="h-4 w-4" />,
    items: [
      { href: '/settings/forms', label: 'Website forms & API keys', page: 'forms', perm: ['settings:manage'] },
      { href: '/settings/company', label: 'Company & email', page: 'company', perm: ['settings:manage'] },
      { href: '/settings/users', label: 'Users', page: 'users', perm: ['users:manage'] },
      { href: '/settings/backup', label: 'Database backup', page: 'backup', perm: ['settings:manage'] },
    ],
  },
];

/** What a page needs, so that typing its address does not get around the menu. The server checks every request as well. */
const PAGE_RULES: Array<{ href: string; perm?: string[]; page?: string }> = [{ href: '/leads/new', perm: ['leads:create'] }, ...NAV.flatMap((g) => g.items)];
const pageRule = (pathname: string) =>
  PAGE_RULES.filter((r) => pathname === r.href || pathname.startsWith(r.href + '/')).sort((a, b) => b.href.length - a.href.length)[0];

export function AppShell({ children }: { children: ReactNode }) {
  const { user, loading, can, canAny, canPage } = useAuth();
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useLocalStorage('crm.sidebar.collapsed', false);
  const [mobileOpen, setMobileOpen] = useState(false);

  const router = useRouter();
  useEffect(() => setMobileOpen(false), [pathname]);
  // A freshly seeded / admin-reset account must set its own password before doing anything else.
  useEffect(() => {
    if (user?.mustChangePassword && pathname !== '/profile') router.replace('/profile');
  }, [user?.mustChangePassword, pathname, router]);

  const pinned = useQuery({
    queryKey: ['saved-views', 'pinned'], enabled: !!user,
    queryFn: () => api.get('/saved-views', { entityType: 'lead' }).then((r) => (r.data as any[]).filter((v) => v.isPinned)),
  });

  const groups = useMemo(
    () => NAV.map((g) => ({ ...g, items: g.items.filter((i) => (!i.perm || canAny(...i.perm)) && (!i.page || canPage(i.page))) })).filter((g) => g.items.length),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [user],
  );

  if (loading || !user) {
    return <div className="flex h-screen items-center justify-center text-muted" role="status"><Spinner className="mr-2" /> Loading…</div>;
  }

  const rule = pageRule(pathname);
  const allowed = (!rule?.perm || canAny(...rule.perm)) && (!rule?.page || canPage(rule.page));

  const sidebar = (
    <nav aria-label="Main" className="flex h-full flex-col overflow-y-auto py-3">
      {groups.map((g) => (
        <div key={g.label} className="mb-3 px-2">
          {!collapsed && <div className="mb-1 flex items-center gap-1.5 px-2 text-[11px] font-semibold uppercase tracking-wider text-muted">{g.label}</div>}
          {g.items.map((i) => {
            const active = i.match === 'exact' ? pathname === i.href : pathname === i.href || pathname.startsWith(i.href + '/');
            return (
              <Link key={i.href} href={i.href} title={collapsed ? `${g.label}: ${i.label}` : undefined}
                className={clsx('flex items-center gap-2 rounded-md px-2 py-1.5 text-sm', active ? 'bg-accent-soft font-medium text-accent' : 'text-fg/80 hover:bg-subtle')}>
                {collapsed ? g.icon : <span className="truncate pl-1">{i.label}</span>}
              </Link>
            );
          })}
          {g.label === 'Leads' && !collapsed && pinned.data?.map((v: any) => (
            <Link key={v.id} href={`/leads?viewId=${v.id}`} className="flex items-center gap-1.5 rounded-md px-2 py-1.5 pl-3 text-sm text-fg/80 hover:bg-subtle"><Pin className="h-3 w-3 text-muted" /><span className="truncate">{v.name}</span></Link>
          ))}
        </div>
      ))}
    </nav>
  );

  return (
    <div className="flex h-screen overflow-hidden">
      {/* desktop sidebar */}
      <aside className={clsx('hidden shrink-0 border-r border-line bg-surface lg:block', collapsed ? 'w-14' : 'w-60')}>
        <div className="flex h-12 items-center justify-between border-b border-line px-3">
          {!collapsed && <span className="text-base font-semibold text-accent">CRM</span>}
          <button className="btn-ghost p-1" onClick={() => setCollapsed(!collapsed)} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
            {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
          </button>
        </div>
        <div className="h-[calc(100%-3rem)]">{sidebar}</div>
      </aside>

      {/* mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden" onMouseDown={() => setMobileOpen(false)}>
          <div className="absolute inset-0 bg-black/40" />
          <aside className="absolute inset-y-0 left-0 w-64 bg-surface shadow-pop" onMouseDown={(e) => e.stopPropagation()}>
            <div className="flex h-12 items-center justify-between border-b border-line px-3">
              <span className="font-semibold text-accent">CRM</span>
              <button className="btn-ghost p-1" onClick={() => setMobileOpen(false)} aria-label="Close menu"><X className="h-4 w-4" /></button>
            </div>
            <div className="h-[calc(100%-3rem)]">{sidebar}</div>
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar onMenu={() => setMobileOpen(true)} canCreateLead={can('leads:create')} />
        <main id="main" className="flex-1 overflow-y-auto p-4 lg:p-6">
          {allowed ? children : <Card><EmptyState title="You do not have access to this page" hint={`Your role is ${user.role.name}. Ask an administrator if you need it.`} action={<Link href="/leads" className="btn-primary">Go to All leads</Link>} /></Card>}
        </main>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------
function TopBar({ onMenu, canCreateLead }: { onMenu: () => void; canCreateLead: boolean }) {
  const { user, logout } = useAuth();
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [adding, setAdding] = useState(false);
  const [menu, setMenu] = useState<null | 'user' | 'bell'>(null);
  const router = useRouter();

  useEffect(() => {
    try {
      const t = localStorage.getItem('crm.theme') === 'dark' ? 'dark' : 'light';
      setTheme(t);
      document.documentElement.dataset.theme = t;
    } catch { /* ignore */ }
  }, []);
  const toggleTheme = () => {
    const t = theme === 'dark' ? 'light' : 'dark';
    setTheme(t);
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem('crm.theme', t); } catch { /* ignore */ }
  };

  // close dropdowns on outside click
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (!barRef.current?.contains(e.target as Node)) setMenu(null); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);

  return (
    <header ref={barRef} className="relative z-30 flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface px-3 lg:px-4">
      <button className="btn-ghost p-1.5 lg:hidden" onClick={onMenu} aria-label="Open menu"><Menu className="h-5 w-5" /></button>
      <GlobalSearch />
      <div className="ml-auto flex items-center gap-1">
        <VoiceAssistant />
        {canCreateLead && (
          <button className="btn-primary px-2.5 py-1.5" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /><span className="hidden sm:inline">Add lead</span></button>
        )}
        <Notifications open={menu === 'bell'} onToggle={() => setMenu(menu === 'bell' ? null : 'bell')} />
        <button className="btn-ghost p-1.5" onClick={toggleTheme} aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}>
          {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>
        <div className="relative">
          <button className="flex items-center gap-2 rounded-md p-1 hover:bg-subtle" onClick={() => setMenu(menu === 'user' ? null : 'user')} aria-haspopup="menu" aria-expanded={menu === 'user'}>
            <MyAvatar size={28} />
          </button>
          {menu === 'user' && (
            <div role="menu" className="card absolute right-0 mt-1 w-56 p-1 shadow-pop">
              <div className="border-b border-line px-3 py-2"><div className="font-medium">{user?.name}</div><div className="text-xs text-muted">{user?.role.name}{user?.team ? ` · ${user.team.name}` : ''}</div></div>
              <button role="menuitem" className="flex w-full items-center gap-2 rounded px-3 py-2 text-left hover:bg-subtle" onClick={() => { setMenu(null); router.push('/profile'); }}><UserCircle className="h-4 w-4" /> My profile</button>
              <button role="menuitem" className="flex w-full items-center gap-2 rounded px-3 py-2 text-left hover:bg-subtle" onClick={() => void logout()}><LogOut className="h-4 w-4" /> Sign out</button>
            </div>
          )}
        </div>
      </div>
      <LeadFormModal open={adding} onClose={() => setAdding(false)} />
    </header>
  );
}

// ------------------------------------------------------------------------------------------------
function GlobalSearch() {
  const [q, setQ] = useState('');
  const dq = useDebounced(q, 250);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const router = useRouter();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) && !t.isContentEditable) {
        e.preventDefault();
        ref.current?.focus();
      }
    };
    const click = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', click);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', click); };
  }, []);

  const res = useQuery({ queryKey: ['search', dq], enabled: dq.trim().length >= 2, queryFn: () => api.get('/search', { q: dq }).then((r) => r.data) });
  const go = (href: string) => { setOpen(false); setQ(''); router.push(href); };
  const d = res.data;
  const none = d && !d.leads.length;

  return (
    <div ref={box} className="relative w-full max-w-md">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
      <input ref={ref} className="input pl-8 pr-8" placeholder="Search leads…  ( / )" aria-label="Global search" value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={(e) => { if (e.key === 'Escape') { setOpen(false); ref.current?.blur(); } }} />
      {open && dq.trim().length >= 2 && (
        <div className="card absolute left-0 right-0 mt-1 max-h-96 overflow-y-auto p-1 shadow-pop">
          {res.isLoading && <div className="p-3 text-muted"><Spinner /></div>}
          {none && <div className="p-3 text-sm text-muted">No results for “{dq}”.</div>}
          {d?.leads.length > 0 && <Group title="Leads" items={d.leads.map((l: any) => ({ id: l.id, label: l.title, sub: `${l.firstName} ${l.lastName ?? ''} · ${l.status}`, href: `/leads/${l.id}` }))} go={go} />}
        </div>
      )}
    </div>
  );
}

function Group({ title, items, go }: { title: string; items: Array<{ id: number; label: string; sub?: string; href: string }>; go: (h: string) => void }) {
  return (
    <div className="mb-1">
      <div className="px-3 pt-2 text-[11px] font-semibold uppercase tracking-wider text-muted">{title}</div>
      {items.map((i) => (
        <button key={i.id} className="block w-full rounded px-3 py-1.5 text-left hover:bg-subtle" onClick={() => go(i.href)}>
          <div className="truncate font-medium">{i.label}</div>
          {i.sub && <div className="truncate text-xs text-muted">{i.sub}</div>}
        </button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------
function Notifications({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const qc = useQueryClient();
  const router = useRouter();
  const q = useQuery({ queryKey: ['notifications'], queryFn: () => api.get('/notifications', { limit: 20 }), refetchInterval: 30_000 });
  const unread = q.data?.meta?.unread ?? 0;
  const readAll = useMutation({ mutationFn: () => api.post('/notifications/read-all'), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }) });
  const readOne = useMutation({ mutationFn: (id: number) => api.patch(`/notifications/${id}/read`), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }) });

  // toast newly arrived notifications
  const seen = useRef<number | null>(null);
  useEffect(() => {
    const top = q.data?.data?.[0];
    if (!top) return;
    if (seen.current !== null && top.id > seen.current && !top.readAt) toast(top.title, { description: top.body ?? undefined });
    seen.current = Math.max(seen.current ?? 0, top.id);
  }, [q.data]);

  return (
    <div className="relative">
      <button className="btn-ghost relative p-1.5" onClick={onToggle} aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`} aria-haspopup="menu" aria-expanded={open}>
        <Bell className="h-4 w-4" />
        {unread > 0 && <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-bold text-white">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div className="card absolute right-0 mt-1 w-80 shadow-pop sm:w-96">
          <div className="flex items-center justify-between border-b border-line px-3 py-2"><span className="font-semibold">Notifications</span>
            {unread > 0 && <button className="text-xs text-accent hover:underline" onClick={() => readAll.mutate()}>Mark all read</button>}</div>
          <div className="max-h-96 overflow-y-auto">
            {q.data?.data?.length === 0 && <p className="p-6 text-center text-sm text-muted">You are all caught up.</p>}
            {q.data?.data?.map((n: any) => (
              <button key={n.id} className={clsx('block w-full border-b border-line px-3 py-2.5 text-left last:border-0 hover:bg-subtle', !n.readAt && 'bg-accent-soft/40')}
                onClick={() => { if (!n.readAt) readOne.mutate(n.id); onToggle(); if (n.link) router.push(n.link); }}>
                <div className="flex items-start gap-2">{!n.readAt && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-accent" aria-label="Unread" />}
                  <div className="min-w-0"><div className="truncate font-medium">{n.title}</div>{n.body && <div className="truncate text-xs text-muted">{n.body}</div>}<RelTime date={n.createdAt} className="text-xs text-muted" /></div></div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}


