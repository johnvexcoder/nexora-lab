import { useState, type FormEvent } from 'react';
import { CalendarRange } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/primitives';
import { cn } from '@/lib/utils';

/** Look of the small buttons in a toolbar. */
export const TOOLBAR_BUTTON =
  'flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-surface-border px-2.5 text-xs font-medium text-text-muted transition-colors hover:bg-surface-hover hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent';

/** Value for a `datetime-local` input, in the viewer's time zone. */
export function toLocalInput(ts: number | undefined): string {
  if (ts === undefined) return '';
  return new Date(ts - new Date(ts).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/** Pick a fixed window by its start and end. */
export function CustomWindow({ active, canDrag, from, to, onApply }: { active: boolean; canDrag: boolean; from?: number; to?: number; onApply: (from: number, to: number) => void }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const start = new Date(String(form.get('from'))).getTime();
    const end = Math.min(new Date(String(form.get('to'))).getTime(), Date.now());
    if (!Number.isFinite(start) || !Number.isFinite(end)) return setError('Fill in both times.');
    if (end - start < 60_000) return setError('The end must be at least a minute after the start.');
    setOpen(false);
    onApply(start, end);
  }

  const field = 'input-focus h-8 w-full rounded-lg border border-surface-border bg-surface-input px-2 text-[13px] text-text-primary';
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setError(null);
      }}
    >
      <PopoverTrigger asChild>
        <button type="button" className={cn(TOOLBAR_BUTTON, active && 'bg-surface-active text-text-primary')}>
          <CalendarRange className="size-3.5" aria-hidden="true" />
          Custom
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-3">
        <form onSubmit={submit} className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            From
            <input type="datetime-local" name="from" defaultValue={toLocalInput(from)} className={field} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            To
            <input type="datetime-local" name="to" defaultValue={toLocalInput(to)} className={field} />
          </label>
          {error && (
            <p role="alert" className="text-xs text-crit">
              {error}
            </p>
          )}
          <button type="submit" className="h-8 rounded-lg bg-accent px-3 text-xs font-medium text-on-accent hover:bg-accent-hover">
            Show this window
          </button>
          {canDrag && <p className="text-[11px] text-text-muted">You can also drag across the chart.</p>}
        </form>
      </PopoverContent>
    </Popover>
  );
}
