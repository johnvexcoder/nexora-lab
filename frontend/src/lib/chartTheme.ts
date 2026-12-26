import { useMemo } from 'react';
import { useTheme } from '@/store/theme';

/**
 * Canvas charts (ECharts) can't read CSS variables, so this resolves the
 * Mission Control tokens to concrete colours and re-resolves whenever the
 * theme or accent changes.
 */

/** DOM/SVG-safe colour for a channel token, e.g. tokenColor('crit'). */
export function tokenColor(name: string, alpha?: number): string {
  return alpha == null ? `rgb(var(--${name}))` : `rgb(var(--${name}) / ${alpha})`;
}

function readChannels(name: string): [number, number, number] {
  if (typeof document === 'undefined') return [128, 128, 128];
  const raw = getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
  const parts = raw.split(/[\s,]+/).map(Number);
  return parts.length >= 3 && parts.every((n) => Number.isFinite(n)) ? [parts[0], parts[1], parts[2]] : [128, 128, 128];
}

/** Concrete rgba() string for canvas renderers. */
export function resolveToken(name: string, alpha = 1): string {
  const [r, g, b] = readChannels(name);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export interface ChartTheme {
  text: string;
  muted: string;
  axis: string;
  grid: string;
  tooltipBg: string;
  tooltipBorder: string;
  tooltipText: string;
  accent: string;
  success: string;
  warn: string;
  crit: string;
  info: string;
  series: string[];
  fontFamily: string;
  monoFamily: string;
}

export function useChartTheme(): ChartTheme {
  const appearance = useTheme((s) => s.appearance);
  const accent = useTheme((s) => s.accent);

  return useMemo<ChartTheme>(
    () => ({
      text: resolveToken('text-secondary'),
      muted: resolveToken('text-muted'),
      axis: resolveToken('surface-border'),
      grid: resolveToken('surface-border', 0.6),
      tooltipBg: resolveToken('surface-elevated'),
      tooltipBorder: resolveToken('surface-border'),
      tooltipText: resolveToken('text-primary'),
      accent: resolveToken('accent'),
      success: resolveToken('success'),
      warn: resolveToken('warn'),
      crit: resolveToken('crit'),
      info: resolveToken('info'),
      series: [1, 2, 3, 4, 5].map((i) => resolveToken(`series-${i}`)),
      fontFamily: "'Inter Variable', ui-sans-serif, system-ui, sans-serif",
      monoFamily: "'JetBrains Mono Variable', ui-monospace, monospace",
    }),
    // appearance/accent are the inputs that change the resolved CSS variables
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [appearance, accent],
  );
}
