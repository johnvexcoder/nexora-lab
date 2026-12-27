import { useState } from 'react';
import { formatUptimePercent, uptimeTone, type UptimeTone } from '@/lib/boards';
import { cn } from '@/lib/utils';

const TONE: Record<UptimeTone, string> = { up: 'bg-success/80', partial: 'bg-warn', down: 'bg-crit', none: 'bg-surface-active' };

/** Time as a row of small bars, one per day or hour. Shorter bars say it without colour. */
export function UptimeBar({ cells, label, className }: { cells: Array<{ value: number | null; label: string }>; label: string; className?: string }) {
  const [at, setAt] = useState<number | null>(null);
  const cell = at === null ? undefined : cells[at];
  return (
    <div
      role="img"
      aria-label={label}
      className={cn('relative flex items-end gap-px', className)}
      onPointerMove={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        setAt(Math.min(cells.length - 1, Math.max(0, Math.floor(((e.clientX - box.left) / box.width) * cells.length))));
      }}
      onPointerLeave={() => setAt(null)}
    >
      {cells.map((c, i) => {
        const tone = uptimeTone(c.value);
        return (
          <span key={i} className="flex h-full min-w-0 flex-1 items-end">
            <span className={cn('w-full rounded-[1.5px] transition-opacity', TONE[tone], tone === 'down' ? 'h-1/2' : tone === 'partial' ? 'h-3/4' : 'h-full', at !== null && at !== i && 'opacity-60')} />
          </span>
        );
      })}
      {cell && (
        <span
          className="pointer-events-none absolute bottom-full z-20 mb-1.5 -translate-x-1/2 rounded-lg border border-surface-border bg-surface-elevated px-2 py-1 text-xs whitespace-nowrap text-text-primary shadow-popover"
          style={{ left: `clamp(4.5rem, ${((at! + 0.5) / cells.length) * 100}%, calc(100% - 4.5rem))` }}
        >
          <span className="font-medium tabular">{cell.value === null ? 'Not recorded' : formatUptimePercent(cell.value)}</span>
          <span className="ml-1.5 text-text-muted">{cell.label}</span>
        </span>
      )}
    </div>
  );
}
