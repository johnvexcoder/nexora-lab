import { useCallback, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowUp, CircleHelp, ListFilter, Radio, RefreshCw, ScrollText, Search, TriangleAlert, WrapText, X, ZoomOut } from 'lucide-react';
import { ApiError } from '@/api/client';
import { LogContextDialog } from '@/components/logs/LogContextDialog';
import { LogFacets } from '@/components/logs/LogFacets';
import { LEVEL_GROUPS, LogHistogram } from '@/components/logs/LogHistogram';
import { LogList } from '@/components/logs/LogList';
import { LogSources } from '@/components/logs/LogSources';
import { SavedSearches } from '@/components/logs/SavedSearches';
import { CopyBlock, GET_SH } from '@/components/config/AgentEnrollment';
import { CustomWindow, TOOLBAR_BUTTON } from '@/components/mission/CustomWindow';
import { PageHeader } from '@/components/mission/Panel';
import { EmptyState, ErrorState, ForbiddenState } from '@/components/ui/StateViews';
import { Skeleton } from '@/components/ui/Status';
import { Popover, PopoverClose, PopoverContent, PopoverTrigger, Segmented, Tooltip } from '@/components/ui/primitives';
import { useLogOverview, useLogSearch, useLogStats, useLogTail, type LogTail, type LogWindow } from '@/hooks/useLogs';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { formatWindow, parseCustomWindow } from '@/lib/explorer';
import { searchTerms } from '@/lib/logQuery';
import { formatLogDate, mergeLines } from '@/lib/logs';
import { cn } from '@/lib/utils';
import { TIME_RANGES, useTimeRange } from '@/store/timeRange';
import type { HistoryRange, LogLine, LogOverview, LogStats } from '@/types';

const MIN_WINDOW_MS = 60_000;
const WRAP_KEY = 'nexora.logs.wrap';

export default function LogsPage() {
  const [params, setParams] = useSearchParams();
  const globalRange = useTimeRange((s) => s.range);
  const overview = useLogOverview();
  // On touch screens a drag over the chart has to scroll the page
  const canDrag = useMediaQuery('(pointer: fine)');
  const wide = useMediaQuery('(min-width: 1024px)');

  const q = params.get('q') ?? '';
  const live = params.get('live') === '1';
  const custom = useMemo(() => (live ? null : parseCustomWindow(params.get('from'), params.get('to'))), [live, params]);
  const allowed = overview.data?.ranges ?? ['15m', '1h', '6h', '24h', '7d'];
  const range = allowed.includes(globalRange) ? globalRange : allowed[allowed.length - 1];
  const window_: LogWindow = { range, custom };

  const [expanded, setExpanded] = useState<number | null>(null);
  const [context, setContext] = useState<LogLine | null>(null);
  const [atTop, setAtTop] = useState(true);
  const [jumps, setJumps] = useState(0);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [wrap, setWrap] = useState(() => localStorage.getItem(WRAP_KEY) === '1');

  const search = useLogSearch(q, window_, live);
  const stats = useLogStats(q, window_, live);
  const pages = search.isPlaceholderData ? undefined : search.data?.pages;
  const first = pages?.[0];
  // The tail picks up where the first page ends
  const tail = useLogTail(q, live && first ? (first.lines[0]?.id ?? first.from * 1_000) : null);

  function update(changes: Record<string, string | null>, replace = true) {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(changes)) {
          if (value === null || value === '') next.delete(key);
          else next.set(key, value);
        }
        return next;
      },
      { replace },
    );
  }
  const setQuery = (next: string) => update({ q: next }, false);
  const zoom = (from: number, to: number) => {
    // A drag over a bar or two means that spot, not nothing
    const spare = Math.max(0, MIN_WINDOW_MS - (to - from)) / 2;
    update({ from: String(Math.floor(from - spare)), to: String(Math.ceil(to + spare)), live: null }, false);
  };

  const question = `${q}|${custom ? `${custom.from}-${custom.to}` : range}|${live}`;
  const [asked, setAsked] = useState(question);
  if (asked !== question) {
    setAsked(question);
    setExpanded(null);
    setAtTop(true);
  }

  // New lines wait while someone is reading further down or has a line open
  const reading = live && (!atTop || expanded !== null);
  const [held, setHeld] = useState<LogLine[] | null>(null);
  if (reading !== (held !== null)) setHeld(reading ? tail.lines : null);
  const waiting = held ? tail.lines.findIndex((l) => l.id === held[0]?.id) : 0;
  const waitingCount = held ? (waiting === -1 ? tail.lines.length : waiting) : 0;

  const shownTail = held ?? tail.lines;
  const loaded = search.data?.pages;
  const lines = useMemo(() => mergeLines(...(loaded ?? []).map((p) => p.lines), shownTail), [loaded, shownTail]);
  const terms = useMemo(() => searchTerms(q), [q]);
  const last = loaded?.at(-1);
  const withDay = lines.length > 0 && new Date(lines[0].ts).toDateString() !== new Date(lines[lines.length - 1].ts).toDateString();

  const { fetchNextPage, hasNextPage, isFetchingNextPage, isPlaceholderData } = search;
  // A page cut short by time is continued on request, not by itself: a rare
  // word in a long window would otherwise keep the server reading
  const canContinue = hasNextPage && !isFetchingNextPage && !isPlaceholderData && last?.complete === true;
  const loadMore = useCallback(() => {
    if (canContinue) void fetchNextPage();
  }, [canContinue, fetchNextPage]);

  const windowText = custom ? formatWindow(custom.from, custom.to) : (TIME_RANGES.find((r) => r.value === range)?.long ?? '');
  const degraded = last?.degraded || stats.data?.degraded;
  const forbidden = search.error instanceof ApiError && search.error.status === 403;
  const badQuery = search.error instanceof ApiError && search.error.status === 400 ? (search.error.detail ?? 'This search is not valid') : null;

  if (forbidden) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader title="Logs" />
        <ForbiddenState title="Logs need sign-in" copy="Sign in with an account that is allowed to view logs." />
      </div>
    );
  }
  if (overview.data && overview.data.hosts.length === 0 && overview.data.store.sources === 0) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader title="Logs">Search every host and container in one place</PageHeader>
        <SetupHint />
      </div>
    );
  }

  const facets = <LogFacets query={q} stats={stats.data} onChange={setQuery} />;

  return (
    <div className="flex flex-col gap-3">
      <PageHeader title="Logs">
        <StoreLine overview={overview.data} now={overview.dataUpdatedAt} />
      </PageHeader>

      {degraded && (
        <Notice>VictoriaLogs is not answering, so only the last {overview.data?.store.localDays ?? 7} days, kept on this server, are searched. Older lines return when it does.</Notice>
      )}

      <QueryBar key={q} query={q} error={badQuery} onSubmit={setQuery} />

      <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
        <div className="no-scrollbar -mx-4 flex items-center gap-2 overflow-x-auto px-4 sm:mx-0 sm:px-0">
          <Segmented<HistoryRange>
            label="Time range"
            value={custom ? ('' as HistoryRange) : range}
            // The URL is written, not the store: the store follows it, and the
            // fixed window has to go in the same step
            onValueChange={(r) => update({ range: r, from: null, to: null })}
            options={TIME_RANGES.filter((r) => allowed.includes(r.value)).map((r) => ({ value: r.value, label: r.label, title: r.long }))}
            className="shrink-0"
          />
          <CustomWindow key={question} active={custom !== null} canDrag={canDrag} from={custom?.from ?? first?.from} to={custom?.to ?? first?.to} onApply={(from, to) => update({ from: String(from), to: String(to), live: null }, false)} />
          {custom && (
            <button type="button" onClick={() => update({ from: null, to: null })} className={TOOLBAR_BUTTON}>
              <ZoomOut className="size-3.5" aria-hidden="true" />
              Back to {range}
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 lg:ml-auto">
          {!wide && (
            <button type="button" aria-expanded={filtersOpen} aria-controls="log-filters" onClick={() => setFiltersOpen(!filtersOpen)} className={cn(TOOLBAR_BUTTON, filtersOpen && 'bg-surface-active text-text-primary')}>
              <ListFilter className="size-3.5" aria-hidden="true" />
              Filters
            </button>
          )}
          <Tooltip content={wrap ? 'One row per line' : 'Show long lines in full'}>
            <button
              type="button"
              aria-pressed={wrap}
              aria-label="Wrap long lines"
              onClick={() => {
                setWrap(!wrap);
                localStorage.setItem(WRAP_KEY, wrap ? '0' : '1');
              }}
              className={cn(TOOLBAR_BUTTON, wrap && 'bg-surface-active text-text-primary')}
            >
              <WrapText className="size-3.5" aria-hidden="true" />
            </button>
          </Tooltip>
          <SavedSearches query={q} onRun={setQuery} />
          {!live && (
            <Tooltip content="Search again">
              <button
                type="button"
                aria-label="Search again"
                onClick={() => {
                  setJumps(jumps + 1);
                  void search.refetch();
                  void stats.refetch();
                }}
                className={TOOLBAR_BUTTON}
              >
                <RefreshCw className={cn('size-3.5', search.isRefetching && 'animate-spin')} aria-hidden="true" />
              </button>
            </Tooltip>
          )}
          <button type="button" aria-pressed={live} onClick={() => update({ live: live ? null : '1', from: null, to: null })} className={cn(TOOLBAR_BUTTON, live && 'bg-success/10 text-text-primary hover:bg-success/15')}>
            <Radio className={cn('size-3.5', live && 'text-success')} aria-hidden="true" />
            {live ? (tail.status === 'live' ? 'Live' : tail.status === 'reconnecting' ? 'Reconnecting' : 'Connecting') : 'Go live'}
          </button>
        </div>
      </div>

      <section aria-label="Lines over time" className="card px-2 pt-2.5 pb-1.5">
        <HistogramHeader stats={stats.data} failed={stats.isError} windowText={windowText} stale={stats.isPlaceholderData} />
        {stats.data ? (
          <div className={cn('transition-opacity', stats.isPlaceholderData && 'opacity-60')}>
            <LogHistogram stats={stats.data} height={wide ? 104 : 88} label={`${stats.data.total.toLocaleString()} lines over ${windowText.toLowerCase()}`} onSelectRange={canDrag ? zoom : undefined} />
          </div>
        ) : stats.isError ? (
          <p className="flex h-[104px] items-center justify-center text-xs text-text-muted">No counts for this search.</p>
        ) : (
          <Skeleton className="h-[104px]" />
        )}
      </section>

      <div className="grid gap-3 lg:grid-cols-[208px_minmax(0,1fr)]">
        {(wide || filtersOpen) && (
          <aside id="log-filters" aria-label="Filters" className="min-w-0 lg:max-h-[max(26rem,calc(100dvh-22rem))] lg:overflow-y-auto lg:pr-1">
            {facets}
          </aside>
        )}
        <section aria-label="Lines" className="card relative flex h-[max(24rem,calc(100dvh-12rem))] min-w-0 flex-col overflow-hidden lg:h-[max(26rem,calc(100dvh-22rem))]">
          {live && <LiveBar tail={tail} waiting={waitingCount} onShow={() => {
            setExpanded(null);
            setAtTop(true);
            setJumps(jumps + 1);
          }} />}
          {!search.data && search.isError ? (
            badQuery ? (
              <p className="m-auto px-6 text-center text-sm text-text-muted">{badQuery}.</p>
            ) : (
              <ErrorState className="m-auto border-0 bg-transparent" title="Unable to search the logs" onRetry={() => void search.refetch()} retrying={search.isFetching} />
            )
          ) : !search.data ? (
            <div className="space-y-2 p-4" aria-busy="true">
              {Array.from({ length: 12 }, (_, i) => (
                <Skeleton key={i} className="h-5" />
              ))}
            </div>
          ) : (
            <div className={cn('flex min-h-0 flex-1 flex-col transition-opacity', isPlaceholderData && 'opacity-60')}>
              <LogList
                lines={lines}
                terms={terms}
                query={q}
                withDay={withDay}
                wrap={wrap}
                expanded={expanded}
                onExpand={setExpanded}
                onQuery={setQuery}
                onContext={setContext}
                onAtTop={setAtTop}
                onNearEnd={loadMore}
                scrollKey={`${question}|${jumps}`}
                footer={
                  <ListEnd
                    empty={lines.length === 0}
                    live={live}
                    windowText={windowText}
                    from={last?.from ?? 0}
                    reached={last?.reached ?? 0}
                    complete={last?.complete ?? true}
                    more={hasNextPage}
                    loading={isFetchingNextPage}
                    onContinue={() => void fetchNextPage()}
                    widen={custom ? null : (allowed[allowed.indexOf(range) + 1] ?? null)}
                    onWiden={(r) => update({ range: r })}
                  />
                }
              />
            </div>
          )}
        </section>
      </div>

      <LogContextDialog line={context} onClose={() => setContext(null)} />
    </div>
  );
}

/* ── Header ─────────────────────────────────────────────────────────── */

function StoreLine({ overview, now }: { overview: LogOverview | undefined; now: number }) {
  if (!overview) return <>Search every host and container in one place</>;
  const { store } = overview;
  return (
    <>
      {overview.hosts.length > 0 ? (
        <>
          From <LogSources overview={overview} now={now} />, kept
        </>
      ) : (
        'No host is sending logs right now. Kept'
      )}{' '}
      {overview.retentionDays} days
      {store.kind === 'victorialogs' && ' in VictoriaLogs'}
      {store.kind === 'victorialogs' && !store.healthy && <span className="text-warn"> · not reachable right now{store.pendingLines > 0 && `, ${store.pendingLines.toLocaleString()} lines waiting`}</span>}
    </>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p role="status" className="flex items-start gap-2 rounded-lg border border-warn/30 bg-warn/5 px-3 py-2 text-xs text-text-secondary">
      <TriangleAlert className="mt-px size-3.5 shrink-0 text-warn" aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}

function SetupHint() {
  return (
    <EmptyState
      title="No host sends its logs yet"
      copy="Logs are off until you turn them on, host by host. Run this on a host that already has the agent. Its system journal shows up here a moment later."
      icon={<ScrollText className="h-6 w-6" aria-hidden="true" />}
      action={
        <div className="flex w-full max-w-2xl flex-col items-center gap-3 text-left">
          <div className="w-full">
            <CopyBlock text={`curl -fsSL ${GET_SH} \\\n  | sudo sh -s -- --logs`} />
            <p className="mt-2 text-xs text-text-muted">
              For container logs, also add <code className="whitespace-nowrap font-mono text-text-secondary">--docker</code>.
            </p>
          </div>
          <Link to="/settings?tab=agents" className="rounded-xs text-xs font-medium text-text-secondary underline decoration-text-faint underline-offset-4 hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
            Add a new host
          </Link>
        </div>
      }
    />
  );
}

/* ── Query bar ──────────────────────────────────────────────────────── */

const EXAMPLES: Array<[query: string, meaning: string]> = [
  ['timeout', 'Lines with this word, in any case'],
  ['"connection refused"', 'Lines with this exact phrase'],
  ['timeout -healthcheck', 'With one word but without the other'],
  ['level:error,critical', 'One level or the other'],
  ['host:docker* container:web', 'By origin; * stands for anything'],
  ['-unit:cron', 'Everything except this unit'],
];

function QueryBar({ query, error, onSubmit }: { query: string; error: string | null; onSubmit: (query: string) => void }) {
  const [draft, setDraft] = useState(query);
  const input = useRef<HTMLInputElement>(null);
  const run = (next: string) => next.trim() !== query && onSubmit(next.trim());

  return (
    <form
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        run(draft);
      }}
    >
      <div className="relative flex items-center">
        <Search className="pointer-events-none absolute left-3 size-4 text-text-muted" aria-hidden="true" />
        <input
          ref={input}
          type="search"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          maxLength={1_000}
          aria-label="Search logs"
          aria-invalid={error !== null}
          aria-describedby={error ? 'log-query-error' : undefined}
          placeholder='Search, for example "connection refused" level:error'
          className={cn('input-focus h-10 w-full rounded-lg border bg-surface-input pr-32 pl-9 font-mono text-[13px] text-text-primary placeholder:font-sans placeholder:text-text-muted [&::-webkit-search-cancel-button]:hidden', error ? 'border-crit/50' : 'border-surface-border')}
        />
        <div className="absolute right-1.5 flex items-center gap-1">
          {draft && (
            <button
              type="button"
              onClick={() => {
                setDraft('');
                run('');
                input.current?.focus();
              }}
              aria-label="Clear search"
              className="flex size-7 items-center justify-center rounded-md text-text-muted hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
            >
              <X className="size-3.5" />
            </button>
          )}
          <Popover>
            <PopoverTrigger asChild>
              <button type="button" aria-label="How to search" className="flex size-7 items-center justify-center rounded-md text-text-muted hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
                <CircleHelp className="size-3.5" />
              </button>
            </PopoverTrigger>
            <PopoverContent className="w-[min(400px,calc(100vw-1.5rem))] p-1.5">
              <ul>
                {EXAMPLES.map(([example, meaning]) => (
                  <li key={example}>
                    <PopoverClose asChild>
                      <button type="button" onClick={() => onSubmit(example)} className="flex w-full flex-col items-start rounded-md px-2 py-1.5 text-left hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
                        <code className="font-mono text-xs text-text-primary">{example}</code>
                        <span className="text-[11px] text-text-muted">{meaning}</span>
                      </button>
                    </PopoverClose>
                  </li>
                ))}
              </ul>
              <p className="px-2 pt-1.5 pb-1 text-[11px] text-text-muted">Fields: host, unit, container, level, source and project.</p>
            </PopoverContent>
          </Popover>
          <button type="submit" className="h-7 rounded-md bg-surface-active px-2.5 text-xs font-medium text-text-primary hover:bg-surface-border focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
            Search
          </button>
        </div>
      </div>
      {error && (
        <p id="log-query-error" role="alert" className="mt-1.5 text-xs text-crit">
          {error}.
        </p>
      )}
    </form>
  );
}

/* ── Chart header, live bar, list end ───────────────────────────────── */

const GROUP_SWATCH = { errors: 'bg-crit', warnings: 'bg-warn', other: 'bg-text-muted/55' } as const;

function HistogramHeader({ stats, failed, windowText, stale }: { stats: LogStats | undefined; failed: boolean; windowText: string; stale: boolean }) {
  const totals = stats && LEVEL_GROUPS.map((g) => stats.buckets.reduce((sum, b) => sum + stats.levels.reduce((n, level, i) => ((g.levels as readonly string[]).includes(level) ? n + b[i] : n), 0), 0));
  return (
    <div className={cn('flex flex-wrap items-center gap-x-4 gap-y-1 px-2 pb-1 text-xs', stale && 'opacity-60')}>
      <span className="font-medium text-text-primary tabular">
        {stats ? `${stats.total.toLocaleString()} ${stats.total === 1 ? 'line' : 'lines'}` : failed ? 'Lines over time' : 'Counting…'}
        {stats && !stats.complete && <span className="font-normal text-text-muted"> since {formatLogDate(stats.reached)}, counting stopped there. Pick a shorter window for the rest.</span>}
      </span>
      {totals && (
        <ul className="flex items-center gap-3 text-text-muted" aria-label="Legend">
          {LEVEL_GROUPS.map((g, i) => (
            <li key={g.key} className="flex items-center gap-1.5 tabular">
              <span className={cn('size-2 rounded-xs', GROUP_SWATCH[g.key])} aria-hidden="true" />
              {g.label} {totals[i].toLocaleString()}
            </li>
          ))}
        </ul>
      )}
      <span className="ml-auto hidden text-text-muted sm:inline">{windowText}</span>
    </div>
  );
}

function LiveBar({ tail, waiting, onShow }: { tail: LogTail; waiting: number; onShow: () => void }) {
  return (
    <>
      {tail.dropped > 0 && (
        <p role="status" className="border-b border-surface-border bg-warn/5 px-4 py-1.5 text-xs text-text-secondary">
          Lines come faster than a live view can show. {tail.dropped.toLocaleString()} were left out here; search finds all of them.
        </p>
      )}
      {waiting > 0 && (
        <button
          type="button"
          onClick={onShow}
          className="absolute top-2 left-1/2 z-10 flex h-7 -translate-x-1/2 items-center gap-1.5 rounded-full border border-surface-border bg-surface-elevated px-3 text-xs font-medium text-text-primary shadow-popover hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
        >
          <ArrowUp className="size-3.5" aria-hidden="true" />
          {waiting.toLocaleString()} new {waiting === 1 ? 'line' : 'lines'}
        </button>
      )}
    </>
  );
}

function ListEnd({
  empty,
  live,
  windowText,
  from,
  reached,
  complete,
  more,
  loading,
  onContinue,
  widen,
  onWiden,
}: {
  empty: boolean;
  live: boolean;
  windowText: string;
  from: number;
  reached: number;
  complete: boolean;
  more: boolean;
  loading: boolean;
  onContinue: () => void;
  widen: HistoryRange | null;
  onWiden: (range: HistoryRange) => void;
}) {
  const wrap = cn('flex flex-col items-center justify-center gap-2 px-6 text-center text-xs text-text-muted', empty ? 'h-full min-h-48' : 'py-4');
  if (loading) return <p className={wrap}>Reading older lines…</p>;
  if (more && !complete) {
    return (
      <div className={wrap}>
        <p>
          {empty ? 'Nothing found yet. ' : ''}Searched back to {formatLogDate(reached)}.
        </p>
        <button type="button" onClick={onContinue} className={TOOLBAR_BUTTON}>
          Keep searching
        </button>
      </div>
    );
  }
  if (more) return null;
  return (
    <div className={wrap}>
      {empty ? <p className="text-sm text-text-secondary">{live ? 'No matching lines yet. New ones appear here.' : 'No lines match this search.'}</p> : null}
      <p>{empty ? windowText : `Nothing older since ${formatLogDate(from)}.`}</p>
      {widen && (
        <button type="button" onClick={() => onWiden(widen)} className={TOOLBAR_BUTTON}>
          Search the {TIME_RANGES.find((r) => r.value === widen)!.long.toLowerCase()}
        </button>
      )}
    </div>
  );
}
