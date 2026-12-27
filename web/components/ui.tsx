'use client';

import clsx from 'clsx';
import { ReactNode, useEffect, useRef, useState, ButtonHTMLAttributes } from 'react';
import { X, ChevronLeft, ChevronRight, Loader2, Inbox } from 'lucide-react';
import { exactTime, relTime } from '@/lib/format';
import { STATUS_TONE, PRIORITY_TONE } from '@/lib/constants';

// ---------------------------------------------------------------- badges (colour + text, never colour alone)
const TONES: Record<string, string> = {
  neutral: 'bg-subtle text-muted',
  info: 'bg-info-soft text-info',
  ok: 'bg-ok-soft text-ok',
  warn: 'bg-warn-soft text-warn',
  danger: 'bg-danger-soft text-danger',
  accent: 'bg-accent-soft text-accent',
};

export function Badge({ tone = 'neutral', children, className }: { tone?: keyof typeof TONES; children: ReactNode; className?: string }) {
  return <span className={clsx('inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium', TONES[tone], className)}>{children}</span>;
}
export const StatusBadge = ({ status }: { status: string }) => <Badge tone={STATUS_TONE[status] ?? 'neutral'}>{status}</Badge>;
export const PriorityBadge = ({ priority }: { priority: string }) => <Badge tone={PRIORITY_TONE[priority] ?? 'neutral'}>{priority[0].toUpperCase() + priority.slice(1)}</Badge>;

export function DueBadge({ state, children }: { state: 'overdue' | 'today' | 'later' | 'none'; children: ReactNode }) {
  const tone = state === 'overdue' ? 'danger' : state === 'today' ? 'warn' : 'neutral';
  const prefix = state === 'overdue' ? 'Overdue · ' : state === 'today' ? 'Today · ' : '';
  return <Badge tone={tone}>{prefix}{children}</Badge>;
}

export function RelTime({ date, className }: { date?: string | Date | null; className?: string }) {
  if (!date) return <span className={className}>—</span>;
  return <time dateTime={new Date(date).toISOString()} title={exactTime(date)} className={className}>{relTime(date)}</time>;
}

export function Avatar({ name, size = 24 }: { name?: string | null; size?: number }) {
  const initials = (name ?? '?').split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  return (
    <span title={name ?? ''} className="inline-flex shrink-0 items-center justify-center rounded-full bg-accent-soft font-semibold text-accent" style={{ width: size, height: size, fontSize: size * 0.42 }}>
      {initials}
    </span>
  );
}

export const Owner = ({ name }: { name?: string | null }) =>
  name ? <span className="inline-flex items-center gap-1.5"><Avatar name={name} size={20} /><span className="truncate">{name}</span></span> : <span className="text-muted">Unassigned</span>;

// ---------------------------------------------------------------- layout bits
export function PageHeader({ title, subtitle, actions, breadcrumb }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; breadcrumb?: ReactNode }) {
  return (
    <div className="mb-4">
      {breadcrumb && <div className="mb-1 text-xs text-muted">{breadcrumb}</div>}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="truncate text-xl font-semibold">{title}</h1>
          {subtitle && <p className="mt-0.5 text-sm text-muted">{subtitle}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}

export function Card({ title, actions, children, className, pad = true }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; pad?: boolean }) {
  return (
    <section className={clsx('card', className)}>
      {(title || actions) && (
        <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <h2 className="text-sm font-semibold">{title}</h2>
          {actions}
        </header>
      )}
      <div className={pad ? 'p-4' : ''}>{children}</div>
    </section>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={clsx('skeleton h-4 w-full', className)} aria-hidden />;
}
export function TableSkeleton({ rows = 6, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <div className="space-y-2 p-4" role="status" aria-label="Loading">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex gap-3">{Array.from({ length: cols }).map((_, j) => <Skeleton key={j} className="h-5" />)}</div>
      ))}
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={clsx('h-4 w-4 animate-spin', className)} aria-hidden />;
}

export function EmptyState({ title, hint, action, icon }: { title: string; hint?: string; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
      <div className="mb-3 text-muted">{icon ?? <Inbox className="h-8 w-8" />}</div>
      <p className="font-medium">{title}</p>
      {hint && <p className="mt-1 max-w-sm text-sm text-muted">{hint}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  return (
    <div className="m-4 rounded-md border border-danger/30 bg-danger-soft p-4 text-sm text-danger" role="alert">
      {(error as Error)?.message ?? 'Something went wrong'}
      {retry && <button className="ml-3 underline" onClick={retry}>Retry</button>}
    </div>
  );
}

export function Button({ loading, children, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { loading?: boolean }) {
  return (
    <button {...rest} disabled={rest.disabled || loading} className={className}>
      {loading && <Spinner />}
      {children}
    </button>
  );
}

// ---------------------------------------------------------------- forms
export function Field({ label, error, hint, children, required }: { label: string; error?: string; hint?: string; children: ReactNode; required?: boolean }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block font-medium">{label}{required && <span className="text-danger"> *</span>}</span>
      {children}
      {hint && !error && <span className="mt-1 block text-xs text-muted">{hint}</span>}
      {error && <span className="mt-1 block text-xs text-danger" role="alert">{error}</span>}
    </label>
  );
}

// ---------------------------------------------------------------- modal
export function Modal({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  // Parents pass a fresh onClose on every render. Keep it in a ref so the effect below runs only when the
  // dialog opens/closes - otherwise every keystroke re-ran it and moved focus back to the first field.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCloseRef.current(); };
    document.addEventListener('keydown', onKey);
    const first = ref.current?.querySelector<HTMLElement>('input, select, textarea, button:not([data-close])');
    first?.focus();
    return () => { document.removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, [open]);
  if (!open) return null;
  return (
    // !mt-0: a parent with vertical spacing (space-y-*) must not push the full-screen backdrop down
    <div className="fixed inset-0 z-50 !mt-0 flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:items-center" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label={title} className={clsx('card w-full shadow-pop', wide ? 'max-w-2xl' : 'max-w-md')}>
        <header className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="font-semibold">{title}</h2>
          <button data-close className="btn-ghost -mr-2 p-1" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></button>
        </header>
        <div className="max-h-[70vh] overflow-y-auto p-4">{children}</div>
        {footer && <footer className="flex justify-end gap-2 border-t border-line px-4 py-3">{footer}</footer>}
      </div>
    </div>
  );
}

export function ConfirmModal({ open, title, message, confirmLabel = 'Confirm', danger, onConfirm, onClose, loading }: {
  open: boolean; title: string; message: ReactNode; confirmLabel?: string; danger?: boolean; onConfirm: () => void; onClose: () => void; loading?: boolean;
}) {
  return (
    <Modal open={open} onClose={onClose} title={title} footer={<>
      <button className="btn-secondary" onClick={onClose}>Cancel</button>
      <Button className={danger ? 'btn-danger' : 'btn-primary'} loading={loading} onClick={onConfirm}>{confirmLabel}</Button>
    </>}>
      <div className="text-sm">{message}</div>
    </Modal>
  );
}

// ---------------------------------------------------------------- tabs, pagination
export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: Array<{ id: T; label: ReactNode; count?: number }>; value: T; onChange: (v: T) => void }) {
  return (
    <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-line">
      {tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={value === t.id} onClick={() => onChange(t.id)}
          className={clsx('-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors', value === t.id ? 'border-accent text-accent' : 'border-transparent text-muted hover:text-fg')}>
          {t.label}{t.count !== undefined && t.count > 0 && <span className="ml-1.5 rounded-full bg-subtle px-1.5 py-0.5 text-xs">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Pagination({ page, limit, total, onPage }: { page: number; limit: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / limit));
  const from = total === 0 ? 0 : (page - 1) * limit + 1;
  const to = Math.min(total, page * limit);
  return (
    <div className="flex items-center justify-between gap-2 border-t border-line px-3 py-2 text-xs text-muted">
      <span>{from}–{to} of {total}</span>
      <div className="flex items-center gap-1">
        <button className="btn-ghost p-1" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page"><ChevronLeft className="h-4 w-4" /></button>
        <span>Page {page} of {pages}</span>
        <button className="btn-ghost p-1" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page"><ChevronRight className="h-4 w-4" /></button>
      </div>
    </div>
  );
}

export function FilterChip({ label, onClear }: { label: string; onClear: () => void }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2.5 py-1 text-xs text-accent">
      {label}
      <button onClick={onClear} aria-label={`Remove filter ${label}`} className="rounded-full hover:bg-accent/10"><X className="h-3 w-3" /></button>
    </span>
  );
}

export function Stat({ label, value, sub, tone, href, onClick }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'danger' | 'warn' | 'ok'; href?: string; onClick?: () => void }) {
  const inner = (
    <>
      <div className="text-xs font-medium text-muted">{label}</div>
      <div className={clsx('mt-1 text-2xl font-semibold', tone === 'danger' && 'text-danger', tone === 'warn' && 'text-warn', tone === 'ok' && 'text-ok')}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-muted">{sub}</div>}
    </>
  );
  const cls = 'card block p-4 text-left transition-shadow hover:shadow-pop';
  if (href) return <a href={href} className={cls}>{inner}</a>;
  if (onClick) return <button onClick={onClick} className={clsx(cls, 'w-full')}>{inner}</button>;
  return <div className="card p-4">{inner}</div>;
}

// ---------------------------------------------------------------- hooks
export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function useLocalStorage<T>(key: string, initial: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(initial);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(key);
      if (raw !== null) setV(JSON.parse(raw));
    } catch { /* storage unavailable */ }
  }, [key]);
  return [v, (n: T) => { setV(n); try { localStorage.setItem(key, JSON.stringify(n)); } catch { /* ignore */ } }];
}
