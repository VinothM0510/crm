'use client';

import { ReactNode, useState } from 'react';
import { Pagination } from './ui';

export const PAGE_SIZE = 10;

export function SimpleTable({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead><tr className="text-left text-xs uppercase text-muted">{head.map((h, i) => <th key={i} className="py-1.5 pr-3">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className="border-t border-line">{r.map((c, j) => <td key={j} className="py-2 pr-3">{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

/** A table that shows at most 10 rows and adds page arrows when there are more. */
export function PagedTable({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  const [page, setPage] = useState(1);
  if (!rows.length) return <p className="text-sm text-muted">Nothing in this period.</p>;
  const current = Math.min(page, Math.ceil(rows.length / PAGE_SIZE)); // rows can shrink under us
  return (
    <>
      <SimpleTable head={head} rows={rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE)} />
      {rows.length > PAGE_SIZE && <Pagination page={current} limit={PAGE_SIZE} total={rows.length} onPage={setPage} />}
    </>
  );
}
