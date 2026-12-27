import { useMemo } from 'react';
import type { EChartsOption } from 'echarts';
import { EChart } from './EChart';
import { useChartTheme } from '@/lib/chartTheme';
import { escapeHtml, formatBucket, formatMetric, isolatedPoints } from '@/lib/explorer';
import { axisTooltip, timeAxis, valueAxis } from '@/lib/timeAxis';
import type { HistoryMetric, MetricsQueryResult } from '@/types';

export interface PlottedHost {
  hostId: string;
  name: string;
  /** Colour slot, 0-based. */
  slot: number;
  values: Array<number | null>;
  previous: Array<number | null> | null;
}

const PREVIOUS = ' (previous)';

function axisLabel(metric: HistoryMetric) {
  if (metric === 'netDown' || metric === 'netUp') return (v: number) => (v >= 1000 ? `${v / 1000}G` : v === 0 ? '0' : `${v}M`);
  if (metric === 'load') return (v: number) => String(v);
  return (v: number) => (metric === 'temp' ? `${v}°` : `${v}%`);
}

/** Several hosts, one metric, one axis. Drag across it to zoom in. */
export function ExplorerChart({
  result,
  hosts,
  directLabels,
  height,
  label,
  highlight,
  onSelectRange,
}: {
  result: MetricsQueryResult;
  hosts: PlottedHost[];
  /** Name each line at its end; needs horizontal room. */
  directLabels: boolean;
  height: number;
  label: string;
  highlight: string | null;
  onSelectRange?: (from: number, to: number) => void;
}) {
  const theme = useChartTheme();

  const option = useMemo<EChartsOption>(() => {
    const { metric, from, stepMs } = result;
    const count = Math.round((result.to - from) / stepMs);
    const at = (i: number) => from + i * stepMs;
    const points = (values: Array<number | null>) => values.map((v, i) => [at(i), v]);

    const line = (host: PlottedHost) => {
      const color = theme.series[host.slot];
      const dots = isolatedPoints(host.values);
      return {
        id: host.hostId,
        name: host.hostId,
        type: 'line' as const,
        data: points(host.values),
        z: 3,
        showSymbol: dots.size > 0,
        symbol: 'circle',
        symbolSize: dots.size > 0 ? (_v: unknown, p: { dataIndex: number }) => (dots.has(p.dataIndex) ? 6 : 0) : 8,
        lineStyle: { width: 2, color },
        itemStyle: { color, borderColor: theme.tooltipBg, borderWidth: 2 },
        emphasis: { focus: 'series' as const, lineStyle: { width: 2.5 } },
        blur: { lineStyle: { opacity: 0.25 } },
        ...(directLabels
          ? {
              endLabel: { show: true, distance: 8, color: theme.text, fontSize: 11, fontFamily: theme.fontFamily, width: 104, overflow: 'truncate' as const, formatter: () => host.name },
              labelLayout: { moveOverlap: 'shiftY' as const },
            }
          : {}),
      };
    };
    const ghost = (host: PlottedHost) => ({
      id: `${host.hostId}${PREVIOUS}`,
      name: `${host.hostId}${PREVIOUS}`,
      type: 'line' as const,
      data: points(host.previous!),
      z: 2,
      showSymbol: false,
      symbol: 'none',
      silent: true,
      lineStyle: { width: 1.5, type: 'dashed' as const, color: theme.series[host.slot], opacity: 0.55 },
      itemStyle: { color: theme.series[host.slot] },
      blur: { lineStyle: { opacity: 0.15 } },
    });

    return {
      animationDuration: 300,
      animationDurationUpdate: 0,
      grid: { left: 8, right: directLabels ? 124 : 16, top: 20, bottom: 8, outerBoundsMode: 'same', outerBoundsContain: 'axisLabel' },
      // The brush adds its own buttons unless told not to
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
        formatter: (params: unknown) => {
          const index = (params as Array<{ dataIndex: number }>)[0]?.dataIndex;
          if (index === undefined) return '';
          const comparing = hosts.some((h) => h.previous);
          const rows = [...hosts]
            .sort((a, b) => (b.values[index] ?? -Infinity) - (a.values[index] ?? -Infinity))
            .map((h) => {
              const before = comparing ? `<td style="padding:1px 0 1px 12px;color:${theme.muted};text-align:right">${formatMetric(metric, h.previous?.[index])}</td>` : '';
              return `<tr><td style="padding:1px 8px 1px 0"><span style="display:inline-block;width:12px;height:2px;vertical-align:middle;background:${theme.series[h.slot]}"></span></td><td style="font-weight:600;text-align:right;padding:1px 0">${formatMetric(metric, h.values[index])}</td>${before}<td style="padding:1px 0 1px 12px;color:${theme.text}">${escapeHtml(h.name)}</td></tr>`;
            })
            .join('');
          const head = comparing ? `<tr style="color:${theme.muted};font-size:10px"><td></td><td style="text-align:right">Now</td><td style="text-align:right;padding-left:12px">Before</td><td></td></tr>` : '';
          return `<div style="color:${theme.muted};font-size:11px;margin-bottom:4px">${formatBucket(at(index), stepMs)}</div><table style="border-collapse:collapse;font-variant-numeric:tabular-nums">${head}${rows}</table>`;
        },
      },
      xAxis: timeAxis(theme, from, at(count - 1)),
      yAxis: valueAxis(theme, axisLabel(metric), metric === 'temp' ? { scale: true } : metric === 'up' ? { min: 0, max: 100, interval: 25 } : { min: 0 }),
      series: [...hosts.filter((h) => h.previous).map(ghost), ...hosts.map(line)],
    };
  }, [result, hosts, directLabels, theme]);

  return <EChart option={option} height={height} label={label} highlight={highlight} onSelectRange={onSelectRange} />;
}
