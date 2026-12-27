import { useMemo } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { EChartsOption } from 'echarts';
import { endpoints } from '@/api/endpoints';
import type { HistoryRange, MetricKey, ServerRuntime } from '@/types';
import { EChart } from './EChart';
import { useChartTheme } from '@/lib/chartTheme';
import { formatBucket, formatMetric, isolatedPoints } from '@/lib/explorer';
import { axisTooltip, timeAxis, valueAxis } from '@/lib/timeAxis';

export type { MetricKey };

interface MetricDef {
  key: MetricKey;
  label: string;
  /** Chart colour slot; each metric has its own panel, so this is only a tint. */
  series: 1 | 2 | 3 | 4 | 5;
}

export const METRIC_DEFS: Record<MetricKey, MetricDef> = {
  cpu: { key: 'cpu', label: 'CPU', series: 1 },
  ram: { key: 'ram', label: 'Memory', series: 2 },
  disk: { key: 'disk', label: 'Storage', series: 5 },
  temp: { key: 'temp', label: 'Temperature', series: 3 },
  netUp: { key: 'netUp', label: 'Network out', series: 4 },
  netDown: { key: 'netDown', label: 'Network in', series: 2 },
  load: { key: 'load', label: 'Load', series: 4 },
};

const PERCENT = new Set<MetricKey>(['cpu', 'ram', 'disk']);

/** One metric of one host. The page owns the title and the time range. */
export function MetricChart({ server, metric, range, height = 240 }: { server: ServerRuntime; metric: MetricKey; range: HistoryRange; height?: number }) {
  const { data } = useQuery({
    queryKey: ['history', server.spec.id, range],
    queryFn: () => endpoints.servers.history(server.spec.id, range),
    refetchInterval: 30_000,
    staleTime: 20_000,
    placeholderData: keepPreviousData,
  });

  const theme = useChartTheme();
  const option = useMemo<EChartsOption>(() => {
    const def = METRIC_DEFS[metric];
    const color = theme.series[def.series - 1];
    const points = data?.points ?? [];
    const stepMs = data?.stepMs ?? 0;
    const values = points.map((p) => p[metric]);
    const dots = isolatedPoints(values);

    return {
      animationDuration: 300,
      grid: { left: 8, right: 14, top: 16, bottom: 6, outerBoundsMode: 'same', outerBoundsContain: 'axisLabel' },
      tooltip: {
        ...axisTooltip(theme),
        formatter: (params: unknown) => {
          const value = (params as Array<{ value: [number, number | null] }>)[0]?.value;
          if (!value) return '';
          return `<div style="font-weight:600">${formatMetric(metric, value[1])}</div><div style="color:${theme.muted};font-size:11px">${formatBucket(value[0], stepMs)}</div>`;
        },
      },
      xAxis: points.length ? timeAxis(theme, points[0].ts, points[points.length - 1].ts) : { type: 'time', show: false },
      yAxis: valueAxis(theme, (v) => (PERCENT.has(metric) ? `${v}%` : metric === 'temp' ? `${v}°` : `${v}`), PERCENT.has(metric) ? { min: 0, max: 100, interval: 25 } : { scale: metric === 'temp' }),
      series: [
        {
          name: def.label,
          type: 'line',
          data: points.map((p, i) => [p.ts, values[i]]),
          showSymbol: dots.size > 0,
          symbol: 'circle',
          symbolSize: dots.size > 0 ? (_v: unknown, p: { dataIndex: number }) => (dots.has(p.dataIndex) ? 5 : 0) : 7,
          lineStyle: { width: 2, color },
          itemStyle: { color },
          // Fill down to a baseline only where the baseline is zero
          ...(metric === 'temp' ? {} : { areaStyle: { color, opacity: 0.08 } }),
        },
      ],
    };
  }, [data, metric, theme]);

  return <EChart option={option} height={height} label={`${METRIC_DEFS[metric].label} of ${server.spec.name}, last ${range}`} />;
}
