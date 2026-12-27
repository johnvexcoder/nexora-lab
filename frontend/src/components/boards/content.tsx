import { useMemo } from 'react';
import { usePlaces } from '@/hooks/useBoards';
import { useClock } from '@/hooks/useClock';
import { QUICK_ACTION_ICONS } from '@/lib/quickActionIcons';
import { cn } from '@/lib/utils';
import { titleOf } from '@/lib/boards';
import type { BoardLink, PlaceHost, WidgetOf } from '@/types/boards';
import { Frame, Hint } from './Frame';
import { Markdown } from './Markdown';

/* ── Links ──────────────────────────────────────────────────────────── */

type Health = 'up' | 'warn' | 'down' | 'unknown';
const HEALTH: Record<Health, { dot: string; text: string }> = {
  up: { dot: 'bg-success', text: 'Running' },
  warn: { dot: 'bg-warn', text: 'Unhealthy' },
  down: { dot: 'bg-crit', text: 'Not running' },
  unknown: { dot: 'bg-text-faint', text: 'Not known' },
};

function healthOf(watch: string, places: PlaceHost[] | undefined): Health | null {
  if (!watch) return null;
  const at = watch.indexOf(':');
  const [kind, target] = [watch.slice(0, at), watch.slice(at + 1)];
  const slash = kind === 'host' ? target.length : target.lastIndexOf('/');
  const host = places?.find((h) => h.key === target.slice(0, slash));
  if (!host) return 'unknown';
  if (!host.online) return 'down';
  if (kind === 'host') return 'up';
  const c = host.containers.find((x) => x.name === target.slice(slash + 1));
  return !c || !c.running ? 'down' : c.health === 'unhealthy' ? 'warn' : 'up';
}

export function LinksWidget({ widget }: { widget: WidgetOf<'links'> }) {
  const { links } = widget.options;
  const { hosts } = usePlaces(links.some((l) => l.watch));
  return (
    <Frame title={titleOf(widget)} flush>
      {links.length === 0 ? (
        <Hint>No links yet.</Hint>
      ) : (
        <ul className="grid h-full auto-rows-min grid-cols-[repeat(auto-fill,minmax(13.5rem,1fr))] gap-2 overflow-y-auto px-3.5 pt-0.5 pb-3.5">
          {links.map((l, i) => <Tile key={i} link={l} health={healthOf(l.watch, hosts)} />)}
        </ul>
      )}
    </Frame>
  );
}

function Tile({ link, health }: { link: BoardLink; health: Health | null }) {
  const Icon = QUICK_ACTION_ICONS[link.icon] ?? QUICK_ACTION_ICONS.globe;
  return (
    <li className="min-w-0">
      <a
        href={link.url}
        target="_blank"
        rel="noreferrer"
        className="flex h-full min-w-0 items-center gap-3 rounded-xl border border-surface-border bg-surface-input/60 p-2.5 transition-colors hover:border-text-faint/60 hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
      >
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface-active text-text-secondary">
          <Icon className="size-4.5" aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium text-text-primary">{link.name}</span>
          <span className="block truncate text-xs text-text-muted">{link.description || link.url.replace(/^https?:\/\//, '').replace(/\/$/, '')}</span>
        </span>
        {health && <span role="img" aria-label={HEALTH[health].text} title={HEALTH[health].text} className={cn('size-2 shrink-0 rounded-full', HEALTH[health].dot, health === 'down' && 'ring-3 ring-crit/20')} />}
      </a>
    </li>
  );
}

/* ── Note ───────────────────────────────────────────────────────────── */

export function TextWidget({ widget }: { widget: WidgetOf<'text'> }) {
  const { text } = widget.options;
  return (
    <Frame title={widget.title || undefined} flush>
      {text.trim() ? <Markdown text={text} className={cn('h-full overflow-y-auto px-3.5 pb-3.5', !widget.title && 'pt-3.5')} /> : <Hint>Nothing is written here yet.</Hint>}
    </Frame>
  );
}

/* ── Clock ──────────────────────────────────────────────────────────── */

export function ClockWidget({ widget }: { widget: WidgetOf<'clock'> }) {
  const { timeZone, seconds } = widget.options;
  const now = useClock(1_000);
  const formats = useMemo(() => {
    const zone = timeZone || undefined;
    return {
      time: new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: seconds ? '2-digit' : undefined, timeZone: zone }),
      date: new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: zone }),
    };
  }, [timeZone, seconds]);
  const place = widget.title || (timeZone ? timeZone.split('/').at(-1)!.replaceAll('_', ' ') : '');
  return (
    <Frame>
      <div className="flex h-full min-w-0 flex-col justify-center" style={{ containerType: 'size' }}>
        {place && <p className="truncate text-xs font-medium text-text-secondary">{place}</p>}
        <time dateTime={now.toISOString()} className="leading-none font-semibold tracking-tight text-text-primary tabular" style={{ fontSize: `clamp(1.5rem, min(${seconds ? 17 : 24}cqw, 48cqh), 9rem)` }}>
          {formats.time.format(now)}
        </time>
        <p className="mt-1.5 truncate text-text-muted" style={{ fontSize: 'clamp(0.75rem, min(6.5cqw, 15cqh), 2rem)' }}>{formats.date.format(now)}</p>
      </div>
    </Frame>
  );
}
