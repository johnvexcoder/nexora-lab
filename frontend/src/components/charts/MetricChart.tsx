import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { EChartsOption } from 'echarts';
import { endpoints } from '@/api/endpoints';
import type { HistoryPoint, HistoryRange, MetricKey, ServerRuntime } from '@/types';
import { EChart } from './EChart';
import { useChartTheme } from '@/lib/chartTheme';
import { cn } from '@/lib/utils';
import { useAccentHex } from '@/lib/theme';

export type { MetricKey };

interface MetricDef {
  key: MetricKey;
  label: string;
  unit: string;
  color: string;
  fmt: (v: number) => string;
  max?: number;
}

export const METRIC_DEFS: Record<MetricKey, MetricDef> = {
  cpu: { key: 'cpu', label: 'CPU', unit: '%', color: '#34D399', fmt: (v) => `${Math.round(v)}%`, max: 100 },
  ram: { key: 'ram', label: 'Memory', unit: '%', color: '#5C9CFF', fmt: (v) => `${Math.round(v)}%`, max: 100 },
  disk: { key: 'disk', label: 'Storage', unit: '%', color: '#F472B6', fmt: (v) => `${Math.round(v)}%`, max: 100 },
  temp: { key: 'temp', label: 'Temperature', unit: '°C', color: '#FB923C', fmt: (v) => `${Math.round(v)}°C` },
  netUp: { key: 'netUp', label: 'Upload', unit: 'Mb/s', color: '#C084FC', fmt: (v) => `${Math.round(v)} Mb/s` },
  netDown: { key: 'netDown', label: 'Download', unit: 'Mb/s', color: '#22D3EE', fmt: (v) => `${Math.round(v)} Mb/s` },
  load: { key: 'load', label: 'Load', unit: '', color: '#A78BFA', fmt: (v) => v.toFixed(2) },
};

const RANGES: { value: HistoryRange; label: string }[] = [
  { value: '15m', label: '15m' },
  { value: '1h', label: '1H' },
  { value: '6h', label: '6H' },
  { value: '24h', label: '24H' },
];

export function MetricChart({
  server,
  metric,
  range,
  onRangeChange,
  height = 240,
  bare = false,
}: {
  server: ServerRuntime;
  metric: MetricKey;
  range: HistoryRange;
  onRangeChange?: (range: HistoryRange) => void;
  height?: number;
  /** Chart only: no title row or range buttons (the page owns those). */
  bare?: boolean;
}) {
  const accent = useAccentHex();
  const def = useMemo(() => {
    return metric === 'cpu' ? { ...METRIC_DEFS.cpu, color: accent } : METRIC_DEFS[metric];
  }, [metric, accent]);

  const { data } = useQuery({
    queryKey: ['history', server.spec.id, range],
    queryFn: () => endpoints.servers.history(server.spec.id, range),
    refetchInterval: 30_000,
    staleTime: 20_000,
  });

  const theme = useChartTheme();
  const option = useMemo<EChartsOption>(() => {
    const points: HistoryPoint[] = data?.points ?? [];
    const times = points.map((p) => new Date(p.ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }));
    const values = points.map((p) => p[def.key]);

    return {
      grid: { left: 10, right: 14, top: 24, bottom: 8, containLabel: true },
      tooltip: {
        trigger: 'axis',
        backgroundColor: theme.tooltipBg,
        borderColor: theme.tooltipBorder,
        borderWidth: 1,
        padding: [6, 10],
        extraCssText: 'border-radius:8px;box-shadow:0 8px 24px -8px rgba(0,0,0,.5);',
        textStyle: { color: theme.tooltipText, fontSize: 12, fontFamily: theme.fontFamily },
        formatter: (params: unknown) => {
          const p = params as Array<{ axisValue: string; value: number }>;
          if (!p?.[0]) return '';
          return `<div style="font-weight:600">${p[0].axisValue}</div><div>${def.label}: <b style="color:${def.color}">${def.fmt(p[0].value)}</b></div>`;
        },
      },
      xAxis: {
        type: 'category',
        data: times,
        boundaryGap: false,
        axisLine: { lineStyle: { color: theme.axis } },
        axisTick: { show: false },
        axisLabel: { color: theme.muted, fontSize: 10, fontFamily: theme.monoFamily, interval: 'auto', hideOverlap: true },
      },
      yAxis: {
        type: 'value',
        max: def.max,
        axisLabel: { color: theme.muted, fontSize: 10, fontFamily: theme.monoFamily, formatter: (v: number) => `${v}${def.unit === '%' ? '%' : ''}` },
        splitLine: { lineStyle: { color: theme.grid, type: 'dashed' } },
      },
      series: [
        {
          name: def.label,
          type: 'line',
          data: values,
          smooth: 0.4,
          showSymbol: false,
          lineStyle: { width: 1.5, color: def.color },
          itemStyle: { color: def.color },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: `${def.color}2e` },
                { offset: 1, color: `${def.color}00` },
              ],
            },
          },
          emphasis: { focus: 'series' },
        },
      ],
    };
  }, [data, def, theme]);

  if (bare) return <EChart option={option} height={height} />;

  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="h-2.5 w-2.5 shrink-0 rounded-xs" style={{ backgroundColor: def.color }} />
          <span className="text-sm font-semibold text-text-primary">{def.label}</span>
          <span className="text-xs text-text-muted">
            {def.max ? `${def.max}% max` : ''}
          </span>
        </div>
        <div className="flex items-center gap-1 rounded-lg bg-overlay/5 p-0.5">
          {RANGES.map((r) => (
            <button
              key={r.value}
              onClick={() => onRangeChange?.(r.value)}
              className={cn(
                'flex min-h-11 items-center rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer',
                range === r.value
                  ? 'bg-accent/15 text-accent'
                  : 'text-text-muted hover:text-text-primary',
              )}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>
      <EChart option={option} height={height} />
    </div>
  );
}
