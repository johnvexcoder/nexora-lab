import crypto from 'node:crypto';
import { z } from 'zod';
import { getDb } from '../db/database';
import { hostList } from './model';
import { simulated } from './store';

/**
 * Silences and maintenance windows. Both keep alerts from opening incidents
 * and sending messages; the alerts themselves are still recorded.
 */

const MIN = 60_000;
const DAY_MS = 86_400_000;
const MAX_MUTES = 200;
/** Ended ones stay listed this long. */
const KEEP_MS = 30 * DAY_MS;

export function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const repeatSchema = z
  .object({
    /** Days it starts on, 0 = Sunday. */
    days: z.array(z.number().int().min(0).max(6)).min(1, 'pick at least one day').transform((d) => [...new Set(d)].sort()),
    start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a time like 02:30'),
    minutes: z.number().int().min(5).max(24 * 60),
    timeZone: z.string().max(64).refine(isTimeZone, 'is not a known time zone'),
  })
  .strict();
export type Repeat = z.output<typeof repeatSchema>;

const timestamp = z.number().int().min(0).max(8_640_000_000_000_000);

export const muteSchema = z
  .object({
    kind: z.enum(['silence', 'maintenance']),
    name: z.string().trim().min(1, 'say what it is for').max(120),
    hosts: hostList.default([]),
    rules: z.array(z.string().min(1).max(100)).max(200).default([]),
    /** Now, when left out. */
    startsAt: timestamp.optional(),
    /** Null only when it repeats: until someone deletes it. */
    endsAt: timestamp.nullable(),
    repeat: repeatSchema.nullable().default(null),
  })
  .strict()
  .refine((m) => m.repeat !== null || m.endsAt !== null, { path: ['endsAt'], message: 'say when it ends' })
  .refine((m) => m.endsAt === null || m.endsAt > (m.startsAt ?? 0), { path: ['endsAt'], message: 'must be after the start' });
export type MuteInput = z.output<typeof muteSchema>;

export interface Mute extends Omit<MuteInput, 'startsAt'> {
  id: string;
  startsAt: number;
  createdBy: string;
  createdAt: number;
}

/* ── Time ───────────────────────────────────────────────────────────── */

const formats = new Map<string, Intl.DateTimeFormat>();

/** The wall clock in a time zone, as if it were UTC. */
function wallClock(ts: number, timeZone: string): number {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    formats.set(timeZone, format);
  }
  const part = Object.fromEntries(format.formatToParts(ts).map((p) => [p.type, Number(p.value)]));
  return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second);
}

/** The moment a wall clock shows `wall`. In a skipped hour, the moment after it. */
function momentOf(wall: number, timeZone: string): number {
  const guess = wall - (wallClock(wall, timeZone) - wall);
  return guess - (wallClock(guess, timeZone) - wall);
}

/** The next time after `after` that clocks in a time zone show `at` on one of these weekdays; with `monthly` only the first of them in a month. */
export function nextTime(s: { days: number[]; at: string; timeZone: string; monthly?: boolean }, after: number): number {
  const [hour, minute] = s.at.split(':').map(Number);
  const today = Math.floor(wallClock(after, s.timeZone) / DAY_MS) * DAY_MS;
  for (let day = 0; day <= 62; day++) {
    const date = today + day * DAY_MS;
    if (!s.days.includes(new Date(date).getUTCDay()) || (s.monthly && new Date(date).getUTCDate() > 7)) continue;
    const at = momentOf(date + (hour * 60 + minute) * MIN, s.timeZone);
    if (at > after) return at;
  }
  return Infinity; // no weekday chosen
}

export interface Period {
  from: number;
  to: number | null;
}

/** The period a mute is in now, or the next one; null once it is over. */
export function currentOrNext(m: Pick<Mute, 'startsAt' | 'endsAt' | 'repeat'>, now: number): Period | null {
  if (m.endsAt !== null && m.endsAt <= now) return null;
  if (!m.repeat) return { from: m.startsAt, to: m.endsAt };
  const { days, start, minutes, timeZone } = m.repeat;
  const [hour, minute] = start.split(':').map(Number);
  const from = Math.max(now, m.startsAt);
  const today = Math.floor(wallClock(from, timeZone) / DAY_MS) * DAY_MS;
  // Yesterday's may still be running
  for (let day = -1; day <= 7; day++) {
    const date = today + day * DAY_MS;
    if (!days.includes(new Date(date).getUTCDay())) continue;
    const begins = momentOf(date + (hour * 60 + minute) * MIN, timeZone);
    const ends = begins + minutes * MIN;
    if (ends <= from) continue;
    if (m.endsAt !== null && begins >= m.endsAt) return null;
    return { from: Math.max(begins, m.startsAt), to: m.endsAt === null ? ends : Math.min(ends, m.endsAt) };
  }
  return null;
}

export function isActive(m: Mute, now: number): boolean {
  const period = currentOrNext(m, now);
  return period !== null && period.from <= now;
}

/* ── Storage ────────────────────────────────────────────────────────── */

interface MuteRow {
  id: string;
  kind: string;
  name: string;
  hosts: string;
  rules: string;
  starts_at: number;
  ends_at: number | null;
  repeat: string | null;
  created_by: string;
  created_at: number;
}

export function listMutes(now = Date.now()): Mute[] {
  return (getDb().prepare('SELECT * FROM alert_mutes WHERE simulated = ? AND (ends_at IS NULL OR ends_at > ?) ORDER BY created_at DESC').all(simulated(), now - KEEP_MS) as MuteRow[]).map((r) => ({
    id: r.id,
    kind: r.kind as Mute['kind'],
    name: r.name,
    hosts: JSON.parse(r.hosts) as string[],
    rules: JSON.parse(r.rules) as string[],
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    repeat: r.repeat ? (JSON.parse(r.repeat) as Repeat) : null,
    createdBy: r.created_by,
    createdAt: r.created_at,
  }));
}

/** Returns null once there are too many. */
export function createMute(input: MuteInput, by: string, now = Date.now()): Mute | null {
  const db = getDb();
  db.prepare('DELETE FROM alert_mutes WHERE ends_at IS NOT NULL AND ends_at <= ?').run(now - KEEP_MS);
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM alert_mutes WHERE simulated = ?').get(simulated()) as { n: number };
  if (n >= MAX_MUTES) return null;
  const mute: Mute = { ...input, id: crypto.randomUUID(), startsAt: input.startsAt ?? now, createdBy: by, createdAt: now };
  db.prepare(
    `INSERT INTO alert_mutes (id, kind, name, hosts, rules, starts_at, ends_at, repeat, simulated, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(mute.id, mute.kind, mute.name, JSON.stringify(mute.hosts), JSON.stringify(mute.rules), mute.startsAt, mute.endsAt, mute.repeat ? JSON.stringify(mute.repeat) : null, simulated(), by, now);
  return mute;
}

/** End one that is running, or delete one that has not started or is over. */
export function endMute(id: string, now = Date.now()): 'ended' | 'deleted' | null {
  const mute = listMutes(now).find((m) => m.id === id);
  if (!mute) return null;
  if (!mute.repeat && isActive(mute, now) && mute.startsAt < now) {
    getDb().prepare('UPDATE alert_mutes SET ends_at = ? WHERE id = ?').run(now, id);
    return 'ended';
  }
  getDb().prepare('DELETE FROM alert_mutes WHERE id = ?').run(id);
  return 'deleted';
}

/** Whether an alert of this rule on this host is kept quiet right now. */
export function muteCheck(now: number): (ruleId: string, hostKey: string) => boolean {
  const active = listMutes(now).filter((m) => isActive(m, now));
  return (ruleId, hostKey) => active.some((m) => (m.rules.length === 0 || m.rules.includes(ruleId)) && (m.hosts.length === 0 || m.hosts.includes(hostKey)));
}
