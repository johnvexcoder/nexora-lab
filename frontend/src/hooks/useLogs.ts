import { useEffect, useRef, useState } from 'react';
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BACKEND_URL } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { mergeLines } from '@/lib/logs';
import type { HistoryRange, LogLine } from '@/types';

export interface LogWindow {
  range: HistoryRange;
  /** Fixed window; overrides `range`. */
  custom: { from: number; to: number } | null;
}

const PAGE = 200;
/** Live lines kept in the browser. */
const MAX_LIVE = 5_000;

function windowParams(q: string, window: LogWindow): URLSearchParams {
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (window.custom) {
    params.set('from', String(window.custom.from));
    params.set('to', String(window.custom.to));
  } else {
    params.set('range', window.range);
  }
  return params;
}

export function useLogOverview(enabled = true) {
  return useQuery({ queryKey: ['logs', 'overview'], queryFn: endpoints.logs.overview, refetchInterval: 30_000, enabled });
}

/** Pages of lines, newest first. `live` starts a fresh list for the tail to extend. */
export function useLogSearch(q: string, window: LogWindow, live: boolean) {
  return useInfiniteQuery({
    queryKey: ['logs', 'search', q, window.custom ?? window.range, live],
    queryFn: ({ pageParam }) => {
      const params = windowParams(q, window);
      params.set('limit', String(PAGE));
      if (pageParam) {
        // Stay in the window the first page was cut from, though time moves on
        params.delete('range');
        params.set('from', String(pageParam.from));
        params.set('to', String(pageParam.to));
        params.set('before', String(pageParam.before));
      }
      return endpoints.logs.search(params);
    },
    initialPageParam: null as { from: number; to: number; before: number } | null,
    getNextPageParam: (last) => (last.next === null ? undefined : { from: last.from, to: last.to, before: last.next }),
    placeholderData: keepPreviousData,
    // A list that reloads itself moves under the reader; the tail is for that
    staleTime: live ? 0 : 60_000,
    gcTime: live ? 0 : 5 * 60_000,
    retry: false,
  });
}

export function useLogStats(q: string, window: LogWindow, live: boolean) {
  return useQuery({
    queryKey: ['logs', 'stats', q, window.custom ?? window.range],
    queryFn: () => endpoints.logs.stats(windowParams(q, window)),
    refetchInterval: live ? 5_000 : false,
    placeholderData: keepPreviousData,
    staleTime: live ? 0 : 60_000,
    retry: false,
  });
}

/** The latest lines of one host, for its page. */
export function useRecentLogs(q: string, limit: number, enabled: boolean) {
  return useQuery({
    queryKey: ['logs', 'recent', q, limit],
    queryFn: () => endpoints.logs.search(new URLSearchParams({ q, range: '24h', limit: String(limit) })),
    refetchInterval: 10_000,
    enabled,
    retry: false,
  });
}

export function useLogContext(line: LogLine | null, scope: 'stream' | 'host') {
  return useQuery({
    queryKey: ['logs', 'context', line?.id, line?.stream, scope],
    queryFn: () => endpoints.logs.context(new URLSearchParams({ id: String(line!.id), stream: String(line!.stream), scope, count: '50' })),
    enabled: line !== null,
    placeholderData: keepPreviousData,
  });
}

export function useSavedLogQueries(enabled = true) {
  return useQuery({ queryKey: ['logs', 'saved'], queryFn: endpoints.logs.saved, staleTime: 60_000, enabled, retry: false });
}

export function useSaveLogQuery() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ name, query }: { name: string; query: string }) => endpoints.logs.save(name, query),
    onSuccess: () => client.invalidateQueries({ queryKey: ['logs', 'saved'] }),
  });
}

export function useDeleteLogQuery() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => endpoints.logs.removeSaved(id),
    onSettled: () => client.invalidateQueries({ queryKey: ['logs', 'saved'] }),
  });
}

export type TailStatus = 'off' | 'connecting' | 'live' | 'reconnecting';

export interface LogTail {
  status: TailStatus;
  /** Lines that arrived since the tail started, newest first. */
  lines: LogLine[];
  /** Lines the server left out because they came too fast. */
  dropped: number;
}

const NO_TAIL: LogTail = { status: 'off', lines: [], dropped: 0 };

/**
 * Follow new lines after line `after`; null waits. The browser reconnects by
 * itself after a lost connection, but gives up on an error page, for example
 * from a proxy while the Core restarts. Then this tries again, ever slower.
 */
export function useLogTail(q: string, after: number | null): LogTail {
  const [tail, setTail] = useState<LogTail>(NO_TAIL);
  const last = useRef(0);

  useEffect(() => {
    setTail(after === null ? NO_TAIL : { status: 'connecting', lines: [], dropped: 0 });
    if (after === null) return;
    last.current = after;
    let source: EventSource;
    let timer = 0;
    let failures = 0;

    const open = () => {
      const params = new URLSearchParams({ q, after: String(last.current) });
      source = new EventSource(`${BACKEND_URL}/logs/tail?${params}`);
      source.onopen = () => {
        failures = 0;
        setTail((t) => ({ ...t, status: 'live' }));
      };
      source.onmessage = (event) => {
        const lines = JSON.parse(event.data as string) as LogLine[];
        for (const line of lines) last.current = Math.max(last.current, line.id);
        setTail((t) => ({ ...t, lines: mergeLines(t.lines, lines).slice(0, MAX_LIVE) }));
      };
      source.addEventListener('dropped', (event) => {
        setTail((t) => ({ ...t, dropped: t.dropped + Number((event as MessageEvent<string>).data) }));
      });
      source.onerror = () => {
        setTail((t) => ({ ...t, status: 'reconnecting' }));
        if (source.readyState !== EventSource.CLOSED) return;
        timer = window.setTimeout(open, Math.min(30_000, 2_000 * 2 ** failures++));
      };
    };
    open();
    return () => {
      window.clearTimeout(timer);
      source.close();
    };
  }, [q, after]);

  return tail;
}
