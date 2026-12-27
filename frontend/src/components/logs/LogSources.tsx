import { TriangleAlert } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/primitives';
import { describeSource } from '@/lib/logs';
import { cn, relativeTime } from '@/lib/utils';
import type { LogOverview } from '@/types';

const SILENT_AFTER_MS = 15 * 60_000;

function problems(overview: LogOverview): number {
  return overview.hosts.filter((h) => Object.entries(h.status).some(([source, state]) => !describeSource(source, state).ok)).length;
}

/** Which hosts send logs, and what keeps the others from it. */
export function LogSources({ overview, now }: { overview: LogOverview; now: number }) {
  const failing = problems(overview);
  const n = overview.hosts.length;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className="rounded-xs text-text-secondary underline decoration-text-faint decoration-dotted underline-offset-4 hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
          {n} {n === 1 ? 'host' : 'hosts'}
          {failing > 0 && <span className="text-warn">, {failing} with a problem</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(380px,calc(100vw-1.5rem))] p-0">
        <ul className="max-h-[min(420px,60dvh)] divide-y divide-surface-border/70 overflow-y-auto">
          {[...overview.hosts].sort((a, b) => a.name.localeCompare(b.name)).map((h) => {
            const silent = now - h.seenAt > SILENT_AFTER_MS;
            return (
              <li key={h.name} className="px-3 py-2 text-xs">
                <p className="flex justify-between gap-3">
                  <span className="truncate font-medium text-text-primary">{h.name}</span>
                  <span className={cn('shrink-0', silent ? 'text-warn' : 'text-text-muted')}>{silent ? `silent since ${relativeTime(h.seenAt)}` : 'connected'}</span>
                </p>
                {Object.entries(h.status).map(([source, state]) => {
                  const s = describeSource(source, state);
                  return (
                    <p key={source} className="mt-0.5 flex items-start gap-1.5 text-text-muted">
                      {!s.ok && <TriangleAlert className="mt-0.5 size-3 shrink-0 text-warn" aria-hidden="true" />}
                      <span>
                        {s.label}: {s.text}
                      </span>
                    </p>
                  );
                })}
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
