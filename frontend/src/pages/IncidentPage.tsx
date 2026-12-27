import { useState, type FormEvent } from 'react';
import { ArrowLeft, BellOff, Check, Ellipsis, Undo2 } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { ApiError } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { Evidence } from '@/components/alerts/Evidence';
import { Insight } from '@/components/alerts/Insight';
import { MuteDialog } from '@/components/alerts/MuteDialog';
import { FIELD_AREA, Problem, SeverityIcon } from '@/components/alerts/parts';
import { TOOLBAR_BUTTON } from '@/components/mission/CustomWindow';
import { Panel } from '@/components/mission/Panel';
import { Button } from '@/components/ui/Button';
import { ConfirmModal } from '@/components/ui/Modal';
import { EmptyState, ErrorState, ForbiddenState } from '@/components/ui/StateViews';
import { Skeleton } from '@/components/ui/Status';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/primitives';
import { useAlertAction, useAlertRules, useIncident } from '@/hooks/useAlerts';
import { useClock } from '@/hooks/useClock';
import { alertLogsLink, describeEntry, formatAlertValue, formatMoment, formatSpan, metricLink, windowAround } from '@/lib/alerts';
import { SEVERITY_META } from '@/lib/constants';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import type { IncidentAlert, IncidentDetail, TimelineEntry } from '@/types/alerts';

export default function IncidentPage() {
  const id = Number(useParams<{ id: string }>().id);
  const { data, error, isFetching, refetch } = useIncident(id);

  if (error instanceof ApiError && !data) {
    if (error.status === 404) {
      return (
        <EmptyState
          title="This incident is gone"
          copy="Resolved incidents are kept for 90 days."
          icon={<Check className="size-6" aria-hidden="true" />}
          action={
            <Link to="/alerts" className={TOOLBAR_BUTTON}>
              All incidents
            </Link>
          }
        />
      );
    }
    if (error.status === 401 || error.status === 403) return <ForbiddenState title="Alerts need sign-in" copy="Sign in with an account that is allowed to see alerts." />;
  }
  if (error && !data) return <ErrorState title="Unable to load this incident" onRetry={() => void refetch()} retrying={isFetching} />;
  if (!data) {
    return (
      <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-4" aria-busy="true">
        <Skeleton className="h-20" />
        <Skeleton className="h-64" />
      </div>
    );
  }
  return <Incident incident={data} />;
}

function Incident({ incident: i }: { incident: IncidentDetail }) {
  const now = useClock(10_000).getTime();
  // Charts follow the minute, not every tick
  const minute = Math.ceil(now / 60_000) * 60_000;
  const canRespond = useAuthStore((s) => s.has)('alerts.respond');
  const [closing, setClosing] = useState(false);
  const [silencing, setSilencing] = useState(false);
  const rules = useAlertRules(canRespond);
  const act = useAlertAction((what: 'acknowledge' | 'unacknowledge' | 'close') => endpoints.alerts.act(i.id, what));
  const resolved = i.status === 'resolved';

  return (
    <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-4">
      <header className="flex flex-col gap-3">
        <Link to="/alerts" className="inline-flex items-center gap-1.5 self-start rounded-xs text-xs text-text-muted hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
          <ArrowLeft className="size-3.5" aria-hidden="true" />
          Incidents
        </Link>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 items-start gap-3">
            <SeverityIcon severity={i.severity} resolved={resolved} className="mt-1 size-5" />
            <div className="min-w-0">
              <h1 className="text-xl font-semibold tracking-tight text-balance text-text-primary">{i.title}</h1>
              <p className="mt-1 text-sm text-text-muted">{statusLine(i, now)}</p>
            </div>
          </div>
          {canRespond && !resolved && (
            <div className="flex shrink-0 items-center gap-2">
              {i.status === 'open' ? (
                <Button icon={<Check />} disabled={act.isPending} onClick={() => act.mutate('acknowledge')}>
                  Acknowledge
                </Button>
              ) : (
                <Button variant="outline" icon={<Undo2 />} disabled={act.isPending} onClick={() => act.mutate('unacknowledge')}>
                  Take back
                </Button>
              )}
              <Button variant="outline" icon={<BellOff />} disabled={!rules.data} onClick={() => setSilencing(true)}>
                Silence
              </Button>
              <Menu>
                <MenuTrigger asChild>
                  <Button variant="outline" size="icon" aria-label="More actions" icon={<Ellipsis />} />
                </MenuTrigger>
                <MenuContent className="min-w-44">
                  <MenuItem onSelect={() => setClosing(true)}>Close incident</MenuItem>
                </MenuContent>
              </Menu>
            </div>
          )}
        </div>
        <Problem error={act.error} />
      </header>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="flex min-w-0 flex-col gap-4">
          {i.notes.length > 0 && (
            <Panel id="what-to-do" title="What to do">
              {i.notes.map((note) => (
                <p key={note} className="text-[13px] leading-relaxed whitespace-pre-line text-text-secondary not-first:mt-3">
                  {note}
                </p>
              ))}
            </Panel>
          )}
          <Insight incident={i.id} version={`${i.status}:${i.alertCount}`} now={minute} />
          <Evidence incident={i} now={minute} />
          <Panel id="incident-alerts" title="Alerts" meta={resolved ? String(i.alertCount) : `${i.firingCount} of ${i.alertCount} still on`} flush>
            <ul className="divide-y divide-surface-border/70">
              {i.alerts.map((a) => (
                <AlertItem key={a.id} alert={a} now={now} minute={minute} />
              ))}
            </ul>
          </Panel>
        </div>
        <Panel id="incident-timeline" title="Timeline">
          {canRespond && <NoteForm id={i.id} />}
          <ol className="flex flex-col">
            {[...i.timeline].reverse().map((e, n, all) => (
              <Entry key={`${e.ts}-${e.kind}-${n}`} entry={e} now={now} last={n === all.length - 1} />
            ))}
          </ol>
        </Panel>
      </div>

      {silencing && rules.data && (
        <MuteDialog
          start={{ kind: 'silence', name: i.title.slice(0, 120), hosts: i.hosts.map((h) => h.key), rules: [...new Set(i.alerts.map((a) => a.ruleId))].filter((id) => rules.data.rules.some((r) => r.id === id)) }}
          hosts={rules.data.hosts}
          rules={rules.data.rules}
          onClose={() => setSilencing(false)}
        />
      )}
      <ConfirmModal
        open={closing}
        onClose={() => setClosing(false)}
        onConfirm={() => act.mutate('close', { onSettled: () => setClosing(false) })}
        title="Close this incident?"
        description={i.firingCount > 0 ? 'Something is still wrong. It only opens again once the alert has ended and come back. To keep it on the list, acknowledge it instead.' : 'It moves to the resolved ones.'}
        confirmLabel="Close incident"
        tone="warning"
        busy={act.isPending}
      />
    </div>
  );
}

function statusLine(i: IncidentDetail, now: number): string {
  const lasted = formatSpan((i.resolvedAt ?? now) - i.openedAt);
  if (i.status === 'resolved') return `Resolved ${formatMoment(i.resolvedAt!, now)}${i.resolvedBy ? ` by ${i.resolvedBy}` : ''}, after ${lasted}`;
  const since = `${lasted}, since ${formatMoment(i.openedAt, now)}`;
  return i.status === 'acknowledged' ? `Acknowledged by ${i.acknowledgedBy}, open for ${since}` : `Open for ${since}`;
}

const LINK = 'text-xs text-text-secondary underline decoration-text-faint underline-offset-4 hover:text-text-primary focus-visible:rounded-xs focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent';

function AlertItem({ alert: a, now, minute }: { alert: IncidentAlert; now: number; minute: number }) {
  const canReadLogs = useAuthStore((s) => s.has)('logs.view');
  const window = windowAround(a.startedAt, a.resolvedAt, minute);
  const value = formatAlertValue(a);
  const place = [a.host.key === '' ? 'All hosts together' : a.host.name, a.resource].filter(Boolean).join(' / ');
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <SeverityIcon severity={a.severity} resolved={a.resolvedAt !== null} className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-text-primary">
          {a.rule} <span className="font-normal text-text-muted">on</span>{' '}
          {a.host.id ? (
            <Link to={`/servers/${encodeURIComponent(a.host.id)}`} className="decoration-text-faint underline-offset-2 hover:underline">
              {place}
            </Link>
          ) : (
            place
          )}
        </p>
        <p className="mt-0.5 text-xs text-text-muted">
          {a.summary}
          {value && `, ${a.resolvedAt === null ? 'now' : 'last'} ${value}`}
        </p>
        <p className="mt-0.5 text-xs text-text-muted">
          {formatMoment(a.startedAt, now)}
          {a.resolvedAt === null ? `, on for ${formatSpan(now - a.startedAt)}` : ` to ${formatMoment(a.resolvedAt, now)}${a.resolution ? `, ${a.resolution}` : ''}`}
        </p>
        <p className="mt-1.5 flex gap-4 empty:hidden">
          {a.host.id && a.metric && (
            <Link to={metricLink([a.host.id], a.metric, window)} className={LINK}>
              {a.metric === 'cpu' ? 'CPU' : 'Metric'} around then
            </Link>
          )}
          {canReadLogs && (a.host.key !== '' || a.query) && (
            <Link to={alertLogsLink(a, window)} className={LINK}>
              {a.query ? 'Matching logs' : 'Logs around then'}
            </Link>
          )}
        </p>
      </div>
    </li>
  );
}

const LOUD = new Set(['critical', 'warning']);

function Entry({ entry: e, now, last }: { entry: TimelineEntry; now: number; last: boolean }) {
  const { title, detail } = describeEntry(e);
  const dot =
    e.kind === 'opened' || e.kind === 'reopened' || e.kind === 'alert'
      ? 'bg-crit'
      : e.kind === 'resolved' || e.kind === 'closed'
        ? 'bg-success'
        : e.kind === 'event' && LOUD.has(e.severity ?? '')
          ? SEVERITY_META[e.severity as 'critical' | 'warning'].dot
          : e.kind === 'note' || e.kind === 'acknowledged'
            ? 'bg-accent'
            : 'bg-text-faint';
  return (
    <li className="relative flex gap-3 pb-4 last:pb-0">
      {!last && <span className="absolute top-3 bottom-0 left-[3px] w-px bg-surface-border" aria-hidden="true" />}
      <span className={cn('relative mt-1.5 size-[7px] shrink-0 rounded-full', dot)} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] wrap-anywhere text-text-primary">{title}</p>
        {detail && <p className={cn('mt-0.5 text-xs leading-relaxed wrap-anywhere whitespace-pre-line', e.kind === 'note' ? 'text-text-secondary' : 'text-text-muted')}>{detail}</p>}
        <time dateTime={new Date(e.ts).toISOString()} className="text-xs text-text-muted tabular">
          {formatMoment(e.ts, now)}
        </time>
      </div>
    </li>
  );
}

function NoteForm({ id }: { id: number }) {
  const [text, setText] = useState('');
  const add = useAlertAction((note: string) => endpoints.alerts.note(id, note));
  function submit(e: FormEvent) {
    e.preventDefault();
    if (text.trim()) add.mutate(text.trim(), { onSuccess: () => setText('') });
  }
  return (
    <form onSubmit={submit} className="mb-5 flex flex-col gap-2">
      <textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={4_000} rows={2} aria-label="Note" placeholder="What did you find or do?" className={FIELD_AREA} />
      <Button type="submit" variant="outline" size="sm" className="self-end" disabled={add.isPending || text.trim() === ''}>
        Add note
      </Button>
      <Problem error={add.error} />
    </form>
  );
}
