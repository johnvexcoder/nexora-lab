import { config } from '../config';
import { getDb, insertMetrics, rawRetentionMs } from '../db/database';
import { ROLLUP_MS } from '../metrics/grid';
import { DEMO_DISK, SERVER_SPECS } from '../mock-data/servers';
import { clamp, round } from '../telemetry/random';
import type { MetricSnapshot, ServerSpec } from '../types';

/**
 * Demo history: gives a fresh demo weeks of believable charts, and fills the
 * hole when a stopped demo is started again. Every row is flagged simulated.
 */

// A large fleet would take half a gigabyte and a minute to make up
const RAW_STEP_MS = SERVER_SPECS.length > 50 ? 60_000 : 10_000;
const DAY_MS = 86_400_000;
/** One past outage, so availability and gaps have something to show. */
const OUTAGE = { hostId: 'backup01', daysAgo: 9, hours: 3 };

/** The outage as it was recorded, which can be longer ago than on the first day. */
export function demoOutage(): { hostId: string; from: number; to: number } | null {
  const { from, to } = getDb()
    .prepare('SELECT MIN(ts) AS "from", MAX(ts) AS "to" FROM metrics_rollup WHERE server_id = ? AND up_n = 0 AND simulated = 1')
    .get(OUTAGE.hostId) as { from: number | null; to: number | null };
  return from === null || to === null ? null : { hostId: OUTAGE.hostId, from, to: to + ROLLUP_MS };
}

function seedOf(id: string): number {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}

function sample(spec: ServerSpec, ts: number, now: number, noise: number): MetricSnapshot {
  const p = spec.profile;
  const seed = seedOf(spec.id);
  const jitter = (size: number) => (Math.random() - 0.5) * 2 * size * noise;

  // Busier evenings, quieter nights, a slow drift, and storage jobs at 02:00
  const local = new Date(ts);
  const hour = local.getHours() + local.getMinutes() / 60;
  const daily = Math.sin(((hour - 14) / 24) * 2 * Math.PI);
  const drift = Math.sin(ts / (3.1 * DAY_MS) + seed);
  // Periods that never line up, so the curve doesn't look like a sine
  const wave = 0.4 * Math.sin(ts / 310_000 + seed) + 0.35 * Math.sin(ts / 1_130_000 + seed * 1.7) + 0.25 * Math.sin(ts / 2_870_000 + seed * 2.3);
  // A job now and then: pseudo-random per host and half hour, not per call
  const slot = Math.floor(ts / 1_800_000);
  const job = ((seed ^ (slot * 2_654_435_761)) >>> 0) % 100 < 7 ? Math.sin(((ts % 1_800_000) / 1_800_000) * Math.PI) : 0;
  const nightly = (spec.id.startsWith('nas') || spec.id.startsWith('backup')) && hour >= 2 && hour < 3.5 ? 1 : 0;

  const cpu = clamp(p.baseCpu + p.cpuAmplitude * (0.5 * daily + 0.25 * drift + 0.45 * wave) + nightly * 25 + job * 18 + jitter(p.cpuNoise), 1, 98);
  const age = (now - ts) / DAY_MS;
  const disk = DEMO_DISK[spec.id] ?? { used: 0.47, perDay: 0.001 + (seed % 5) * 0.0005 };
  const used = clamp(disk.used - age * disk.perDay + jitter(0.002), 0.05, 0.95);
  const traffic = 0.85 + 0.25 * daily + nightly * 1.5 + jitter(0.15);
  const outageStart = Math.floor(now / DAY_MS) * DAY_MS - OUTAGE.daysAgo * DAY_MS;
  const down = spec.id === OUTAGE.hostId && ts >= outageStart && ts < outageStart + OUTAGE.hours * 3_600_000;

  return {
    serverId: spec.id,
    timestamp: ts,
    cpu: round(cpu, 1),
    cpuCores: spec.cpuCores,
    ramUsedGb: round(clamp(p.baseRamGb + p.ramDriftGb * (0.6 * drift + 0.4 * wave) + jitter(p.ramDriftGb * 0.2), 0.5, spec.ramTotalGb * 0.95), 2),
    ramTotalGb: spec.ramTotalGb,
    diskUsedGb: round(spec.diskTotalGb * used, 1),
    diskTotalGb: spec.diskTotalGb,
    tempC: round(p.baseTemp + cpu * 0.12 + jitter(p.tempVariance * 0.5), 1),
    netUpMbps: Math.max(0, round(p.baseNetUpMbps * traffic, 1)),
    netDownMbps: Math.max(0, round(p.baseNetDownMbps * traffic, 1)),
    load: round((cpu / 100) * spec.cpuCores * 0.7, 2),
    uptimeSeconds: Math.max(60, Math.round((ts - (now - 90 * DAY_MS)) / 1000)),
    processes: p.processes,
    status: down ? 'offline' : 'online',
    reachability: down ? 'unreachable' : 'accessible',
    health: down ? 0 : 98,
    sensors: [],
  };
}

function seedRollups(from: number, to: number, now: number): number {
  // IGNORE: never replace history a real host already recorded
  const stmt = getDb().prepare(
    `INSERT OR IGNORE INTO metrics_rollup
       (server_id, ts, n, up_n, cpu, cpu_max, ram, ram_max, disk, disk_max, temp, temp_max,
        net_down, net_down_max, net_up, net_up_max, load, load_max, simulated)
     VALUES (?, ?, 30, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
  );
  let count = 0;
  getDb().transaction(() => {
    for (const spec of SERVER_SPECS) {
      const { cpuNoise, tempVariance } = spec.profile;
      for (let ts = from; ts < to; ts += ROLLUP_MS) {
        const s = sample(spec, ts, now, 0.3);
        if (s.status === 'offline') {
          stmt.run(spec.id, ts, 0, ...new Array<null>(14).fill(null));
        } else {
          const ram = (s.ramUsedGb / s.ramTotalGb) * 100;
          const disk = (s.diskUsedGb / s.diskTotalGb) * 100;
          const peak = 1 + Math.random() * 0.5;
          stmt.run(
            spec.id, ts, 30, s.cpu, Math.min(100, s.cpu + cpuNoise * (1 + Math.random())), ram, ram * 1.01, disk, disk,
            s.tempC, s.tempC + (tempVariance / 2) * Math.random(), s.netDownMbps, s.netDownMbps * peak,
            s.netUpMbps, s.netUpMbps * peak, s.load, s.load * 1.2,
          );
        }
        count++;
      }
    }
  })();
  return count;
}

/** Fill whatever part of the retention window the demo has no data for. */
export function seedDemoHistory(now = Date.now()): number {
  const range = (table: string) =>
    getDb().prepare(`SELECT MIN(ts) AS first, MAX(ts) AS last FROM ${table} WHERE simulated = 1`).get() as { first: number | null; last: number | null };
  const align = (ts: number) => Math.ceil(ts / ROLLUP_MS) * ROLLUP_MS;

  const raw = range('metrics');
  const rollups = range('metrics_rollup');
  const windowStart = align(now - rawRetentionMs());
  const hasRecentRaw = raw.last !== null && raw.last > windowStart;

  const rollupFrom = rollups.last !== null ? rollups.last + ROLLUP_MS : align(now - config.historyRollupDays * DAY_MS);
  const rollupTo = hasRecentRaw ? Math.floor(raw.first! / ROLLUP_MS) * ROLLUP_MS : windowStart;
  let count = seedRollups(rollupFrom, rollupTo, now);

  const rawFrom = hasRecentRaw ? raw.last! + RAW_STEP_MS : windowStart;
  for (const spec of SERVER_SPECS) {
    const rows: MetricSnapshot[] = [];
    for (let ts = rawFrom; ts <= now; ts += RAW_STEP_MS) rows.push(sample(spec, ts, now, 1));
    insertMetrics(rows, true);
    count += rows.length;
  }
  return count;
}
