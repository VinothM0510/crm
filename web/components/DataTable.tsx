'use client';

import clsx from 'clsx';
import { ReactNode } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { Pagination, TableSkeleton, EmptyState, ErrorState } from './ui';

export interface Column<T> {
  key: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  /** server-side sort field; omit if not sortable */
  sort?: string;
  className?: string;
  hidden?: boolean;
}

interface Props<T> {
  columns: Column<T>[];
  rows?: T[];
  loading?: boolean;
  error?: unknown;
  rowKey: (r: T) => string | number;
  onRowClick?: (r: T) => void;
  sort?: string | null;
  onSort?: (s: string | null) => void;
  meta?: { page: number; limit: number; total: number };
  onPage?: (p: number) => void;
  selection?: { selected: Set<number>; onChange: (s: Set<number>) => void; id: (r: T) => number };
  empty?: { title: string; hint?: string; action?: ReactNode };
  retry?: () => void;
}

/** Server-driven table: sorting and pagination are done by the API, never in the browser. */
export function DataTable<T>({ columns, rows, loading, error, rowKey, onRowClick, sort, onSort, meta, onPage, selection, empty, retry }: Props<T>) {
  const cols = columns.filter((c) => !c.hidden);
  const toggleSort = (field: string) => {
    if (!onSort) return;
    if (sort === field) onSort(`-${field}`);
    else if (sort === `-${field}`) onSort(null);
    else onSort(field);
  };
  const allIds = selection ? rows?.map((r) => selection.id(r)) ?? [] : [];
  const allSelected = !!selection && allIds.length > 0 && allIds.every((i) => selection.selected.has(i));

  return (
    <div className="card overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="sticky top-0 border-b border-line bg-subtle/60">
            <tr>
              {selection && (
                <th className="th w-8">
                  <input type="checkbox" aria-label="Select all rows" checked={allSelected}
                    onChange={() => selection.onChange(allSelected ? new Set() : new Set(allIds))} />
                </th>
              )}
              {cols.map((c) => {
                const active = c.sort && (sort === c.sort || sort === `-${c.sort}`);
                return (
                  <th key={c.key} className={clsx('th', c.className)} aria-sort={active ? (sort!.startsWith('-') ? 'descending' : 'ascending') : undefined}>
                    {c.sort && onSort ? (
                      <button className="inline-flex items-center gap-1 uppercase hover:text-fg" onClick={() => toggleSort(c.sort!)}>
                        {c.header}
                        {active ? (sort!.startsWith('-') ? <ArrowDown className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" />) : <ArrowUpDown className="h-3 w-3 opacity-40" />}
                      </button>
                    ) : c.header}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {!loading && rows?.map((r) => {
              const id = rowKey(r);
              const checked = selection?.selected.has(selection.id(r));
              return (
                <tr key={id} className={clsx('hover:bg-subtle/50', onRowClick && 'cursor-pointer', checked && 'bg-accent-soft/50')}
                  onClick={(e) => { if (!(e.target as HTMLElement).closest('a,button,input,select,label')) onRowClick?.(r); }}>
                  {selection && (
                    <td className="td w-8">
                      <input type="checkbox" aria-label="Select row" checked={!!checked} onChange={() => {
                        const next = new Set(selection.selected);
                        const rid = selection.id(r);
                        if (next.has(rid)) next.delete(rid); else next.add(rid);
                        selection.onChange(next);
                      }} />
                    </td>
                  )}
                  {cols.map((c) => <td key={c.key} className={clsx('td', c.className)}>{c.cell(r)}</td>)}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {loading && <TableSkeleton cols={Math.min(cols.length, 6)} />}
      {!loading && !!error && <ErrorState error={error} retry={retry} />}
      {!loading && !error && rows && rows.length === 0 && <EmptyState title={empty?.title ?? 'Nothing here yet'} hint={empty?.hint} action={empty?.action} />}
      {meta && onPage && !loading && rows && rows.length > 0 && <Pagination page={meta.page} limit={meta.limit} total={meta.total} onPage={onPage} />}
    </div>
  );
}
