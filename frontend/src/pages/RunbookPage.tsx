import { useState, type ReactNode } from 'react';
import { ArrowLeft, FlaskConical, Pencil, Play, SearchX } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { endpoints } from '@/api/endpoints';
import { Problem, QuietNote, Switch, useHostNames } from '@/components/alerts/parts';
import { TOOLBAR_BUTTON } from '@/components/mission/CustomWindow';
import { Panel } from '@/components/mission/Panel';
import { MoreButton } from '@/components/operate/parts';
import { RunDialog } from '@/components/operate/RunDialog';
import { RunList } from '@/components/operate/RunList';
import { StepList } from '@/components/operate/steps';
import { Button } from '@/components/ui/Button';
import { EmptyState, ErrorState } from '@/components/ui/StateViews';
import { Skeleton } from '@/components/ui/Status';
import { useAlertRules } from '@/hooks/useAlerts';
import { useClock } from '@/hooks/useClock';
import { useOperateAction, useOperateHosts, useRunbooks, useRuns } from '@/hooks/useOperate';
import { formatMinutes, formatMoment, listNames } from '@/lib/alerts';
import { describeSchedule, hereZone } from '@/lib/operate';
import { useAuthStore } from '@/store/auth';
import type { Runbook } from '@/types/operate';

export default function RunbookPage() {
  const { id = '' } = useParams<{ id: string }>();
  const { data, isError, isFetching, refetch } = useRunbooks();
  const book = data?.runbooks.find((b) => b.id === id);
  if (isError && !data) return <ErrorState title="Unable to load this runbook" onRetry={() => void refetch()} retrying={isFetching} />;
  if (!data) return <Skeleton className="mx-auto h-64 w-full max-w-[1100px]" />;
  if (!book) {
    return (
      <EmptyState
        title="This runbook is gone"
        copy="Somebody has deleted it. What it did is still among the runs."
        icon={<SearchX className="size-6" aria-hidden="true" />}
        action={
          <Link to="/runbooks" className={TOOLBAR_BUTTON}>
            All runbooks
          </Link>
        }
      />
    );
  }
  return <Detail book={book} />;
}

function Detail({ book: b }: { book: Runbook }) {
  const now = useClock(30_000).getTime();
  const has = useAuthStore((s) => s.has);
  const [starting, setStarting] = useState(false);
  const { hosts } = useOperateHosts();
  const alertNames = useHostNames();
  const rules = useAlertRules(b.alert !== null);
  const runs = useRuns({ runbook: b.id }, 10);
  const enable = useOperateAction((enabled: boolean) => endpoints.operate.enableRunbook(b.id, enabled));
  const names = b.hosts.map((k) => hosts.find((h) => h.key === k)?.name ?? alertNames.get(k) ?? 'a host that is gone');
  const history = runs.data?.pages.flatMap((p) => p.rows) ?? [];

  return (
    <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-4">
      <header className="flex flex-col gap-3">
        <Link to="/runbooks" className="inline-flex items-center gap-1.5 self-start rounded-xs text-xs text-text-muted hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent">
          <ArrowLeft className="size-3.5" aria-hidden="true" />
          Runbooks
        </Link>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight text-balance text-text-primary">{b.name}</h1>
            {b.description && <p className="mt-1 max-w-[70ch] text-sm text-text-muted">{b.description}</p>}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {has('runbooks.manage') && (
              <Link to={`/runbooks/${encodeURIComponent(b.id)}/edit`} className={TOOLBAR_BUTTON}>
                <Pencil className="size-3.5" aria-hidden="true" />
                Edit
              </Link>
            )}
            {has('runbooks.run') && (
              <Button icon={<Play />} onClick={() => setStarting(true)}>
                Run
              </Button>
            )}
          </div>
        </div>
      </header>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <Panel id="steps" title="Steps" meta={has('runbooks.run') ? undefined : String(b.steps.length)} actions={has('runbooks.run') && <Button variant="ghost" size="sm" icon={<FlaskConical />} onClick={() => setStarting(true)}>Dry run</Button>}>
          <StepList steps={b.steps} inputs={b.inputs} />
        </Panel>
        <Panel id="when" title="When and where">
          <dl className="flex flex-col gap-4">
            <Fact label="Hosts">
              {names.length === 0 ? (b.alert ? 'The host of the alert, or those picked when it is started' : 'Picked when it is started') : listNames(names, 6)}
              {names.length > 1 && <span className="block text-xs text-text-muted">{b.order === 'together' ? 'All at the same time' : 'One after the other, until one fails'}</span>}
            </Fact>
            {b.schedule && (
              <Fact label="Schedule">
                {describeSchedule(b.schedule, hereZone())}
                {b.nextRunAt !== null && <span className="block text-xs text-text-muted">Next {formatMoment(b.nextRunAt, now)}</span>}
              </Fact>
            )}
            {b.alert && (
              <Fact label="Alerts">
                {listNames(b.alert.rules.map((r) => rules.data?.rules.find((x) => x.id === r)?.name ?? (rules.data ? 'a deleted rule' : '…')), 6)}
                <span className="block text-xs text-text-muted">Not again within {formatMinutes(b.alert.cooldown)} for the same thing</span>
              </Fact>
            )}
            <Fact label="Approval">{b.approval === 'required' ? 'An administrator has to approve it' : 'Not needed'}</Fact>
            {(b.schedule || b.alert) && (
              <div className="flex items-start gap-3 border-t border-surface-border/70 pt-4">
                <Switch checked={b.enabled} disabled={!has('runbooks.manage') || enable.isPending || (!b.enabled && b.cannotEnable !== null)} label="Starts by itself" onChange={(on) => enable.mutate(on)} />
                <div className="text-[13px] text-text-secondary">
                  {b.enabled ? 'Starts by itself' : 'Only starts by hand'}
                  {!b.enabled && b.cannotEnable && <span className="block text-xs leading-relaxed text-text-muted">{b.cannotEnable}</span>}
                </div>
              </div>
            )}
            <Problem error={enable.error} />
          </dl>
        </Panel>
      </div>

      <Panel id="history" title="Runs" flush>
        {!runs.data ? (
          <div className="p-4">
            <Skeleton className="h-24" />
          </div>
        ) : history.length === 0 ? (
          <QuietNote>It has not run yet.</QuietNote>
        ) : (
          <RunList runs={history} now={now} named={false} />
        )}
        <MoreButton query={runs} />
      </Panel>
      <p className="text-xs text-text-muted">
        Last changed {formatMoment(b.updatedAt, now)} by {b.updatedBy}
      </p>
      {starting && <RunDialog book={b} id={b.id} onClose={() => setStarting(false)} />}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-text-muted">{label}</dt>
      <dd className="mt-0.5 text-[13px] leading-relaxed text-text-primary">{children}</dd>
    </div>
  );
}
