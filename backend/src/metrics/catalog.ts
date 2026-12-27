/**
 * The host metrics Nexora keeps history for. One definition drives the SQLite
 * queries, the VictoriaMetrics series and the API's catalog, so a metric can't
 * mean one thing in a 1-hour chart and another in a 1-year chart.
 */

export const METRIC_KEYS = ['cpu', 'ram', 'disk', 'temp', 'netDown', 'netUp', 'load', 'up'] as const;
export type MetricKey = (typeof METRIC_KEYS)[number];
export type Aggregate = 'avg' | 'max';

export interface MetricDef {
  key: MetricKey;
  label: string;
  unit: string;
  /** SQL over a raw `metrics` row. NULL means "not measured", never zero. */
  raw: string;
  /** Column prefix in `metrics_rollup` (`<col>` average, `<col>_max` peak). */
  rollup: string | null;
  /** Series name in VictoriaMetrics, and what multiplies it back to `unit`. */
  series: string;
  scale: number;
  decimals: number;
}

const percentOf = (used: string, total: string) => `CASE WHEN ${total} > 0 THEN ${used} * 100.0 / ${total} END`;

export const METRICS: Record<MetricKey, MetricDef> = {
  cpu: { key: 'cpu', label: 'CPU', unit: '%', raw: 'cpu', rollup: 'cpu', series: 'nexora_host_cpu_percent', scale: 1, decimals: 1 },
  ram: { key: 'ram', label: 'Memory', unit: '%', raw: percentOf('ram_used_gb', 'ram_total_gb'), rollup: 'ram', series: 'nexora_host_memory_percent', scale: 1, decimals: 1 },
  disk: { key: 'disk', label: 'Storage', unit: '%', raw: percentOf('disk_used_gb', 'disk_total_gb'), rollup: 'disk', series: 'nexora_host_disk_percent', scale: 1, decimals: 1 },
  // Providers write 0 when a host has no sensor.
  temp: { key: 'temp', label: 'Temperature', unit: '°C', raw: 'CASE WHEN temp_c > 0 THEN temp_c END', rollup: 'temp', series: 'nexora_host_temperature_celsius', scale: 1, decimals: 1 },
  netDown: { key: 'netDown', label: 'Network in', unit: 'Mb/s', raw: 'net_down_mbps', rollup: 'net_down', series: 'nexora_host_network_receive_bytes_per_second', scale: 1 / 125_000, decimals: 2 },
  netUp: { key: 'netUp', label: 'Network out', unit: 'Mb/s', raw: 'net_up_mbps', rollup: 'net_up', series: 'nexora_host_network_transmit_bytes_per_second', scale: 1 / 125_000, decimals: 2 },
  load: { key: 'load', label: 'Load', unit: '', raw: 'load', rollup: 'load', series: 'nexora_host_load1', scale: 1, decimals: 2 },
  up: { key: 'up', label: 'Availability', unit: '%', raw: `CASE WHEN status = 'offline' THEN 0.0 ELSE 100.0 END`, rollup: null, series: 'nexora_host_up', scale: 100, decimals: 2 },
};

/** Metrics that have a rollup column pair. */
export const ROLLUP_METRICS = METRIC_KEYS.filter((k) => METRICS[k].rollup !== null);

export function isMetricKey(value: unknown): value is MetricKey {
  return typeof value === 'string' && (METRIC_KEYS as readonly string[]).includes(value);
}
