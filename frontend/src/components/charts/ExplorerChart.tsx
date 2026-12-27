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

/** The range a host usually stays in, on the grid of the chart. */
export interface UsualBand {
  slot: number;
  low: Array<number | null>;
  high: Array<number | null>;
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
  highlight = null,
  onSelectRange,
  band = null,
  limit = null,
  shade,
  shadeTone = 'warn',
}: {
  result: MetricsQueryResult;
  hosts: PlottedHost[];
  /** Name each line at its end; needs horizontal room. */
  directLabels: boolean;
  height: number | '100%';
  label: string;
  highlight?: string | null;
  onSelectRange?: (from: number, to: number) => void;
  band?: UsualBand | null;
  /** The limit of a rule, as a line across. */
  limit?: number | null;
  /** Stretches to point out behind the lines. Must not change on every render. */
  shade?: Array<{ from: number; to: number }>;
  shadeTone?: 'warn' | 'crit' | 'info';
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

    // Two stacked areas: an invisible one up to the low end, then the range itself
    const range = band
      ? [
          { key: 'low', data: points(band.low), areaStyle: undefined },
          {
            key: 'high',
            data: points(band.high.map((high, i) => (high === null || (band.low[i] ?? null) === null ? null : high - band.low[i]!))),
            areaStyle: { color: theme.series[band.slot], opacity: 0.13 },
          },
        ].map(({ key, data, areaStyle }) => ({
          id: `usual-${key}`,
          name: `usual-${key}`,
          type: 'line' as const,
          stack: 'usual',
          stackStrategy: 'all' as const,
          data,
          z: 1,
          silent: true,
          symbol: 'none',
          lineStyle: { opacity: 0 },
          areaStyle,
          emphasis: { disabled: true },
          blur: { areaStyle: { opacity: 0.13 }, lineStyle: { opacity: 0 } },
        }))
      : [];

    // Invisible data stretches the axis, so the limit is always in sight
    const end = at(count - 1);
    const rule =
      limit === null
        ? []
        : [
            {
              id: 'limit',
              name: 'limit',
              type: 'line' as const,
              data: [[from, limit], [end, limit]],
              z: 2,
              silent: true,
              symbol: 'none',
              lineStyle: { opacity: 0 },
              markLine: {
                silent: true,
                symbol: 'none',
                animation: false,
                data: [{ yAxis: limit }],
                lineStyle: { type: 'solid' as const, width: 1, color: theme.muted },
                label: { position: 'insideStartTop' as const, formatter: `Limit ${axisLabel(metric)(limit)}`, color: theme.text, fontSize: 11, fontFamily: theme.fontFamily },
              },
            },
          ];

    const spans = (shade ?? []).map((s) => ({ from: Math.max(from, s.from), to: Math.min(end, s.to) })).filter((s) => s.to > s.from);
    const marks =
      spans.length === 0
        ? []
        : [
            {
              id: 'shade',
              name: 'shade',
              type: 'line' as const,
              data: [],
              silent: true,
              markArea: { silent: true, animation: false, itemStyle: { color: theme[shadeTone], opacity: 0.1 }, data: spans.map((s) => [{ xAxis: s.from }, { xAxis: s.to }]) },
            },
          ];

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
          const [low, high] = [band?.low[index] ?? null, band?.high[index] ?? null];
          const usual = low === null || high === null ? '' : `<div style="color:${theme.muted};margin-top:4px">Usually ${formatMetric(metric, low)} to ${formatMetric(metric, high)}</div>`;
          const head = comparing ? `<tr style="color:${theme.muted};font-size:10px"><td></td><td style="text-align:right">Now</td><td style="text-align:right;padding-left:12px">Before</td><td></td></tr>` : '';
          return `<div style="color:${theme.muted};font-size:11px;margin-bottom:4px">${formatBucket(at(index), stepMs)}</div><table style="border-collapse:collapse;font-variant-numeric:tabular-nums">${head}${rows}</table>${usual}`;
        },
      },
      xAxis: timeAxis(theme, from, at(count - 1)),
      // Next to a limit, what counts is how far away it is, not the whole scale
      yAxis: valueAxis(theme, axisLabel(metric), metric === 'up' ? { min: 0, max: 100, interval: 25 } : metric === 'temp' || limit !== null ? { scale: true } : { min: 0 }),
      // The tooltip reads the first series, so the lines lead
      series: [...hosts.map(line), ...hosts.filter((h) => h.previous).map(ghost), ...range, ...rule, ...marks] as EChartsOption['series'],
    };
  }, [result, hosts, directLabels, theme, band, limit, shade, shadeTone]);

  return <EChart option={option} height={height} label={label} highlight={highlight} onSelectRange={onSelectRange} />;
}
