import { Link } from 'react-router-dom';
import { MapPin } from 'lucide-react';
import { StatusBar } from '@/components/mission/Meter';
import { useSites } from '@/hooks/useSites';
import { ELSEWHERE } from '@/lib/sites';
import { cn } from '@/lib/utils';
import type { SiteSummary } from '@/types/sites';

/** How each place is doing. Nothing at all while there are no sites. */
export function SiteCards({ selected, linkTo }: { selected?: string; linkTo: (site: string | null) => string }) {
  const { data } = useSites();
  if (!data || data.sites.length === 0) return null;
  const cards = [...data.sites, ...(data.elsewhere.total > 0 ? [{ ...data.elsewhere, id: ELSEWHERE, name: 'Not in a site', note: '' }] : [])];
  return (
    <section aria-label="Sites" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map((s) => (
        <Link
          key={s.id}
          to={linkTo(selected === s.id ? null : s.id)}
          aria-current={selected === s.id ? 'true' : undefined}
          className={cn(
            'card flex min-w-0 items-center gap-3 px-4 py-3 transition-colors hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent',
            selected === s.id && 'border-accent/50 bg-surface-active',
          )}
        >
          <MapPin className={cn('size-4 shrink-0', s.id === ELSEWHERE ? 'text-text-faint' : 'text-accent')} aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-medium text-text-primary" title={s.note || undefined}>{s.name}</div>
            <div className="mt-0.5 truncate text-xs text-text-muted tabular"><State site={s} /></div>
          </div>
          <StatusBar online={s.total - s.offline - s.degraded} degraded={s.degraded} offline={s.offline} className="w-16! shrink-0" />
        </Link>
      ))}
    </section>
  );
}

function State({ site }: { site: SiteSummary }) {
  if (site.total === 0) return 'No hosts yet';
  const incidents = site.alerts > 0 && (
    <span className={site.worst === 'critical' ? 'text-crit' : site.worst === 'warning' ? 'text-warn' : 'text-info'}>
      {site.alerts} incident{site.alerts === 1 ? '' : 's'}
    </span>
  );
  // All of a place at once is rather its power or its line than the machines
  const down = site.offline === site.total ? <span className="text-crit">all offline</span> : site.offline > 0 && <span className="text-crit">{site.offline} offline</span>;
  return (
    <>
      {site.total} host{site.total === 1 ? '' : 's'}
      {down && <> · {down}</>}
      {incidents && <> · {incidents}</>}
      {!down && !incidents && ' · all well'}
    </>
  );
}
