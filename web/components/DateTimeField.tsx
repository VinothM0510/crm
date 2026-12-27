'use client';

/**
 * Date + time picker that always shows the time as 12-hour with AM / PM
 * (the browser's own datetime-local box follows the computer's language and can show 24 hours).
 * Value format is the same as <input type="datetime-local">: "YYYY-MM-DDTHH:mm".
 */
export function DateTimeField({ value, onChange, label, compact, min }: {
  value: string; onChange: (v: string) => void; label?: string; compact?: boolean; min?: string;
}) {
  const [date = '', time = ''] = (value || '').split('T');
  const [hh, mm] = time.split(':').map((n) => Number(n));
  const h24 = Number.isFinite(hh) ? hh : 9;
  const minute = Number.isFinite(mm) ? mm : 0;
  const pm = h24 >= 12;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;

  const emit = (d: string, h: number, m: number, isPm: boolean) => {
    if (!d) return onChange('');
    const hour24 = (h % 12) + (isPm ? 12 : 0);
    onChange(`${d}T${String(hour24).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
  };

  const minutes = Array.from({ length: 12 }, (_, i) => i * 5);
  if (!minutes.includes(minute)) minutes.push(minute), minutes.sort((a, b) => a - b);
  const cls = compact ? 'input w-auto px-2 py-1 text-xs' : 'input w-auto px-2';

  return (
    <div className={`flex items-center gap-1.5 ${compact ? 'flex-wrap' : 'flex-nowrap'}`} role="group" aria-label={label ?? 'Date and time'}>
      <input type="date" className={`${cls} ${compact ? 'min-w-[9.5rem]' : 'min-w-0 flex-1'}`} aria-label="Date" value={date} min={min?.slice(0, 10)} onChange={(e) => emit(e.target.value, h12, minute, pm)} />
      <select className={cls} aria-label="Hour" value={h12} onChange={(e) => emit(date, Number(e.target.value), minute, pm)}>
        {Array.from({ length: 12 }, (_, i) => i + 1).map((h) => <option key={h} value={h}>{h}</option>)}
      </select>
      <span aria-hidden="true">:</span>
      <select className={cls} aria-label="Minute" value={minute} onChange={(e) => emit(date, h12, Number(e.target.value), pm)}>
        {minutes.map((m) => <option key={m} value={m}>{String(m).padStart(2, '0')}</option>)}
      </select>
      <select className={cls} aria-label="AM or PM" value={pm ? 'PM' : 'AM'} onChange={(e) => emit(date, h12, minute, e.target.value === 'PM')}>
        <option>AM</option><option>PM</option>
      </select>
    </div>
  );
}
