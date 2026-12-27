import { useMemo } from 'react';
import type { EChartsOption } from 'echarts';
import { EChart } from '@/components/charts/EChart';
import { useChartTheme } from '@/lib/chartTheme';
import { formatBucket } from '@/lib/explorer';
import { LEVEL_META } from '@/lib/logs';
import { axisTooltip, timeAxis, valueAxis } from '@/lib/timeAxis';
import type { LogStats } from '@/types';

/** Two levels share a colour: red says "look here", the tooltip says which. */
export const LEVEL_GROUPS = [
  { key: 'errors', label: 'Errors', levels: ['critical', 'error'], token: 'crit' },
  { key: 'warnings', label: 'Warnings', levels: ['warning'], token: 'warn' },
  { key: 'other', label: 'Other', levels: ['info', 'debug'], token: 'text-faint' },
] as const;

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

/** Lines over time, errors at the base. Drag across it to zoom in. */
export function LogHistogram({ stats, height, label, onSelectRange }: { stats: LogStats; height: number; label: string; onSelectRange?: (from: number, to: number) => void }) {
  const theme = useChartTheme();

  const option = useMemo<EChartsOption>(() => {
    const { from, to, stepMs, buckets, levels } = stats;
    const colors = { errors: theme.crit, warnings: theme.warn, other: theme.muted };
    return {
      animation: false,
      grid: { left: 8, right: 8, top: 8, bottom: 4, outerBoundsMode: 'same', outerBoundsContain: 'axisLabel' },
      toolbox: { show: false },
      brush: {
        xAxisIndex: 0,
        brushType: 'lineX',
        brushMode: 'single',
        transformable: false,
        throttleType: 'debounce',
        throttleDelay: 0,
        brushStyle: { borderWidth: 1, color: theme.axis, borderColor: theme.muted, opacity: 0.35 },
        inBrush: {},
        outOfBrush: {},
      } as EChartsOption['brush'],
      tooltip: {
        ...axisTooltip(theme),
        axisPointer: { type: 'shadow' as const, shadowStyle: { color: theme.axis, opacity: 0.35 } },
        formatter: (params: unknown) => {
          const index = (params as Array<{ dataIndex: number }>)[0]?.dataIndex;
          if (index === undefined) return '';
          const counts = buckets[index];
          const total = counts.reduce((a, b) => a + b, 0);
          const rows = levels
            .map((level, i) => {
              if (counts[i] === 0) return '';
              const group = LEVEL_GROUPS.find((g) => (g.levels as readonly string[]).includes(level))!;
              return `<tr><td style="padding:1px 8px 1px 0"><span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${colors[group.key]}"></span></td><td style="font-weight:600;text-align:right">${counts[i].toLocaleString('en-US')}</td><td style="padding-left:12px;color:${theme.text}">${LEVEL_META[level].label}</td></tr>`;
            })
            .join('');
          return `<div style="color:${theme.muted};font-size:11px;margin-bottom:4px">${formatBucket(from + index * stepMs, stepMs)}</div>${total === 0 ? 'No lines' : `<table style="border-collapse:collapse;font-variant-numeric:tabular-nums">${rows}</table>`}`;
        },
      },
      xAxis: timeAxis(theme, from, to),
      yAxis: { ...valueAxis(theme, (v) => compact.format(v), { min: 0 }), splitNumber: 2, minInterval: 1 },
      series: LEVEL_GROUPS.map((group) => ({
        id: group.key,
        name: group.label,
        type: 'bar' as const,
        stack: 'lines',
        barWidth: '80%',
        // One error among a thousand lines still has to show
        barMinHeight: group.key === 'other' ? 1 : 3,
        itemStyle: { color: colors[group.key], opacity: group.key === 'other' ? 0.55 : 1 },
        // A bar stands for the span after its time, so it's drawn in the middle
        data: buckets.map((counts, i) => {
          const n = levels.reduce((sum, level, l) => ((group.levels as readonly string[]).includes(level) ? sum + counts[l] : sum), 0);
          return [from + (i + 0.5) * stepMs, n === 0 ? '-' : n];
        }),
      })),
    };
  }, [stats, theme]);

  return <EChart option={option} height={height} label={label} onSelectRange={onSelectRange} />;
}
