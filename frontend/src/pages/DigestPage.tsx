import type { ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ApiError } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { Problem, SeverityIcon } from '@/components/alerts/parts';
import { Markdown } from '@/components/boards/Markdown';
import { PageHeader, Panel } from '@/components/mission/Panel';
import { Button } from '@/components/ui/Button';
import { EmptyState, ErrorState } from '@/components/ui/StateViews';
import { Skeleton } from '@/components/ui/Status';
import { useClock } from '@/hooks/useClock';
import { formatMoment, formatSpan, incidentPath } from '@/lib/alerts';
import { dayInWords } from '@/lib/copilot';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import type { Digest } from '@/types/ai';

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What one day was like. Without a day: the latest. */
export default function DigestPage() {
  const { day } = useParams<{ day: string }>();
  const navigate = useNavigate();
  const client = useQueryClient();
  const canMake = useAuthStore((s) => s.has)('ai.use');
  const days = useQuery({ queryKey: ['digests'], queryFn: endpoints.ai.digests });
  const shown = day ?? days.data?.days[0];
  const { data, error, isFetching, refetch } = useQuery({ queryKey: ['digests', shown], queryFn: () => endpoints.ai.digest(shown!).then((r) => r.digest), enabled: shown !== undefined, retry: false });
  const make = useMutation({
    mutationFn: () => endpoints.ai.makeDigest(),
    onSuccess: ({ digest }) => {
      client.setQueryData(['digests', digest.day], digest);
      void client.invalidateQueries({ queryKey: ['digests'], exact: true });
      navigate(`/digest/${digest.day}`);
    },
  });

  const all = days.data?.days ?? [];
  const at = shown ? all.indexOf(shown) : -1;
  // Newest first
  const [newer, older] = [at > 0 ? all[at - 1] : undefined, at >= 0 ? all[at + 1] : undefined];
  const makeButton = canMake && (
    <Button variant="outline" icon={<RefreshCw className={cn(make.isPending && 'motion-safe:animate-spin')} />} disabled={make.isPending} onClick={() => make.mutate()}>
      {make.isPending ? 'Putting it together…' : 'Make one now'}
    </Button>
  );

  return (
    <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-4">
      <PageHeader
        title="Daily digest"
        actions={
          <>
            {makeButton}
            <DayLink day={older} label="The day before" icon={<ChevronLeft className="size-4" />} />
            <DayLink day={newer} label="The day after" icon={<ChevronRight className="size-4" />} />
          </>
        }
      >
        {shown ? dayInWords(shown) : 'What the last 24 hours were like'}
      </PageHeader>
      <Problem error={make.error} />
      {days.data && all.length === 0 && !data ? (
        <EmptyState
          title="No digest yet"
          copy={days.data.enabled ? `The first one comes at ${String(days.data.hour).padStart(2, '0')}:00.` : 'Switch it on under Settings, Copilot, and Nexora writes one every day.'}
          action={canMake && <Button onClick={() => make.mutate()} disabled={make.isPending}>{make.isPending ? 'Putting it together…' : 'Make one now'}</Button>}
        />
      ) : error instanceof ApiError && error.status === 404 ? (
        <EmptyState title="There is no digest of that day" copy="Digests are kept for 180 days." />
      ) : (error || days.isError) && !data ? (
        <ErrorState title="Unable to load the digest" onRetry={() => void (days.isError ? days.refetch() : refetch())} retrying={isFetching} />
      ) : data ? (
        <Content digest={data} />
      ) : (
        <Skeleton className="h-96" />
      )}
    </div>
  );
}

function DayLink({ day, label, icon }: { day?: string; label: string; icon: ReactNode }) {
  const look = 'flex size-8 items-center justify-center rounded-lg border border-surface-border text-text-muted';
  return day ? (
    <Link to={`/digest/${day}`} aria-label={label} title={label} className={cn(look, 'hover:bg-surface-hover hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent')}>
      {icon}
    </Link>
  ) : (
    <span aria-hidden="true" className={cn(look, 'opacity-40')}>
      {icon}
    </span>
  );
}

const ROW = 'flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-4 py-2.5';
const HOST = 'font-medium text-text-primary decoration-text-faint underline-offset-2 hover:underline focus-visible:rounded-xs focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent';

function Content({ digest: d }: { digest: Digest }) {
  const now = useClock(60_000).getTime();
  const open = d.incidents.filter((i) => i.resolvedAt === null).length;
  const facts = [
    { label: 'Hosts online', value: `${d.hosts.online} of ${d.hosts.total}`, sub: d.hosts.offline.length > 0 ? `offline: ${d.hosts.offline.slice(0, 3).join(', ')}${d.hosts.offline.length > 3 ? ` and ${d.hosts.offline.length - 3} more` : ''}` : 'all there', bad: d.hosts.offline.length > 0 },
    { label: 'Incidents', value: String(d.incidents.length), sub: d.incidents.length === 0 ? 'a quiet day' : open > 0 ? `${open} still open` : 'all over', bad: open > 0 },
    { label: 'Changes', value: String(d.changes.length), sub: d.changes.length === 0 ? 'nothing was changed' : 'actions, runs and restarts' },
    { label: 'Pending updates', value: String(d.updates.pending), sub: d.updates.security > 0 ? `${d.updates.security} for security` : d.updates.pending > 0 ? `on ${count(d.updates.hosts.length, 'host')}` : 'everything is up to date', bad: d.updates.security > 0 },
  ];
  return (
    <>
      {d.intro && (
        <Panel title="In short" meta={`written by ${d.intro.model}`}>
          <Markdown text={d.intro.text} showLinks />
        </Panel>
      )}
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {facts.map((f) => (
          <div key={f.label} className="card p-4">
            <dt className="text-xs text-text-muted">{f.label}</dt>
            <dd className="mt-1 text-xl font-semibold tracking-tight text-text-primary tabular">{f.value}</dd>
            <dd className={cn('mt-0.5 text-xs', f.bad ? 'text-warn' : 'text-text-muted')}>{f.sub}</dd>
          </div>
        ))}
      </dl>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        {d.incidents.length > 0 && (
          <Panel title="Incidents" flush>
            <ul className="divide-y divide-surface-border/70">
              {d.incidents.map((i) => (
                <li key={i.id} className="flex items-start gap-3 px-4 py-2.5">
                  <SeverityIcon severity={i.severity} resolved={i.resolvedAt !== null} className="mt-0.5" />
                  <div className="min-w-0">
                    <Link to={incidentPath(i.id)} className={cn(HOST, 'text-[13px] wrap-anywhere')}>
                      {i.title}
                    </Link>
                    <p className="text-xs text-text-muted">
                      {formatMoment(i.openedAt, now)}
                      {i.resolvedAt === null ? ', open when this was written' : `, over after ${formatSpan(i.resolvedAt - i.openedAt)}`}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
        )}
        {d.changes.length > 0 && (
          <Panel title="What was changed" flush>
            <ol className="divide-y divide-surface-border/70">
              {[...d.changes].reverse().map((c, n) => (
                <li key={n} className="flex gap-3 px-4 py-2 text-[13px] text-text-secondary">
                  <time dateTime={new Date(c.ts).toISOString()} className="shrink-0 text-xs leading-5 text-text-muted tabular">
                    {formatMoment(c.ts, d.to)}
                  </time>
                  <span className="min-w-0 wrap-anywhere">{c.text}</span>
                </li>
              ))}
            </ol>
          </Panel>
        )}
        {d.downtime.length > 0 && (
          <Panel title="Not there all the time" flush>
            <ul className="divide-y divide-surface-border/70 text-[13px]">
              {d.downtime.map((h) => (
                <li key={h.id} className={ROW}>
                  <Link to={`/servers/${encodeURIComponent(h.id)}`} className={HOST}>
                    {h.name}
                  </Link>
                  <span className="text-xs text-text-muted tabular">
                    away for {formatSpan(h.minutes * 60_000)}, there {h.percent}% of the time
                  </span>
                </li>
              ))}
            </ul>
          </Panel>
        )}
        {d.storage.length > 0 && (
          <Panel title="Storage to watch" flush>
            <ul className="divide-y divide-surface-border/70 text-[13px]">
              {d.storage.map((s) => (
                <li key={s.id} className={ROW}>
                  <Link to={`/servers/${encodeURIComponent(s.id)}`} className={HOST}>
                    {s.name}
                  </Link>
                  <span className={cn('text-xs tabular', s.percent >= 90 || (s.fullInDays !== null && s.fullInDays <= 14) ? 'text-warn' : 'text-text-muted')}>
                    {s.percent}% full{s.fullInDays !== null && `, no room left in about ${count(s.fullInDays, 'day')} at this rate`}
                  </span>
                </li>
              ))}
            </ul>
          </Panel>
        )}
        {(d.updates.pending > 0 || d.updates.restart.length > 0) && (
          <Panel title="Updates" footer={<Link to="/updates" className="hover:text-text-primary hover:underline">Go to Updates</Link>}>
            <div className="flex flex-col gap-1.5 text-[13px] leading-relaxed text-text-secondary">
              {d.updates.pending > 0 && (
                <p>
                  {count(d.updates.pending, 'update')} on {d.updates.hosts.join(', ')}.
                </p>
              )}
              {d.updates.restart.length > 0 && <p>Waiting for a restart: {d.updates.restart.join(', ')}.</p>}
            </div>
          </Panel>
        )}
      </div>
    </>
  );
}
