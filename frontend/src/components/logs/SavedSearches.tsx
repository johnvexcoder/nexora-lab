import { useState, type FormEvent } from 'react';
import { Bookmark, Trash2 } from 'lucide-react';
import { ApiError } from '@/api/client';
import { TOOLBAR_BUTTON } from '@/components/mission/CustomWindow';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/primitives';
import { useDeleteLogQuery, useSavedLogQueries, useSaveLogQuery } from '@/hooks/useLogs';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';

/** Searches worth keeping, shared with everyone who can read logs. */
export function SavedSearches({ query, onRun }: { query: string; onRun: (query: string) => void }) {
  const [open, setOpen] = useState(false);
  const { data } = useSavedLogQueries();
  const user = useAuthStore((s) => s.user);
  const canManage = useAuthStore((s) => s.has)('settings.manage');
  const save = useSaveLogQuery();
  const remove = useDeleteLogQuery();
  const queries = data?.queries ?? [];
  const known = queries.some((q) => q.query === query);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const name = String(new FormData(form).get('name')).trim();
    if (name) save.mutate({ name, query }, { onSuccess: () => form.reset() });
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        save.reset();
      }}
    >
      <PopoverTrigger asChild>
        <button type="button" className={cn(TOOLBAR_BUTTON, known && 'text-text-primary')}>
          <Bookmark className={cn('size-3.5', known && 'fill-current')} aria-hidden="true" />
          Saved
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-1.5">
        {queries.length === 0 ? (
          <p className="px-2 py-4 text-center text-xs text-text-muted">No saved searches yet.</p>
        ) : (
          <ul className="max-h-72 overflow-y-auto">
            {queries.map((q) => (
              <li key={q.id} className="group flex items-center rounded-md hover:bg-surface-hover">
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onRun(q.query);
                  }}
                  className="min-w-0 flex-1 rounded-md px-2 py-1.5 text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <span className="block truncate text-[13px] text-text-primary">{q.name}</span>
                  <span className="block truncate font-mono text-[11px] text-text-muted">{q.query}</span>
                </button>
                {(canManage || q.createdBy === user?.username) && (
                  <button
                    type="button"
                    onClick={() => remove.mutate(q.id)}
                    aria-label={`Delete ${q.name}`}
                    className="mr-1 flex size-7 shrink-0 items-center justify-center rounded-md text-text-muted hover:text-crit focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="-mx-1.5 mt-1.5 border-t border-surface-border px-3 pt-3 pb-1.5">
          {!user ? (
            <p className="text-xs text-text-muted">Sign in to save a search.</p>
          ) : !query ? (
            <p className="text-xs text-text-muted">Search for something first, then save it here.</p>
          ) : (
            <form onSubmit={submit} className="flex flex-col gap-2">
              <label className="flex flex-col gap-1 text-xs text-text-muted">
                Save this search as
                <span className="flex gap-2">
                  <input name="name" required maxLength={80} autoComplete="off" placeholder="Nextcloud errors" className="input-focus h-8 min-w-0 flex-1 rounded-lg border border-surface-border bg-surface-input px-2 text-[13px] text-text-primary placeholder:text-text-faint" />
                  <button type="submit" disabled={save.isPending} className="h-8 rounded-lg bg-accent px-3 text-xs font-medium text-on-accent hover:bg-accent-hover disabled:opacity-60">
                    Save
                  </button>
                </span>
              </label>
              {(save.error ?? remove.error) && (
                <p role="alert" className="text-xs text-crit">
                  {((save.error ?? remove.error) as ApiError).detail ?? 'That did not work. Try again.'}
                </p>
              )}
              <p className="text-[11px] text-text-muted">Everyone who can read logs sees it.</p>
            </form>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
