import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { endpoints } from '@/api/endpoints';
import { usualGrid } from '@/lib/explorer';
import { TIME_RANGES } from '@/store/timeRange';
import type { HistoryMetric, HistoryRange, MetricsQueryResult } from '@/types';

/** What the metrics store holds: metrics, usable ranges, retention, health. */
export function useMetricsCatalog(enabled = true) {
  return useQuery({
    queryKey: ['metrics-catalog'],
    queryFn: endpoints.metrics.catalog,
    refetchInterval: 60_000,
    staleTime: 30_000,
    enabled,
  });
}

/** Range choices the store can answer. Without a catalog, the first day. */
export function useAvailableRanges(enabled = true) {
  const { data } = useMetricsCatalog(enabled);
  const allowed: HistoryRange[] = data?.ranges ?? ['15m', '1h', '6h', '24h'];
  return TIME_RANGES.filter((r) => allowed.includes(r.value));
}

export interface MetricsWindow {
  range: HistoryRange;
  /** Fixed window; overrides `range`. */
  custom: { from: number; to: number } | null;
}

/**
 * How the plotted hosts compare to their own usual. `band` is the one whose
 * range is drawn. Reads two weeks of history per host, so only ask when shown.
 */
export function useUsual(result: MetricsQueryResult | undefined, hosts: string[], band: string | null, enabled: boolean) {
  const params = new URLSearchParams();
  const grid = result && usualGrid(result);
  if (result && grid) {
    params.set('metric', result.metric);
    params.set('from', String(grid.from));
    params.set('to', String(grid.to));
    params.set('stepMs', String(grid.stepMs));
    if (band) params.set('band', band);
    for (const id of hosts) params.append('host', id);
  }
  return useQuery({
    queryKey: ['metrics-usual', params.toString()],
    queryFn: async () => ({ ...(await endpoints.metrics.usual(params)), ...grid! }),
    enabled: enabled && grid !== undefined && hosts.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    retry: false,
  });
}

export function useMetricsQuery(metric: HistoryMetric, agg: 'avg' | 'max', window: MetricsWindow, compare: boolean) {
  const params = new URLSearchParams({ metric, agg });
  if (window.custom) {
    params.set('from', String(window.custom.from));
    params.set('to', String(window.custom.to));
  } else {
    params.set('range', window.range);
  }
  if (compare) params.set('compare', '1');

  return useQuery({
    queryKey: ['metrics-query', params.toString()],
    queryFn: () => endpoints.metrics.query(params),
    // A fixed window doesn't move; a rolling one gains a point per bucket
    refetchInterval: window.custom ? false : (q) => Math.min(60_000, Math.max(10_000, q.state.data?.stepMs ?? 15_000)),
    staleTime: 8_000,
    placeholderData: keepPreviousData,
  });
}
