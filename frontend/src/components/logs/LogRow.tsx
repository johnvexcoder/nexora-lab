import { ChevronRight } from 'lucide-react';
import { splitHits } from '@/lib/logQuery';
import { formatLogDate, formatLogTime, LEVEL_META, sourceName } from '@/lib/logs';
import { cn } from '@/lib/utils';
import type { LogLine } from '@/types';

/** A message with the searched words marked. */
export function Message({ text, terms }: { text: string; terms: string[] }) {
  return splitHits(text, terms).map((part, i) =>
    part.hit ? (
      <mark key={i} className="rounded-xs bg-warn/25 text-text-primary">
        {part.text}
      </mark>
    ) : (
      part.text
    ),
  );
}

/** One line of a log list. On a phone the message drops below its origin. */
export function LogRow({
  line,
  terms = [],
  withDay,
  wrap,
  showHost = true,
  expanded,
  current,
  onToggle,
}: {
  line: LogLine;
  terms?: string[];
  withDay?: boolean;
  wrap?: boolean;
  showHost?: boolean;
  expanded?: boolean;
  /** The line everything else in the list is around. */
  current?: boolean;
  onToggle?: () => void;
}) {
  const level = LEVEL_META[line.level];
  // One line per row, unless wrapped: a stack trace shouldn't push the rest away
  const text = wrap ? line.message : line.message.replace(/\s*\n\s*/g, ' ⏎ ');
  return (
    <div
      onClick={
        onToggle &&
        ((e) => {
          // Selecting text to copy ends in a click too
          if (window.getSelection()?.toString() || (e.target as HTMLElement).closest('a,button')) return;
          onToggle();
        })
      }
      className={cn(
        'group relative grid grid-cols-[auto_1fr] items-baseline gap-x-3 py-1 pr-3 pl-4 text-xs leading-5 sm:flex',
        onToggle && 'cursor-pointer hover:bg-surface-hover/60',
        (expanded || current) && 'bg-surface-hover',
      )}
      aria-current={current || undefined}
    >
      <span className={cn('absolute inset-y-0.5 left-1 w-[3px] rounded-full', level.bar)} aria-hidden="true" />
      <time dateTime={new Date(line.ts).toISOString()} title={formatLogDate(line.ts)} className="shrink-0 font-mono text-[11px] text-text-muted">
        {formatLogTime(line.ts, withDay)}
      </time>
      <span className="flex min-w-0 items-baseline gap-x-3 sm:contents">
        <span className={cn('w-8 shrink-0 font-mono text-[10px]', level.text)} title={level.label}>
          {level.short}
        </span>
        <span className="flex min-w-0 shrink items-baseline gap-1.5 sm:w-44 sm:shrink-0 lg:w-52" title={`${line.host.name} · ${sourceName(line)}`}>
          {showHost && <span className="max-w-[55%] shrink-0 truncate text-text-muted">{line.host.name}</span>}
          <span className="truncate text-text-secondary">{sourceName(line)}</span>
        </span>
      </span>
      <span className={cn('col-span-2 min-w-0 flex-1 font-mono text-[11.5px] text-text-primary', wrap ? 'break-words whitespace-pre-wrap' : 'line-clamp-2 break-all sm:line-clamp-none sm:truncate')}>
        <Message text={text} terms={terms} />
      </span>
      {onToggle && (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-label="Details of this line"
          className="absolute top-1 right-1.5 flex size-5 items-center justify-center rounded-sm bg-surface-hover text-text-muted opacity-0 group-hover:opacity-100 hover:text-text-primary focus-visible:opacity-100 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent aria-expanded:opacity-100"
        >
          <ChevronRight className={cn('size-3.5 transition-transform', expanded && 'rotate-90')} />
        </button>
      )}
    </div>
  );
}
