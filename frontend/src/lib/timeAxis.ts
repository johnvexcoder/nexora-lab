import type { ChartTheme } from '@/lib/chartTheme';

/** Shared look of every time-series chart: axis, grid lines and tooltip. */

export function timeAxis(theme: ChartTheme, from: number, to: number) {
  return {
    type: 'time' as const,
    min: from,
    max: to,
    axisLine: { lineStyle: { color: theme.axis } },
    axisTick: { show: false },
    splitLine: { show: false },
    axisLabel: {
      color: theme.muted,
      fontSize: 10,
      fontFamily: theme.monoFamily,
      hideOverlap: true,
      formatter: { year: '{yyyy}', month: '{d} {MMM}', day: '{d} {MMM}', hour: '{HH}:{mm}', minute: '{HH}:{mm}', second: '{HH}:{mm}:{ss}', none: '{HH}:{mm}' },
    },
  };
}

export function valueAxis(theme: ChartTheme, format: (v: number) => string, extra: { min?: number; max?: number; interval?: number; scale?: boolean } = {}) {
  return {
    type: 'value' as const,
    splitNumber: 4,
    ...extra,
    axisLabel: { color: theme.muted, fontSize: 10, fontFamily: theme.monoFamily, formatter: format },
    splitLine: { lineStyle: { color: theme.grid, width: 1 } },
  };
}

export function axisTooltip(theme: ChartTheme) {
  return {
    trigger: 'axis' as const,
    confine: true,
    backgroundColor: theme.tooltipBg,
    borderColor: theme.tooltipBorder,
    borderWidth: 1,
    padding: [8, 10],
    extraCssText: 'border-radius:8px;box-shadow:0 8px 24px -8px rgba(0,0,0,.5);',
    textStyle: { color: theme.tooltipText, fontSize: 12, fontFamily: theme.fontFamily },
    axisPointer: { type: 'line' as const, lineStyle: { color: theme.muted, width: 1, type: 'solid' as const } },
  };
}
