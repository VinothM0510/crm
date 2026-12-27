'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';

/** A dropdown with a tick box on every row, so several items can be chosen. */
export function MultiSelect<T extends number | string = number>({ options, value, onChange, placeholder = 'Choose…', allLabel, label, unit = 'projects' }: {
  /** locked rows are ticked and cannot be changed (for example what a role always includes) */
  options: Array<{ id: T; name: string; sub?: string; locked?: boolean }>;
  value: T[];
  onChange: (ids: T[]) => void;
  placeholder?: string;
  /** Text shown when nothing is ticked (for example "All projects") */
  allLabel?: string;
  label: string;
  /** plural word used in "3 projects selected" */
  unit?: string;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    // 'click' (not 'mousedown'): the list closes after the click has landed, so buttons below it do not jump away from the pointer
    document.addEventListener('click', away);
    document.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('click', away); document.removeEventListener('keydown', esc, true); };
  }, [open]);

  const chosen = options.filter((o) => value.includes(o.id));
  const summary = chosen.length === 0 ? (allLabel ?? placeholder) : chosen.length <= 2 ? chosen.map((o) => o.name).join(', ') : `${chosen.length} ${unit} selected`;
  const toggle = (id: T) => !options.find((o) => o.id === id)?.locked && onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);

  return (
    <div className="relative" ref={box}>
      <button type="button" aria-label={label} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)}
        className="input flex items-center justify-between gap-2 text-left">
        <span className={`truncate ${chosen.length ? '' : 'text-muted'}`}>{summary}</span>
        <ChevronDown className="h-4 w-4 shrink-0 text-muted" />
      </button>
      {open && (
        <div role="listbox" aria-multiselectable="true" className="card mt-1 max-h-52 w-full overflow-auto p-1">
          {options.length === 0 && <div className="px-2 py-2 text-sm text-muted">Nothing to choose yet</div>}
          {options.map((o) => (
            <label key={o.id} role="option" aria-selected={value.includes(o.id)} className={`flex items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-subtle ${o.locked ? 'cursor-not-allowed opacity-80' : 'cursor-pointer'}`}>
              <input type="checkbox" checked={value.includes(o.id)} disabled={o.locked} onChange={() => toggle(o.id)} />
              <span className="truncate">{o.name}{o.sub && <span className="ml-1.5 text-xs text-muted">{o.sub}</span>}</span>
            </label>
          ))}
          {value.some((v) => !options.find((o) => o.id === v)?.locked) && <button type="button" className="mt-1 w-full rounded px-2 py-1.5 text-left text-xs text-accent hover:bg-subtle" onClick={() => onChange(value.filter((v) => options.find((o) => o.id === v)?.locked))}>Clear all</button>}
        </div>
      )}
    </div>
  );
}

