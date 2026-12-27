import { useEffect, useRef, type ReactNode } from 'react';
import { CircleAlert, CircleCheck, CircleDashed, CircleX, LoaderCircle, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { plainOutput, type Tone } from '@/lib/operate';
import { cn } from '@/lib/utils';

const ICON: Record<Tone, LucideIcon> = { quiet: CircleDashed, busy: LoaderCircle, good: CircleCheck, warn: CircleAlert, bad: CircleX };
const COLOR: Record<Tone, string> = { quiet: 'text-text-faint', busy: 'text-accent motion-safe:animate-spin', good: 'text-success', warn: 'text-warn', bad: 'text-crit' };

/** How something went: shape and colour, with the word for everyone else. */
export function StatusIcon({ status, className }: { status: { label: string; tone: Tone }; className?: string }) {
  const Icon = ICON[status.tone];
  return <Icon role="img" aria-label={status.label} className={cn('size-4 shrink-0', COLOR[status.tone], className)} />;
}

export function StatusText({ status }: { status: { label: string; tone: Tone } }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-text-secondary">
      <StatusIcon status={status} className="size-3.5" />
      <span aria-hidden="true">{status.label}</span>
    </span>
  );
}

/** What a command prints. Follows along as long as the reader is at the end. */
export function Output({ text, skipped, className }: { text: string; skipped?: boolean; className?: string }) {
  const box = useRef<HTMLPreElement>(null);
  const atEnd = useRef(true);
  useEffect(() => {
    if (atEnd.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [text]);
  return (
    <pre
      ref={box}
      tabIndex={0}
      aria-label="Output"
      onScroll={(e) => {
        const el = e.currentTarget;
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
      className={cn(
        'overflow-auto rounded-lg border border-surface-border bg-surface-input px-3 py-2.5 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap wrap-anywhere text-text-secondary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent',
        className,
      )}
    >
      {skipped && <span className="block text-text-faint">… what came before is not kept</span>}
      {plainOutput(text)}
    </pre>
  );
}

/** Sentences about what something does to whom. */
export function Effects({ items, className }: { items: string[]; className?: string }) {
  if (items.length === 1) return <p className={cn('text-[13px] leading-relaxed wrap-anywhere text-text-secondary', className)}>{items[0]}</p>;
  return (
    <ul className={cn('flex flex-col gap-1.5', className)}>
      {items.map((text) => (
        <li key={text} className="flex gap-2.5 text-[13px] leading-relaxed text-text-secondary">
          <span className="mt-[0.6em] size-1 shrink-0 rounded-full bg-text-faint" aria-hidden="true" />
          <span className="min-w-0 wrap-anywhere">{text}</span>
        </li>
      ))}
    </ul>
  );
}

const COMMAND = /^(.*?)((?:sudo )?nexora-agent .+)$/;

/** Why something can't be done. A command in it can be copied. */
export function Obstacle({ text, className }: { text: string; className?: string }) {
  const [, before, command] = COMMAND.exec(text) ?? [];
  return (
    <div className={cn('rounded-lg border border-warn/30 bg-warn/5 px-3 py-2.5 text-[13px] leading-relaxed text-text-secondary', className)}>
      {command ? before : text}
      {command && <code className="mt-1.5 block rounded-md bg-surface-input px-2.5 py-1.5 font-mono text-xs wrap-anywhere text-text-primary select-all">{command}</code>}
    </div>
  );
}

export function MoreButton({ query }: { query: { hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage: () => unknown } }): ReactNode {
  if (!query.hasNextPage) return null;
  return (
    <div className="flex justify-center border-t border-surface-border/70 py-2.5">
      <Button variant="ghost" size="sm" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
        {query.isFetchingNextPage ? 'Loading…' : 'Show older'}
      </Button>
    </div>
  );
}
