import { useEffect } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { create } from 'zustand';
import { routeUsesTimeRange } from '@/lib/navigation';
import type { HistoryRange } from '@/types';

export const TIME_RANGES: Array<{ value: HistoryRange; label: string; long: string }> = [
  { value: '15m', label: '15m', long: 'Last 15 minutes' },
  { value: '1h', label: '1h', long: 'Last hour' },
  { value: '6h', label: '6h', long: 'Last 6 hours' },
  { value: '24h', label: '24h', long: 'Last 24 hours' },
  { value: '7d', label: '7d', long: 'Last 7 days' },
  { value: '30d', label: '30d', long: 'Last 30 days' },
  { value: '90d', label: '90d', long: 'Last 90 days' },
  { value: '1y', label: '1y', long: 'Last year' },
];

const VALID = new Set<string>(TIME_RANGES.map((r) => r.value));
export const DEFAULT_RANGE: HistoryRange = '1h';

export function parseRange(value: string | null | undefined): HistoryRange | null {
  return value && VALID.has(value) ? (value as HistoryRange) : null;
}

interface TimeRangeState {
  range: HistoryRange;
  setRange: (range: HistoryRange) => void;
}

function initialRange(): HistoryRange {
  if (typeof window === 'undefined') return DEFAULT_RANGE;
  return parseRange(new URLSearchParams(window.location.search).get('range')) ?? DEFAULT_RANGE;
}

/** Global time range shared by every history view; mirrored to `?range=`. */
export const useTimeRange = create<TimeRangeState>((set) => ({
  // Seeded from the URL so a pasted or reloaded link never flashes the default
  range: initialRange(),
  setRange: (range) => set({ range }),
}));

/**
 * Keeps `?range=` and the store in step so any view is linkable.
 * Mount once in the app shell.
 */
export function useTimeRangeUrlSync(): void {
  const [params, setParams] = useSearchParams();
  const { pathname } = useLocation();
  const range = useTimeRange((s) => s.range);
  const setRange = useTimeRange((s) => s.setRange);
  const fromUrl = parseRange(params.get('range'));

  // URL → store (initial load, back/forward, pasted links)
  useEffect(() => {
    if (fromUrl && fromUrl !== useTimeRange.getState().range) setRange(fromUrl);
  }, [fromUrl, setRange]);

  // store → URL; runs only when the range itself changes
  useEffect(() => {
    const current = params.get('range');
    if (current === range || (!current && range === DEFAULT_RANGE)) return;
    const next = new URLSearchParams(params);
    if (range === DEFAULT_RANGE) next.delete('range');
    else next.set('range', range);
    setParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range]);

  // Arriving on a history view with a remembered range: put it in the link too
  useEffect(() => {
    const remembered = useTimeRange.getState().range;
    if (!routeUsesTimeRange(pathname) || params.has('range') || remembered === DEFAULT_RANGE) return;
    const next = new URLSearchParams(params);
    next.set('range', remembered);
    setParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);
}
