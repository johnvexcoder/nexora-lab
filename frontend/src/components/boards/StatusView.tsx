import type { ReactNode } from 'react';
import { CalendarClock, CircleCheck, CircleHelp, CircleX, Info, TriangleAlert, Wrench, type LucideIcon } from 'lucide-react';
import { useClock } from '@/hooks/useClock';
import { formatUptimePercent } from '@/lib/boards';
import { dayLabel, noticeSpan, NOTICE_LABEL, overall, sortNotices, STATE_TEXT } from '@/lib/statusPage';
import { cn } from '@/lib/utils';
import type { ItemState, NoticeKind, PublicNotice, PublicStatusItem, PublicStatusPage } from '@/types/boards';
import { Markdown } from './Markdown';
import { UptimeBar } from './UptimeBar';

const STATE: Record<ItemState, { icon: LucideIcon; tone: string; banner: string }> = {
  up: { icon: CircleCheck, tone: 'text-success', banner: 'border-success/30 bg-success/8' },
  degraded: { icon: TriangleAlert, tone: 'text-warn', banner: 'border-warn/35 bg-warn/8' },
  down: { icon: CircleX, tone: 'text-crit', banner: 'border-crit/35 bg-crit/8' },
  maintenance: { icon: Wrench, tone: 'text-info', banner: 'border-info/35 bg-info/8' },
  unknown: { icon: CircleHelp, tone: 'text-text-muted', banner: 'border-surface-border bg-surface' },
};
const NOTICE_ICON: Record<NoticeKind, { icon: LucideIcon; tone: string }> = {
  problem: { icon: TriangleAlert, tone: 'text-warn' },
  maintenance: { icon: Wrench, tone: 'text-info' },
  info: { icon: Info, tone: 'text-text-muted' },
};

/** The status page as visitors see it. */
export function StatusView({ page, footer }: { page: PublicStatusPage; footer?: ReactNode }) {
  const now = useClock(30_000).getTime();
  const all = overall(page);
  const Icon = STATE[all.state].icon;
  const notices = sortNotices(page.notices, now);
  return (
    <div className="mx-auto flex w-full max-w-[760px] flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-balance text-text-primary">{page.title}</h1>
        {page.intro && <p className="mt-2 text-sm leading-relaxed whitespace-pre-line text-text-secondary">{page.intro}</p>}
      </header>

      <div role="status" className={cn('flex items-center gap-3 rounded-card border px-4 py-3.5', STATE[all.state].banner)}>
        <Icon className={cn('size-6 shrink-0', STATE[all.state].tone)} aria-hidden="true" />
        <p className="text-base font-medium text-text-primary">{all.text}</p>
        <time dateTime={new Date(page.updatedAt).toISOString()} className="ml-auto shrink-0 text-xs text-text-muted tabular">
          {new Date(page.updatedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
        </time>
      </div>

      {notices.now.length > 0 && <Notices title="Right now" list={notices.now} />}
      {notices.coming.length > 0 && <Notices title="Planned" list={notices.coming} />}

      {page.groups.map((g, i) => (
        <section key={i} aria-labelledby={g.name ? `group-${i}` : undefined}>
          {g.name && <h2 id={`group-${i}`} className="mb-2 text-sm font-semibold text-text-primary">{g.name}</h2>}
          <ul className="card divide-y divide-surface-border/70">
            {g.items.map((item, n) => <Item key={n} item={item} days={page.days} />)}
          </ul>
        </section>
      ))}
      {page.groups.length > 0 && (
        <p className="-mt-3 flex justify-between text-xs text-text-muted">
          <span>{page.days.length} days ago</span>
          <span>Today</span>
        </p>
      )}

      {notices.over.length > 0 && <Notices title="Over" list={notices.over} quiet />}
      {footer}
    </div>
  );
}

function Item({ item, days }: { item: PublicStatusItem; days: string[] }) {
  const { icon: Icon, tone } = STATE[item.state];
  return (
    <li className="px-4 py-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium text-text-primary">{item.name}</h3>
          {item.description && <p className="text-xs text-text-muted">{item.description}</p>}
        </div>
        <p className="flex shrink-0 items-center gap-1.5 text-xs text-text-secondary">
          <Icon className={cn('size-4', tone)} aria-hidden="true" />
          {STATE_TEXT[item.state]}
        </p>
      </div>
      {item.uptime !== null && (
        <div className="mt-2 flex items-center gap-3">
          <UptimeBar
            className="h-6 min-w-0 flex-1"
            label={`Working ${formatUptimePercent(item.uptime)} of the last ${days.length} days`}
            cells={item.days.map((value, i) => ({ value, label: dayLabel(days[i]) }))}
          />
          <span className="w-14 shrink-0 text-right text-xs text-text-secondary tabular">{formatUptimePercent(item.uptime)}</span>
        </div>
      )}
    </li>
  );
}

function Notices({ title, list, quiet }: { title: string; list: PublicNotice[]; quiet?: boolean }) {
  return (
    <section aria-label={title}>
      <h2 className="mb-2 text-sm font-semibold text-text-primary">{title}</h2>
      <ul className={cn('flex flex-col', quiet ? 'card divide-y divide-surface-border/70' : 'gap-3')}>
        {list.map((n, i) => {
          const { icon: Icon, tone } = NOTICE_ICON[n.kind];
          return (
            <li key={i} className={cn('px-4 py-3', !quiet && 'card')}>
              <div className="flex items-start gap-3">
                <Icon className={cn('mt-0.5 size-4 shrink-0', quiet ? 'text-text-muted' : tone)} aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <h3 className="text-sm font-medium text-text-primary">{n.title}</h3>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-text-muted">
                    <CalendarClock className="size-3.5" aria-hidden="true" />
                    {NOTICE_LABEL[n.kind]}, {noticeSpan(n)}
                  </p>
                  {n.items.length > 0 && <p className="mt-0.5 text-xs text-text-muted">About {n.items.join(', ')}</p>}
                  {n.text && <Markdown text={n.text} className="mt-2" />}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
