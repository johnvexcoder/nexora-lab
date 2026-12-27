import type { ItemState, NoticeKind, PlaceHost, PublicNotice, PublicStatusPage, StatusItem, StatusNotice, StatusPageInput } from '@/types/boards';

export const STATE_TEXT: Record<ItemState, string> = { up: 'Working', degraded: 'Not working well', down: 'Down', maintenance: 'Maintenance', unknown: 'Not known' };
export const NOTICE_LABEL: Record<NoticeKind, string> = { problem: 'Problem', maintenance: 'Maintenance', info: 'News' };
export const KIND_LABEL: Record<StatusItem['kind'], string> = { host: 'Host', container: 'Container', stack: 'Compose project' };

/** How things are altogether, in one sentence. */
export function overall(page: Pick<PublicStatusPage, 'groups'>): { state: ItemState; text: string } {
  const states = page.groups.flatMap((g) => g.items.map((i) => i.state));
  const count = (s: ItemState) => states.filter((x) => x === s).length;
  const down = count('down');
  if (down > 0) return { state: 'down', text: down === states.length ? 'Everything is down' : down === 1 ? 'One service is down' : `${down} services are down` };
  if (count('degraded') > 0) return { state: 'degraded', text: count('degraded') === 1 ? 'One service is not working well' : 'Some services are not working well' };
  if (count('maintenance') > 0) return { state: 'maintenance', text: 'Maintenance is under way' };
  if (count('up') === 0) return { state: 'unknown', text: states.length === 0 ? 'Nothing is watched yet' : 'Not known right now' };
  return { state: 'up', text: 'Everything is working' };
}

type Timed = Pick<StatusNotice, 'startsAt' | 'endsAt'>;
export type NoticeTime = 'now' | 'coming' | 'over';
export const noticeTime = (n: Timed, now: number): NoticeTime => (n.startsAt > now ? 'coming' : n.endsAt !== null && n.endsAt <= now ? 'over' : 'now');

/** What is on now first, what comes next in its order, and what is over, newest first. */
export function sortNotices<T extends Timed>(notices: T[], now: number): Record<NoticeTime, T[]> {
  const sorted: Record<NoticeTime, T[]> = { now: [], coming: [], over: [] };
  for (const n of notices) sorted[noticeTime(n, now)].push(n);
  sorted.now.sort((a, b) => b.startsAt - a.startsAt);
  sorted.coming.sort((a, b) => a.startsAt - b.startsAt);
  sorted.over.sort((a, b) => b.startsAt - a.startsAt);
  return sorted;
}

const DAY: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' };
/** `2026-12-27` as people say it. It is a date already, so no time zone moves it. */
export const dayLabel = (day: string): string => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { ...DAY, timeZone: 'UTC' });

/** In the time of whoever reads it. */
export function noticeSpan(n: Pick<PublicNotice, 'startsAt' | 'endsAt'>): string {
  const day = (ts: number) => new Date(ts).toLocaleDateString('en-GB', DAY);
  const time = (ts: number) => new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const from = `${day(n.startsAt)}, ${time(n.startsAt)}`;
  if (n.endsAt === null) return `since ${from}`;
  return `${from} to ${day(n.endsAt) === day(n.startsAt) ? '' : `${day(n.endsAt)}, `}${time(n.endsAt)}`;
}

/** `crypto.randomUUID` is not there without HTTPS. */
export const newId = (): string => Math.random().toString(36).slice(2, 10).padEnd(8, '0');

/** What an item stands for, in words. */
export function describeTarget(item: Pick<StatusItem, 'kind' | 'target'>, places: PlaceHost[]): { text: string; gone: boolean } {
  const slash = item.kind === 'host' ? item.target.length : item.target.lastIndexOf('/');
  const host = places.find((p) => p.key === item.target.slice(0, slash));
  if (!item.target) return { text: 'Nothing picked', gone: true };
  if (!host) return { text: 'Its host is gone', gone: true };
  if (item.kind === 'host') return { text: host.name, gone: false };
  const name = item.target.slice(slash + 1);
  const there = host.containers.some((c) => (item.kind === 'container' ? c.name : c.project) === name);
  return { text: `${name} on ${host.name}`, gone: !there };
}

export interface TargetGroup {
  name: string;
  options: Array<{ value: string; name: string }>;
}

/** Everything of a kind that can be on the page. */
export function targetsOf(kind: StatusItem['kind'], places: PlaceHost[]): TargetGroup[] {
  const hosts = [...places].sort((a, b) => a.name.localeCompare(b.name));
  if (kind === 'host') return [{ name: 'Hosts', options: hosts.map((h) => ({ value: h.key, name: h.name })) }];
  return hosts.flatMap((h) => {
    const names = [...new Set(h.containers.map((c) => (kind === 'container' ? c.name : c.project)).filter(Boolean))].sort();
    return names.length > 0 ? [{ name: h.name, options: names.map((n) => ({ value: `${h.key}/${n}`, name: n })) }] : [];
  });
}

/** Move one entry of a list up or down. */
export function shift<T>(list: T[], from: number, by: -1 | 1): T[] {
  const to = from + by;
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/** Take something off the page, and out of the notices about it. */
export function withoutItem(page: StatusPageInput, id: string): StatusPageInput {
  return {
    ...page,
    groups: page.groups.map((g) => ({ ...g, items: g.items.filter((i) => i.id !== id) })),
    notices: page.notices.map((n) => (n.items.includes(id) ? { ...n, items: n.items.filter((i) => i !== id) } : n)),
  };
}
