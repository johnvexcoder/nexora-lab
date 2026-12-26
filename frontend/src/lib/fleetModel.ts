/**
 * Fleet presentation model shared by Overview, Fleet, Workloads and host
 * detail. Pure functions only, so every surface agrees on the same numbers,
 * thresholds and attention rules.
 */
import { classifyEntity, type EntityCategory } from '@/lib/infrastructure/entity';
import { detectDistro, type Distro } from '@/lib/distro';
import { pct } from '@/lib/utils';
import type { ServerRuntime, ServerStatus } from '@/types';

export const CATEGORY_LABEL: Record<EntityCategory, string> = {
  hypervisor: 'Hypervisor',
  physical: 'Bare metal',
  vm: 'VM',
  lxc: 'LXC',
  containerHost: 'Container host',
  storage: 'Storage',
  gateway: 'Gateway',
  switch: 'Switch',
};

export interface HostRow {
  id: string;
  name: string;
  hostname: string;
  ip: string;
  os: string;
  distro: Distro;
  category: EntityCategory;
  categoryLabel: string;
  platform: string;
  isVirtual: boolean;
  parentId: string | null;
  parentName: string | null;
  clusterId: string | null;
  status: ServerStatus;
  health: number;
  cpu: number;
  cores: number;
  load: number;
  ramPct: number;
  ramUsedGb: number;
  ramTotalGb: number;
  diskPct: number;
  diskUsedGb: number;
  diskTotalGb: number;
  /** Own temperature reading; null when the entity reports no sensor. */
  temp: number | null;
  netDown: number;
  netUp: number;
  uptimeSeconds: number;
  lastSeen: number;
  containerCount: number | null;
  vmCount: number | null;
  history: ServerRuntime['history'];
}

export function toHostRows(servers: ServerRuntime[]): HostRow[] {
  const nameById = new Map(servers.map((s) => [s.spec.id, s.spec.name || s.spec.hostname || s.spec.id]));
  return servers.map((s) => {
    const p = classifyEntity(s);
    return {
      id: s.spec.id,
      name: p.displayName,
      hostname: s.spec.hostname,
      ip: s.spec.ip,
      os: s.spec.os,
      distro: detectDistro(s.spec.os),
      category: p.category,
      categoryLabel: CATEGORY_LABEL[p.category],
      platform: p.platform,
      isVirtual: p.isVirtual,
      parentId: s.spec.parentId ?? null,
      parentName: s.spec.parentId ? nameById.get(s.spec.parentId) ?? s.spec.parentId : null,
      clusterId: s.spec.clusterId ?? null,
      status: s.status,
      health: s.health,
      cpu: s.cpu,
      cores: s.spec.cpuCores,
      load: s.load,
      ramPct: pct(s.ramUsedGb, s.spec.ramTotalGb),
      ramUsedGb: s.ramUsedGb,
      ramTotalGb: s.spec.ramTotalGb,
      diskPct: pct(s.diskUsedGb, s.spec.diskTotalGb),
      diskUsedGb: s.diskUsedGb,
      diskTotalGb: s.spec.diskTotalGb,
      temp: p.temperature.available ? p.temperature.value : null,
      netDown: s.netDownMbps,
      netUp: s.netUpMbps,
      uptimeSeconds: s.uptimeSeconds,
      lastSeen: s.lastSeen,
      containerCount: p.containerCount,
      vmCount: p.vmCount,
      history: s.history,
    };
  });
}

/* ── Thresholds & tone ───────────────────────────────────────────────── */

export type MetricKind = 'cpu' | 'ram' | 'disk' | 'temp';
export type Tone = 'ok' | 'warn' | 'crit';

export const THRESHOLDS: Record<MetricKind, { warn: number; crit: number }> = {
  cpu: { warn: 80, crit: 92 },
  ram: { warn: 85, crit: 95 },
  disk: { warn: 85, crit: 95 },
  temp: { warn: 75, crit: 85 },
};

export function toneFor(metric: MetricKind, value: number | null | undefined): Tone {
  if (value == null || !Number.isFinite(value)) return 'ok';
  const t = THRESHOLDS[metric];
  return value >= t.crit ? 'crit' : value >= t.warn ? 'warn' : 'ok';
}

export const TONE_TEXT: Record<Tone, string> = { ok: 'text-text-primary', warn: 'text-warn', crit: 'text-crit' };
export const TONE_BAR: Record<Tone, string> = { ok: 'bg-text-secondary/70', warn: 'bg-warn', crit: 'bg-crit' };

/* ── Attention ───────────────────────────────────────────────────────── */

export interface AttentionItem {
  row: HostRow;
  severity: 'warn' | 'crit';
  reasons: string[];
}

const METRIC_NAME: Record<MetricKind, string> = { cpu: 'CPU', ram: 'Memory', disk: 'Disk', temp: 'Temperature' };

export function attentionFor(row: HostRow): AttentionItem | null {
  const reasons: string[] = [];
  let severity: 'warn' | 'crit' | null = null;
  const bump = (s: 'warn' | 'crit') => {
    severity = severity === 'crit' || s === 'crit' ? 'crit' : 'warn';
  };

  if (row.status === 'offline') {
    reasons.push('Offline');
    bump('crit');
  } else if (row.status === 'degraded') {
    reasons.push('Degraded');
    bump('warn');
  }

  if (row.status !== 'offline') {
    const values: Record<MetricKind, number | null> = { cpu: row.cpu, ram: row.ramPct, disk: row.diskPct, temp: row.temp };
    for (const metric of ['cpu', 'ram', 'disk', 'temp'] as MetricKind[]) {
      const tone = toneFor(metric, values[metric]);
      if (tone === 'ok') continue;
      const v = values[metric] as number;
      reasons.push(`${METRIC_NAME[metric]} ${Math.round(v)}${metric === 'temp' ? '°C' : '%'}`);
      bump(tone);
    }
  }

  return severity ? { row, severity, reasons } : null;
}

/**
 * Worst-first sort key: offline > degraded > threshold breaches, then the
 * hottest of CPU / memory / disk as a tiebreaker.
 */
export function severityScore(row: HostRow): number {
  const status = row.status === 'offline' ? 3000 : row.status === 'degraded' ? 2000 : 0;
  const item = attentionFor(row);
  const breach = item ? (item.severity === 'crit' ? 1000 : 500) : 0;
  const hottest = row.status === 'offline' ? 0 : Math.max(row.cpu, row.ramPct, row.diskPct);
  return status + breach + hottest;
}

/** Hosts that need a human, critical first, then by number of reasons. */
export function needsAttention(rows: HostRow[]): AttentionItem[] {
  return rows
    .map(attentionFor)
    .filter((x): x is AttentionItem => x !== null)
    .sort((a, b) => (a.severity === b.severity ? b.reasons.length - a.reasons.length || a.row.name.localeCompare(b.row.name) : a.severity === 'crit' ? -1 : 1));
}

/* ── Fleet aggregates ────────────────────────────────────────────────── */

export interface FleetTotals {
  hosts: number;
  online: number;
  degraded: number;
  offline: number;
  avgCpu: number | null;
  avgRam: number | null;
  diskUsedGb: number;
  diskTotalGb: number;
  netDown: number;
  netUp: number;
  vms: number;
  lxc: number;
}

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export function fleetTotals(rows: HostRow[]): FleetTotals {
  const reporting = rows.filter((r) => r.status !== 'offline');
  const physical = rows.filter((r) => !r.isVirtual);
  // Guest disks live on their hypervisor's storage; count bare metal plus
  // storage appliances (which usually own passthrough disks).
  const storage = rows.filter((r) => r.diskTotalGb > 0 && (!r.isVirtual || r.category === 'storage'));
  return {
    hosts: rows.length,
    online: rows.filter((r) => r.status === 'online').length,
    degraded: rows.filter((r) => r.status === 'degraded').length,
    offline: rows.filter((r) => r.status === 'offline').length,
    avgCpu: avg(reporting.map((r) => r.cpu)),
    avgRam: avg(reporting.filter((r) => r.ramTotalGb > 0).map((r) => r.ramPct)),
    diskUsedGb: storage.reduce((a, r) => a + r.diskUsedGb, 0),
    diskTotalGb: storage.reduce((a, r) => a + r.diskTotalGb, 0),
    // Edge traffic: count physical hosts only so guest traffic isn't double counted
    netDown: (physical.length ? physical : rows).reduce((a, r) => a + r.netDown, 0),
    netUp: (physical.length ? physical : rows).reduce((a, r) => a + r.netUp, 0),
    vms: rows.filter((r) => r.isVirtual && r.category !== 'lxc').length,
    lxc: rows.filter((r) => r.category === 'lxc').length,
  };
}

/**
 * Fleet-wide series for a history key: element-wise average (or sum) of each
 * host's ring buffer, aligned on the most recent sample.
 */
export function fleetSeries(rows: HostRow[], key: keyof ServerRuntime['history'], mode: 'avg' | 'sum' = 'avg', points = 48): number[] {
  const series = rows.map((r) => r.history?.[key] ?? []).filter((s) => s.length > 0);
  if (!series.length) return [];
  const len = Math.min(points, Math.max(...series.map((s) => s.length)));
  const out: number[] = [];
  for (let i = len; i >= 1; i--) {
    const vals = series.map((s) => s[s.length - i]).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (!vals.length) continue;
    const total = vals.reduce((a, b) => a + b, 0);
    out.push(mode === 'sum' ? total : total / vals.length);
  }
  return out;
}

/** Top-N rows by a numeric accessor, descending. */
export function topBy(rows: HostRow[], pick: (r: HostRow) => number | null, n = 5): HostRow[] {
  return rows
    .filter((r) => r.status !== 'offline' && pick(r) != null)
    .sort((a, b) => (pick(b) ?? 0) - (pick(a) ?? 0))
    .slice(0, n);
}

/* ── Formatting ──────────────────────────────────────────────────────── */

export function formatRate(mbps: number): string {
  if (!Number.isFinite(mbps)) return '—';
  if (mbps >= 1000) return `${(mbps / 1000).toFixed(mbps >= 10_000 ? 0 : 1)} Gb/s`;
  return `${Math.round(mbps)} Mb/s`;
}

export function formatCapacity(gb: number): string {
  if (!Number.isFinite(gb) || gb <= 0) return '—';
  if (gb >= 1024) return `${(gb / 1024).toFixed(gb >= 10 * 1024 ? 0 : 1)} TB`;
  return `${Math.round(gb)} GB`;
}

export function formatUptimeShort(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  if (d > 0) return `${d}d ${h}h`;
  const m = Math.floor((seconds % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export const STATUS_ORDER: Record<ServerStatus, number> = { offline: 0, degraded: 1, online: 2 };
