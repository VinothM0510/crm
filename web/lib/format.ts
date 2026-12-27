import { formatDistanceToNowStrict, format, isToday, isPast } from 'date-fns';

export const fullName = (o?: { firstName?: string | null; lastName?: string | null } | null) =>
  [o?.firstName, o?.lastName].filter(Boolean).join(' ').trim() || '—';

export function relTime(d?: string | Date | null): string {
  if (!d) return '—';
  const date = new Date(d);
  const dist = formatDistanceToNowStrict(date);
  return isPast(date) ? `${dist} ago` : `in ${dist}`;
}

// Times are always shown with 12 hours and AM / PM, for example "18 Dec 2026, 6:30 PM"
export const exactTime = (d?: string | Date | null) => (d ? format(new Date(d), 'dd MMM yyyy, h:mm a') : '');
export const shortTime = (d?: string | Date | null) => (d ? format(new Date(d), 'h:mm a') : '');
export const shortDate = (d?: string | Date | null) => (d ? format(new Date(d), 'dd MMM yyyy') : '—');

export function money(v?: number | string | null, currency = 'INR'): string {
  if (v === null || v === undefined || v === '') return '—';
  try {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: 0 }).format(Number(v));
  } catch {
    return String(v);
  }
}

export const compactMoney = (v?: number | null, currency = 'INR') =>
  v === null || v === undefined
    ? '—'
    : new Intl.NumberFormat('en-IN', { style: 'currency', currency, notation: 'compact', minimumFractionDigits: 0, maximumFractionDigits: 1 }).format(v);

/** Overdue / due today / later — same meaning everywhere: red / amber / neutral. */
export function dueState(d?: string | Date | null): 'overdue' | 'today' | 'later' | 'none' {
  if (!d) return 'none';
  const date = new Date(d);
  if (date.getTime() < Date.now()) return 'overdue';
  return isToday(date) ? 'today' : 'later';
}

export const minutesLabel = (m?: number | null) => {
  if (m === null || m === undefined) return '—';
  if (m < 60) return `${m} min`;
  if (m < 1440) return `${Math.round((m / 60) * 10) / 10} h`;
  return `${Math.round((m / 1440) * 10) / 10} d`;
};

/** Value for <input type="datetime-local"> from an ISO string, in the user's local time. */
export function toLocalInput(d?: string | Date | null): string {
  const date = d ? new Date(d) : new Date();
  const off = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - off).toISOString().slice(0, 16);
}
export const fromLocalInput = (s: string) => new Date(s).toISOString();

export const tzOffset = () => new Date().getTimezoneOffset();
