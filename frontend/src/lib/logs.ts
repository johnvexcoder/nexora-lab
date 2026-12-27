import { fieldFilter } from '@/lib/logQuery';
import type { LogLevel, LogLine, LogSourceState } from '@/types';

export const LOG_LEVELS: LogLevel[] = ['critical', 'error', 'warning', 'info', 'debug'];

export const LEVEL_META: Record<LogLevel, { label: string; short: string; text: string; bar: string }> = {
  critical: { label: 'Critical', short: 'CRIT', text: 'text-crit font-semibold', bar: 'bg-crit' },
  error: { label: 'Error', short: 'ERR', text: 'text-crit', bar: 'bg-crit' },
  warning: { label: 'Warning', short: 'WARN', text: 'text-warn', bar: 'bg-warn' },
  info: { label: 'Info', short: 'INFO', text: 'text-text-muted', bar: 'bg-surface-border' },
  debug: { label: 'Debug', short: 'DBG', text: 'text-text-muted', bar: 'bg-transparent' },
};

const TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const DAY = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short' });
const FULL = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short' });

/** "14:03:22.481", with the day in front when the list spans several. */
export function formatLogTime(ts: number, withDay = false): string {
  const time = `${TIME.format(ts)}.${String(ts % 1000).padStart(3, '0')}`;
  return withDay ? `${DAY.format(ts)} ${time}` : time;
}

export function formatLogDate(ts: number): string {
  return FULL.format(ts);
}

/** "12.4k": counts that fit a facet row. */
export function formatCount(n: number): string {
  if (n < 10_000) return n.toLocaleString('en-US');
  if (n < 1_000_000) return `${(n / 1_000).toFixed(n < 100_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

/** Name of what wrote a line: its unit or container. */
export function sourceName(line: Pick<LogLine, 'unit' | 'container' | 'source'>): string {
  return line.container || line.unit || line.source;
}

export function logsPath(query: string, window: { range?: string; from?: number; to?: number } = {}): string {
  const params = new URLSearchParams();
  if (query) params.set('q', query);
  if (window.from !== undefined && window.to !== undefined) {
    params.set('from', String(window.from));
    params.set('to', String(window.to));
  } else if (window.range) {
    params.set('range', window.range);
  }
  const text = params.toString();
  return `/logs${text ? `?${text}` : ''}`;
}

export function containerLogsPath(hostname: string, container: string): string {
  return logsPath(`${fieldFilter('host', hostname)} ${fieldFilter('container', container)}`);
}

/** The metrics explorer, a quarter of an hour either side of a moment. */
export function metricsAt(hostId: string, ts: number): string {
  // Encoded twice: the explorer reads a list of encoded ids from one parameter
  const params = new URLSearchParams({ metric: 'cpu', hosts: encodeURIComponent(hostId), from: String(ts - 15 * 60_000), to: String(ts + 15 * 60_000) });
  return `/explore?${params}`;
}

/** JSON lines are easier to read spread out. Returns null for anything else. */
export function prettyJson(message: string): string | null {
  const text = message.trim();
  if (!text.startsWith('{') && !text.startsWith('[')) return null;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null ? JSON.stringify(value, null, 2) : null;
  } catch {
    return null;
  }
}

/** Newest first, each line once. */
export function mergeLines(...lists: LogLine[][]): LogLine[] {
  const byId = new Map<number, LogLine>();
  for (const list of lists) for (const line of list) byId.set(line.id, line);
  return [...byId.values()].sort((a, b) => b.id - a.id);
}

const SOURCE_LABEL: Record<string, string> = { journal: 'System journal', containers: 'Containers' };

/** What an agent's word about a log source means, and what to do about it. */
export function describeSource(source: string, state: LogSourceState): { label: string; ok: boolean; text: string } {
  const label = SOURCE_LABEL[source] ?? source;
  switch (state) {
    case 'ok':
      return { label, ok: true, text: 'Sending' };
    case 'off':
      return { label, ok: true, text: 'Turned off on the host' };
    case 'denied':
      return {
        label,
        ok: false,
        text: source === 'journal' ? 'The agent may not read the journal. Run its installer again with --logs.' : 'The agent may not use the container socket. Run its installer again with --docker.',
      };
    case 'unavailable':
      return { label, ok: true, text: source === 'journal' ? 'No systemd journal on this host' : 'No container engine found' };
    default:
      return { label, ok: false, text: 'Reading failed. The agent keeps trying; its own log says why.' };
  }
}
