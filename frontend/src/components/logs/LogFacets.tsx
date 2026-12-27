import { useState } from 'react';
import { Ban, Check } from 'lucide-react';
import { clearField, fieldValues, toggleValue } from '@/lib/logQuery';
import { formatCount, LEVEL_META } from '@/lib/logs';
import { cn } from '@/lib/utils';
import type { LogFacet, LogFacetValue, LogLevel, LogStats } from '@/types';

const SHOWN = 8;
const GROUPS: Array<{ field: LogFacet; label: string }> = [
  { field: 'level', label: 'Level' },
  { field: 'host', label: 'Host' },
  { field: 'container', label: 'Container' },
  { field: 'unit', label: 'Unit' },
];

/**
 * Where the lines come from, with counts. Ticking a value writes it into the
 * query; the counts say what ticking another one would add.
 */
export function LogFacets({ query, stats, onChange }: { query: string; stats: LogStats | undefined; onChange: (query: string) => void }) {
  return (
    <div className="flex flex-col gap-4">
      {GROUPS.map(({ field, label }) => (
        <Facet key={field} field={field} label={label} query={query} values={stats?.facets[field]} onChange={onChange} />
      ))}
    </div>
  );
}

function Facet({ field, label, query, values, onChange }: { field: LogFacet; label: string; query: string; values: LogFacetValue[] | undefined; onChange: (query: string) => void }) {
  const [all, setAll] = useState(false);
  const included = fieldValues(query, field);
  const excluded = fieldValues(query, field, true);
  const has = (list: string[], v: string) => list.some((x) => x.toLowerCase() === v.toLowerCase());

  // Chosen values stay in the list even when they match nothing right now
  const listed = values ?? [];
  const missing = [...included, ...excluded].filter((v) => !listed.some((l) => l.value.toLowerCase() === v.toLowerCase())).map((value) => ({ value, count: 0 }));
  const rows = [...missing, ...listed].filter((r) => field !== 'level' || r.value in LEVEL_META);
  if (rows.length === 0) return null;
  const visible = all ? rows : rows.filter((r, i) => i < SHOWN || has(included, r.value) || has(excluded, r.value));

  return (
    <fieldset className="min-w-0">
      <legend className="sr-only">{label}</legend>
      <div className="flex h-6 items-center justify-between px-1.5">
        <span className="eyebrow" aria-hidden="true">
          {label}
        </span>
        {(included.length > 0 || excluded.length > 0) && (
          <button type="button" onClick={() => onChange(clearField(query, field))} className="rounded-sm px-1 text-[11px] font-medium text-text-muted hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
            Clear<span className="sr-only"> {label.toLowerCase()}</span>
          </button>
        )}
      </div>
      <ul>
        {visible.map(({ value, count }) => {
          const on = has(included, value);
          const off = has(excluded, value);
          const meta = field === 'level' ? LEVEL_META[value as LogLevel] : null;
          return (
            <li key={value} className="group relative flex items-center rounded-md hover:bg-surface-hover">
              <label className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 px-1.5 text-xs">
                <input type="checkbox" checked={on} onChange={() => onChange(toggleValue(query, field, value))} className="peer sr-only" />
                <span
                  aria-hidden="true"
                  className={cn(
                    'flex size-3.5 shrink-0 items-center justify-center rounded-sm border peer-focus-visible:ring-2 peer-focus-visible:ring-accent',
                    on ? 'border-accent bg-accent text-on-accent' : 'border-surface-border bg-surface-input',
                  )}
                >
                  {on && <Check className="size-2.5" strokeWidth={3.5} />}
                </span>
                {meta && <span className={cn('h-3 w-[3px] shrink-0 rounded-full', meta.bar === 'bg-transparent' ? 'bg-surface-border' : meta.bar)} aria-hidden="true" />}
                <span className={cn('min-w-0 flex-1 truncate', off ? 'text-text-muted line-through' : on ? 'text-text-primary' : 'text-text-secondary')} title={value}>
                  {meta?.label ?? value}
                </span>
                <span className={cn('tabular text-[11px]', count === 0 ? 'text-text-faint' : 'text-text-muted', 'group-focus-within:pr-6 group-hover:pr-6')}>{formatCount(count)}</span>
              </label>
              <button
                type="button"
                aria-pressed={off}
                onClick={() => onChange(toggleValue(query, field, value, true))}
                aria-label={`Hide ${meta?.label ?? value}`}
                title={off ? 'Stop hiding' : 'Hide these'}
                className={cn(
                  'absolute right-1 flex size-5 items-center justify-center rounded-sm opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-surface-active focus-visible:opacity-100 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent',
                  off ? 'text-crit' : 'text-text-muted hover:text-text-primary',
                )}
              >
                <Ban className="size-3" />
              </button>
            </li>
          );
        })}
      </ul>
      {rows.length > SHOWN && (
        <button type="button" onClick={() => setAll(!all)} className="mt-0.5 rounded-sm px-1.5 text-[11px] font-medium text-text-muted hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
          {all ? 'Show fewer' : `Show all ${rows.length}`}
        </button>
      )}
    </fieldset>
  );
}
