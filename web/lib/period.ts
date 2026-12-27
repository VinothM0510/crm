/** The date ranges offered on the Sales screens. */
export const PERIODS: Array<[string, string]> = [['today', 'Today'], ['month', 'This month'], ['last', 'Last month'], ['year', 'This year']];

const iso = (d: Date) => d.toLocaleDateString('en-CA');

export function periodRange(period: string): { from: string; to: string } {
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth();
  if (period === 'today') return { from: iso(now), to: iso(now) };
  if (period === 'last') return { from: iso(new Date(y, m - 1, 1)), to: iso(new Date(y, m, 0)) };
  if (period === 'year') return { from: iso(new Date(y, 0, 1)), to: iso(now) };
  return { from: iso(new Date(y, m, 1)), to: iso(now) };
}
