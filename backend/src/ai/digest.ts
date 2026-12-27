import { alertsOf, type IncidentRow } from '../alerts/incidents';
import { simulated } from '../alerts/store';
import { listChannels, type Message } from '../alerts/channels';
import { enqueue } from '../alerts/deliver';
import { BASE_URL } from '../alerts/engine';
import { config } from '../config';
import { getDb } from '../db/database';
import { queryHistory } from '../metrics/history';
import { Hosts } from '../operate/hosts';
import { updatesOf } from '../operate/updates';
import type { MetricsProvider } from '../providers/types';
import { getBoolSetting, getIntSetting, getJsonSetting, getSetting } from '../security/settings';
import { dispatchNotification } from '../services/notificationBus';
import { copilotOn } from './copilot';
import { eventsBetween } from './events';
import { slopePerDay } from './insight';
import { writeTime } from './time';
import { write } from './writer';

/** Once a day: what the last 24 hours were like, from what Nexora measured. An AI may add a few words. */

const DAY = 86_400_000;
const KEEP_MS = 180 * DAY;

export const DIGEST_SETTINGS = { enabled: 'digest.enabled', hour: 'digest.hour', ai: 'digest.ai', channels: 'digest.channels' } as const;

export interface Digest {
  day: string;
  from: number;
  to: number;
  hosts: { total: number; online: number; offline: string[] };
  /** Hosts that were not there all the time. */
  downtime: Array<{ id: string; name: string; percent: number; minutes: number }>;
  incidents: Array<{ id: number; title: string; severity: string; openedAt: number; resolvedAt: number | null; hosts: string[] }>;
  changes: Array<{ ts: number; text: string }>;
  storage: Array<{ id: string; name: string; percent: number; perDay: number; fullInDays: number | null }>;
  updates: { pending: number; security: number; hosts: string[]; restart: string[] };
  intro: { text: string; model: string } | null;
}

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
export const dayOf = (ts: number): string => writeTime(ts, zone()).slice(0, 10);

export async function collect(provider: MetricsProvider, now = Date.now()): Promise<Digest> {
  const hosts = new Hosts(provider);
  const all = [...hosts.all()];
  const [from, to] = [now - DAY, now];
  const ids = all.map((h) => h.id);

  const up = ids.length === 0 ? null : await queryHistory({ metrics: ['up'], hostIds: ids, from, to, maxPoints: 300 });
  const downtime = all.flatMap((h) => {
    const known = (up?.values.get('up')?.get(h.id) ?? []).filter((v): v is number => v !== null);
    if (known.length === 0) return [];
    const percent = known.reduce((a, b) => a + b, 0) / known.length;
    const minutes = Math.round(((100 - percent) / 100) * known.length * (up!.grid.stepMs / 60_000));
    return minutes >= 1 ? [{ id: h.id, name: h.name, percent: Math.round(percent * 100) / 100, minutes }] : [];
  }).sort((a, b) => b.minutes - a.minutes);

  const disk = ids.length === 0 ? null : await queryHistory({ metrics: ['disk'], hostIds: ids, from: now - 7 * DAY, to: now, maxPoints: 200 });
  const storage = all.flatMap((h) => {
    const points = (disk?.values.get('disk')?.get(h.id) ?? []).flatMap((v, i) => (v === null ? [] : [{ v, ts: disk!.grid.from + i * disk!.grid.stepMs }]));
    const perDay = slopePerDay(points) ?? 0;
    const percent = points.at(-1)?.v;
    if (percent === undefined) return [];
    const fullInDays = perDay > 0.1 ? Math.round((100 - percent) / perDay) : null;
    return percent >= 80 || (fullInDays !== null && fullInDays <= 60) ? [{ id: h.id, name: h.name, percent: Math.round(percent), perDay: Math.round(perDay * 10) / 10, fullInDays }] : [];
  }).sort((a, b) => (a.fullInDays ?? 9_999) - (b.fullInDays ?? 9_999) || b.percent - a.percent).slice(0, 8);

  const incidents = (getDb().prepare('SELECT * FROM incidents WHERE simulated = ? AND opened_at <= ? AND (resolved_at IS NULL OR resolved_at >= ?) ORDER BY opened_at DESC LIMIT 50').all(simulated(), to, from) as IncidentRow[])
    .map((i) => ({ id: i.id, title: i.title, severity: i.severity, openedAt: i.opened_at, resolvedAt: i.resolved_at, hosts: [...new Set(alertsOf(i.id).map((a) => a.host_name))] }));

  const known = all.map((h) => ({ h, u: updatesOf(h.key) })).filter((x) => x.u);
  return {
    day: dayOf(now), from, to,
    hosts: { total: all.length, online: all.filter((h) => h.online).length, offline: all.filter((h) => !h.online).map((h) => h.name) },
    downtime: downtime.slice(0, 20),
    incidents,
    changes: eventsBetween(hosts, { from, to }).filter((e) => e.change).map(({ ts, text }) => ({ ts, text })).slice(-30),
    storage,
    updates: {
      pending: known.reduce((n, { u }) => n + u!.packages.length, 0),
      security: known.reduce((n, { u }) => n + (u!.tellsSecurity ? u!.packages.filter((p) => p.security).length : 0), 0),
      hosts: known.filter(({ u }) => u!.packages.length > 0).map(({ h }) => h.name),
      restart: known.filter(({ u }) => u!.restart).map(({ h }) => h.name),
    },
    intro: null,
  };
}

/** The digest in a few lines, for a phone. */
export function inWords(d: Digest): { title: string; text: string; severity: Message['severity'] } {
  const open = d.incidents.filter((i) => i.resolvedAt === null);
  const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const quiet = d.incidents.length === 0 && d.hosts.offline.length === 0;
  const lines = [
    ...(d.intro ? [d.intro.text.replace(/\*\*/g, ''), ''] : []),
    `${d.hosts.online} of ${d.hosts.total} hosts are online${d.hosts.offline.length > 0 ? `. Offline: ${d.hosts.offline.slice(0, 5).join(', ')}` : ''}.`,
    ...(d.incidents.length > 0 ? [`${count(d.incidents.length, 'incident')}, ${open.length === 0 ? 'all over' : `${open.length} still open`}:`, ...d.incidents.slice(0, 5).map((i) => `• ${i.title}${i.resolvedAt === null ? ' (open)' : ''}`)] : []),
    ...(d.downtime.length > 0 ? [`Not there all the time: ${d.downtime.slice(0, 5).map((h) => `${h.name} (${h.minutes} min)`).join(', ')}.`] : []),
    ...d.storage.filter((s) => s.fullInDays !== null).slice(0, 3).map((s) => `${s.name}: storage at ${s.percent}%, full in about ${count(s.fullInDays!, 'day')} at this rate.`),
    ...(d.updates.pending > 0 ? [`${count(d.updates.pending, 'update')} on ${count(d.updates.hosts.length, 'host')}${d.updates.security > 0 ? `, ${d.updates.security} for security` : ''}.`] : []),
    ...(d.updates.restart.length > 0 ? [`Waiting for a restart: ${d.updates.restart.slice(0, 5).join(', ')}.`] : []),
    ...(d.changes.length > 0 ? [`${count(d.changes.length, 'change')} in the last 24 hours.`] : []),
  ];
  return { title: open.length > 0 ? `Daily digest: ${count(open.length, 'open incident')}` : quiet ? 'Daily digest: a quiet day' : 'Daily digest', text: lines.join('\n'), severity: open.some((i) => i.severity === 'critical') || d.hosts.offline.length > 0 ? 'warning' : 'info' };
}

const store = (d: Digest, now: number) => getDb().prepare('INSERT OR REPLACE INTO digests (day, digest, created_at, simulated) VALUES (?, ?, ?, ?)').run(d.day, JSON.stringify(d), now, simulated());

export function getDigest(day: string): Digest | null {
  const row = getDb().prepare('SELECT digest FROM digests WHERE day = ? AND simulated = ?').get(day, simulated()) as { digest: string } | undefined;
  return row ? (JSON.parse(row.digest) as Digest) : null;
}

export const digestDays = (): string[] => (getDb().prepare('SELECT day FROM digests WHERE simulated = ? ORDER BY day DESC LIMIT 180').all(simulated()) as Array<{ day: string }>).map((r) => r.day);

/** Put today's together and keep it, in place of an earlier one of today. */
export async function makeDigest(provider: MetricsProvider, now = Date.now()): Promise<Digest> {
  const digest = await collect(provider, now);
  if (getBoolSetting(DIGEST_SETTINGS.ai) && copilotOn() && !config.mockMode) {
    try {
      digest.intro = await write('Write the opening of the daily digest: at most 70 words on what matters from the last 24 hours and what to do first today. If nothing matters, say so in one sentence.', inWords(digest).text + `\n\nWhat was changed:\n${digest.changes.map((c) => `- ${writeTime(c.ts, zone())} ${c.text}`).join('\n') || '- nothing'}`);
    } catch (err) {
      console.warn('[digest] without words from the AI:', err instanceof Error ? err.message : err);
    }
  }
  store(digest, now);
  getDb().prepare('DELETE FROM digests WHERE created_at < ?').run(now - KEEP_MS);
  return digest;
}

/** Tell people about it, where they asked to be told. */
export function sendDigest(d: Digest, now = Date.now()): void {
  const words = inWords(d);
  dispatchNotification({ id: `ntf-digest-${d.day}`, title: words.title, message: words.text, severity: words.severity === 'warning' ? 'warning' : 'info', timestamp: now, read: false });
  const wanted = new Set(getJsonSetting<string[]>(DIGEST_SETTINGS.channels, []));
  const base = getSetting(BASE_URL).replace(/\/+$/, '');
  for (const channel of listChannels()) {
    if (channel.enabled && channel.ready && wanted.has(channel.id)) enqueue(channel, { event: 'system', ...words, at: now, ...(base && { url: `${base}/digest/${d.day}` }) }, null, now);
  }
}

/** Called every minute. Once a day, at or after the hour people picked. */
export async function digestIfDue(provider: MetricsProvider, now = Date.now()): Promise<boolean> {
  if (!getBoolSetting(DIGEST_SETTINGS.enabled)) return false;
  const time = writeTime(now, zone());
  if (Number(time.slice(11, 13)) < getIntSetting(DIGEST_SETTINGS.hour, 8)) return false;
  const sent = getDb().prepare(`SELECT value FROM settings WHERE key = 'digest.lastSent'`).get() as { value: string } | undefined;
  if (sent && sent.value >= time.slice(0, 10)) return false;
  // First written down, then made: something that fails must not come back every minute
  getDb().prepare(`INSERT INTO settings (key, value, updated_at) VALUES ('digest.lastSent', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(time.slice(0, 10), now);
  sendDigest(await makeDigest(provider, now), now);
  return true;
}
