import { z } from 'zod';
import { isActive, isTimeZone, listMutes } from '../alerts/mutes';
import { simulated } from '../alerts/store';
import { getDb } from '../db/database';
import { queryHistory } from '../metrics/history';
import type { MetricsProvider } from '../providers/types';
import { getBoolSetting, getJsonSetting, setSetting } from '../security/settings';
import type { ServerRuntime } from '../types';
import { boardsChanged } from './changes';

/**
 * The public status page. Anybody who can reach Nexora can read it, so it says
 * only what somebody wrote for it: public names, and whether each thing works.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Longest history the page shows. */
export const MAX_DAYS = 90;
/** Notices that are over stay on the page this long. */
const PAST_NOTICES_MS = 14 * DAY;
const CACHE_MS = 10_000;

const id = z.string().regex(/^[\w-]{1,40}$/);
const time = z.number().int().min(0).max(8_640_000_000_000_000);

const itemSchema = z
  .object({
    id,
    name: z.string().trim().min(1, 'give it a name').max(80),
    description: z.string().trim().max(200).default(''),
    kind: z.enum(['host', 'container', 'stack']),
    /** A host's key, or `<host key>/<container or compose project>`. */
    target: z.string().min(1, 'pick what it stands for').max(400),
  })
  .strict()
  .refine((i) => i.kind === 'host' || /.\/[^/]+$/.test(i.target), { path: ['target'], message: 'pick what it stands for' });
export type StatusItem = z.output<typeof itemSchema>;

const noticeSchema = z
  .object({
    id,
    kind: z.enum(['info', 'problem', 'maintenance']),
    title: z.string().trim().min(1, 'give it a title').max(120),
    text: z.string().trim().max(2_000).default(''),
    startsAt: time,
    endsAt: time.nullable().default(null),
    /** Items it is about. Those under maintenance are shown as such, and it doesn't count against them. */
    items: z.array(id).max(200).default([]),
  })
  .strict()
  .refine((n) => n.endsAt === null || n.endsAt > n.startsAt, { path: ['endsAt'], message: 'must be after the start' })
  .refine((n) => n.kind !== 'maintenance' || n.endsAt !== null, { path: ['endsAt'], message: 'say when maintenance ends' });
export type Notice = z.output<typeof noticeSchema>;

export const pageSchema = z
  .object({
    enabled: z.boolean(),
    title: z.string().trim().min(1, 'give the page a title').max(80),
    intro: z.string().trim().max(500).default(''),
    timeZone: z.string().max(64).refine(isTimeZone, 'is not a known time zone'),
    days: z.union([z.literal(30), z.literal(60), z.literal(90)]).default(90),
    groups: z.array(z.object({ name: z.string().trim().max(80).default(''), items: z.array(itemSchema).max(100) }).strict()).max(20).default([]),
    notices: z.array(noticeSchema).max(100).default([]),
  })
  .strict()
  .refine((p) => new Set(p.groups.flatMap((g) => g.items.map((i) => i.id))).size === p.groups.reduce((n, g) => n + g.items.length, 0), { path: ['groups'], message: 'two items have the same id' });
export type PageInput = z.output<typeof pageSchema>;

export interface Page extends PageInput {
  /** Counts up with every change, so nobody overwrites what they haven't seen. */
  version: number;
}

const settingKey = () => (simulated() ? 'status.page.demo' : 'status.page');

export function getPage(): Page {
  return getJsonSetting<Page>(settingKey(), {
    version: 0, enabled: false, title: 'Service status', intro: '', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', days: 90, groups: [], notices: [],
  });
}

const itemsOf = (page: PageInput): StatusItem[] => page.groups.flatMap((g) => g.items);
/** Counted by what it stands for, so that it can get another name. */
const countedAs = (i: StatusItem): string => `${i.kind}:${i.target}`;

/** Null when somebody else has saved another version since. */
export function savePage(input: PageInput, version: number, now = Date.now()): Page | null {
  if (getPage().version !== version) return null;
  const known = new Set(itemsOf(input).map((i) => i.id));
  const page: Page = {
    ...input,
    notices: input.notices
      // Long over, or about things that are gone
      .filter((n) => n.endsAt === null || n.endsAt > now - 365 * DAY)
      .map((n) => ({ ...n, items: n.items.filter((i) => known.has(i)) })),
    version: version + 1,
  };
  setSetting(settingKey(), JSON.stringify(page));
  cached = null;
  boardsChanged();
  return page;
}

/* ── What works right now ───────────────────────────────────────────── */

export type ItemState = 'up' | 'degraded' | 'down' | 'maintenance' | 'unknown';

/** Whether somebody keeps the alerts of a host quiet because they work on it. */
function hostsUnderMaintenance(now: number): (key: string) => boolean {
  const windows = listMutes(now).filter((m) => m.kind === 'maintenance' && m.rules.length === 0 && isActive(m, now));
  return (key) => windows.some((m) => m.hosts.length === 0 || m.hosts.includes(key));
}

export class StatusNow {
  private readonly servers: Map<string, ServerRuntime>;
  private readonly quiet: (key: string) => boolean;

  constructor(provider: MetricsProvider, private readonly page: PageInput, private readonly now: number) {
    this.servers = new Map(provider.getServers().map((s) => [s.agentHostId ?? s.spec.id, s]));
    this.quiet = hostsUnderMaintenance(now);
  }

  of(item: StatusItem): ItemState {
    const slash = item.kind === 'host' ? item.target.length : item.target.lastIndexOf('/');
    const key = item.target.slice(0, slash);
    const announced = this.page.notices.some((n) => n.kind === 'maintenance' && n.startsAt <= this.now && (n.endsAt ?? Infinity) > this.now && n.items.includes(item.id));
    if (announced || this.quiet(key)) return 'maintenance';

    const host = this.servers.get(key);
    // Not the same as down: nobody is looking at it any more
    if (!host) return 'unknown';
    if (host.status === 'offline') return 'down';
    if (item.kind === 'host') return 'up';
    const name = item.target.slice(slash + 1);
    const parts = (host.containers ?? []).filter((c) => (item.kind === 'container' ? c.name === name : c.composeProject === name));
    const running = parts.filter((c) => c.running);
    if (running.length === 0) return 'down';
    return running.length < parts.length || running.some((c) => c.health === 'unhealthy') ? 'degraded' : 'up';
  }
}

/* ── Days ───────────────────────────────────────────────────────────── */

const formats = new Map<string, Intl.DateTimeFormat>();

/** The date in a time zone, like 2026-12-27. */
export function dayOf(ts: number, timeZone: string): string {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    formats.set(timeZone, format);
  }
  return format.format(ts);
}

/** The last days up to today, oldest first. */
export function lastDays(count: number, timeZone: string, now: number): string[] {
  const today = Date.parse(`${dayOf(now, timeZone)}T00:00:00Z`);
  return Array.from({ length: count }, (_, i) => new Date(today - (count - 1 - i) * DAY).toISOString().slice(0, 10));
}

function add(item: string, day: string, good: number, total: number): void {
  getDb()
    .prepare(
      `INSERT INTO status_days (item, day, good, total, simulated) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(item, day, simulated) DO UPDATE SET good = good + excluded.good, total = total + excluded.total`,
    )
    .run(item, day, good, total, simulated());
}

/** Look at everything on the page once. Maintenance and what nobody watches don't count. */
export function countMinute(provider: MetricsProvider, now = Date.now()): void {
  const page = getPage();
  const items = itemsOf(page);
  if (items.length === 0) return;
  const status = new StatusNow(provider, page, now);
  const day = dayOf(now, page.timeZone);
  getDb().transaction(() => {
    const done = new Set<string>();
    for (const item of items) {
      const state = status.of(item);
      if (state === 'maintenance' || state === 'unknown' || done.has(countedAs(item))) continue;
      done.add(countedAs(item));
      // It answers, if not well
      add(countedAs(item), day, state === 'down' ? 0 : 1, 1);
    }
    getDb().prepare('DELETE FROM status_days WHERE day < ? AND simulated = ?').run(dayOf(now - (MAX_DAYS + 7) * DAY, page.timeZone), simulated());
  })();
}

/** Hosts have a history from before they were on the page. */
export async function fillFromHistory(provider: MetricsProvider, now = Date.now()): Promise<void> {
  const page = getPage();
  const has = getDb().prepare('SELECT 1 FROM status_days WHERE item = ? AND simulated = ? LIMIT 1');
  const fresh = [...new Map(itemsOf(page).filter((i) => i.kind === 'host' && !has.get(countedAs(i), simulated())).map((i) => [i.target, i])).values()];
  const ids = new Map(provider.getServers().map((s) => [s.agentHostId ?? s.spec.id, s.spec.id]));
  const known = fresh.filter((i) => ids.has(i.target));
  if (known.length === 0) return;
  const { grid, values } = await queryHistory({ metrics: ['up'], hostIds: known.map((i) => ids.get(i.target)!), from: now - MAX_DAYS * DAY, to: now, maxPoints: MAX_DAYS * 24 + 24, minStep: HOUR });
  const minutes = grid.stepMs / MIN;
  getDb().transaction(() => {
    for (const item of known) {
      const days = new Map<string, { good: number; total: number }>();
      values.get('up')!.get(ids.get(item.target)!)!.forEach((v, i) => {
        if (v === null) return;
        const day = dayOf(grid.from + i * grid.stepMs, page.timeZone);
        const sum = days.get(day) ?? { good: 0, total: 0 };
        days.set(day, { good: sum.good + (v / 100) * minutes, total: sum.total + minutes });
      });
      // Counted since by the minute? Then that is better than an estimate
      const put = getDb().prepare('INSERT OR IGNORE INTO status_days (item, day, good, total, simulated) VALUES (?, ?, ?, ?, ?)');
      for (const [day, { good, total }] of days) put.run(countedAs(item), day, good, total, simulated());
    }
  })();
  cached = null;
}

/* ── The page ───────────────────────────────────────────────────────── */

export interface PublicItem {
  name: string;
  description: string;
  state: ItemState;
  /** Percent over all days; null when nothing was counted yet. */
  uptime: number | null;
  /** One per day, oldest first. */
  days: Array<number | null>;
}

export interface PublicPage {
  title: string;
  intro: string;
  timeZone: string;
  /** The days the bars stand for, oldest first. */
  days: string[];
  groups: Array<{ name: string; items: PublicItem[] }>;
  notices: Array<Omit<Notice, 'id' | 'items'> & { items: string[] }>;
  updatedAt: number;
}

/** 99.996 is not 100: something was down. */
const percent = (good: number, total: number): number | null => (total > 0 ? Math.floor((good / total) * 10_000 + 1e-6) / 100 : null);

export function renderPage(provider: MetricsProvider, page: Page, now = Date.now()): PublicPage {
  const status = new StatusNow(provider, page, now);
  const days = lastDays(page.days, page.timeZone, now);
  const read = getDb().prepare('SELECT day, good, total FROM status_days WHERE item = ? AND day >= ? AND simulated = ?');
  const names = new Map(itemsOf(page).map((i) => [i.id, i.name]));
  return {
    title: page.title,
    intro: page.intro,
    timeZone: page.timeZone,
    days,
    groups: page.groups
      .filter((g) => g.items.length > 0)
      .map((g) => ({
        name: g.name,
        items: g.items.map((item): PublicItem => {
          const rows = new Map((read.all(countedAs(item), days[0], simulated()) as Array<{ day: string; good: number; total: number }>).map((r) => [r.day, r]));
          const sum = [...rows.values()].reduce((a, r) => ({ good: a.good + r.good, total: a.total + r.total }), { good: 0, total: 0 });
          return {
            name: item.name, description: item.description, state: status.of(item), uptime: percent(sum.good, sum.total),
            days: days.map((d) => { const r = rows.get(d); return r ? percent(r.good, r.total) : null; }),
          };
        }),
      })),
    notices: page.notices
      .filter((n) => n.endsAt === null || n.endsAt > now - PAST_NOTICES_MS)
      .sort((a, b) => b.startsAt - a.startsAt)
      .map(({ id: _id, items, ...n }) => ({ ...n, items: items.flatMap((i) => names.get(i) ?? []) })),
    updatedAt: now,
  };
}

let cached: { page: PublicPage; until: number } | null = null;

/** What everybody may see; null while there is no page. */
export function publicPage(provider: MetricsProvider, now = Date.now()): PublicPage | null {
  // An emergency lock closes everything that is open to the world
  if (getBoolSetting('security.emergencyLock')) return null;
  if (cached && cached.until > now) return cached.page;
  const page = getPage();
  if (!page.enabled) return null;
  cached = { page: renderPage(provider, page, now), until: now + CACHE_MS };
  return cached.page;
}

export function startStatusPage(provider: MetricsProvider): () => void {
  const tick = () => {
    try {
      countMinute(provider);
    } catch (err) {
      console.error('[status] counting failed:', err instanceof Error ? err.message : err);
    }
  };
  // Right after a start, hosts look offline that have not reported yet
  let every: NodeJS.Timeout | undefined;
  const soon = setTimeout(() => {
    tick();
    every = setInterval(tick, MIN);
    every.unref();
  }, 2 * MIN);
  soon.unref();
  return () => {
    clearTimeout(soon);
    clearInterval(every);
  };
}
