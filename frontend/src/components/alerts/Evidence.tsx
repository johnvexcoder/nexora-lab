import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ExplorerChart, type PlottedHost } from '@/components/charts/ExplorerChart';
import { LogHistogram } from '@/components/logs/LogHistogram';
import { TOOLBAR_BUTTON } from '@/components/mission/CustomWindow';
import { Panel } from '@/components/mission/Panel';
import { Skeleton } from '@/components/ui/Status';
import { useLogStats } from '@/hooks/useLogs';
import { useMetricsQuery, useUsual } from '@/hooks/useMetrics';
import { alertLogsLink, canBeUnusual, evidenceMetric, logQueryOf, METRIC_LABEL, metricLink, windowAround } from '@/lib/alerts';
import { alignBand, formatWindow, MAX_PLOTTED } from '@/lib/explorer';
import { useAuthStore } from '@/store/auth';
import type { HistoryMetric } from '@/types';
import type { IncidentAlert, IncidentDetail } from '@/types/alerts';

const TONE = { critical: 'crit', warning: 'warn', info: 'info' } as const;

/** What the alerts were about, drawn: the metric or the log lines, before and after. */
export function Evidence({ incident, now }: { incident: IncidentDetail; now: number }) {
  const metric = evidenceMetric(incident);
  const canReadLogs = useAuthStore((s) => s.has)('logs.view');
  const logAlert = canReadLogs ? incident.alerts.find((a) => a.query) : undefined;
  return (
    <>
      {metric && <MetricEvidence incident={incident} metric={metric} now={now} />}
      {logAlert && <LogEvidence alert={logAlert} now={now} />}
    </>
  );
}

function span(alerts: IncidentAlert[], now: number) {
  const from = Math.min(...alerts.map((a) => a.startedAt));
  const to = alerts.some((a) => a.resolvedAt === null) ? null : Math.max(...alerts.map((a) => a.resolvedAt!));
  return windowAround(from, to, now);
}

function MetricEvidence({ incident, metric, now }: { incident: IncidentDetail; metric: HistoryMetric; now: number }) {
  const alerts = incident.alerts.filter((a) => a.host.id !== null && (metric === 'up' ? a.kind === 'absence' && a.resource === '' : a.metric === metric));
  const window = span(alerts.length > 0 ? alerts : incident.alerts, now);
  const { data, isError } = useMetricsQuery(metric, 'avg', { range: '1h', custom: window }, false);
  const ids = [...new Set(alerts.map((a) => a.host.id!))].slice(0, MAX_PLOTTED);
  const idKey = ids.join('\n');
  const one = idKey && !idKey.includes('\n') ? idKey : null;
  const unusual = alerts.some((a) => a.kind === 'anomaly') && canBeUnusual(metric);
  const usual = useUsual(data, ids, one, unusual && one !== null);
  const limits = new Set(alerts.map((a) => a.limit));
  const limit = limits.size === 1 ? alerts[0]?.limit : null;

  const hosts = useMemo<PlottedHost[]>(
    () =>
      idKey.split('\n').flatMap((id, slot) => {
        const series = data?.series.find((s) => s.hostId === id);
        return series ? [{ hostId: id, name: series.name, slot, values: series.values, previous: null }] : [];
      }),
    [data, idKey],
  );
  // The spans change as time passes, not on every render
  const spanKey = alerts.map((a) => `${a.startedAt}-${a.resolvedAt ?? window.to}`).join(',');
  const shade = useMemo(() => mergeSpans(spanKey.split(',').filter(Boolean).map((s) => s.split('-').map(Number)).map(([from, to]) => ({ from, to }))), [spanKey]);
  const band = useMemo(() => {
    const range = one && data ? alignBand(usual.data, data, one) : null;
    return range && { slot: 0, ...range };
  }, [usual.data, data, one]);

  if (ids.length === 0) return null;
  const label = metric === 'up' ? 'Availability' : METRIC_LABEL[metric];
  return (
    <Panel
      id="evidence-metric"
      title={label}
      meta={<span className="hidden sm:inline">{formatWindow(window.from, window.to)}</span>}
      bodyClassName="px-2 pt-3 pb-2"
      actions={
        <Link to={metricLink(ids, metric, window)} className={TOOLBAR_BUTTON}>
          Open in Metrics
        </Link>
      }
    >
      <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 px-2 pb-1 text-xs text-text-secondary" aria-label="Legend">
        {hosts.map((h) => (
          <li key={h.hostId} className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 rounded-full" style={{ background: `rgb(var(--series-${h.slot + 1}))` }} aria-hidden="true" />
            {h.name}
          </li>
        ))}
        {band && (
          <li className="flex items-center gap-1.5">
            <span className="h-2.5 w-4 rounded-[2px]" style={{ background: 'rgb(var(--series-1) / 0.2)' }} aria-hidden="true" />
            Usual range
          </li>
        )}
        <li className="flex items-center gap-1.5">
          <span className="h-2.5 w-4 rounded-[2px]" style={{ background: `rgb(var(--${TONE[incident.severity]}) / 0.2)` }} aria-hidden="true" />
          While alerting
        </li>
      </ul>
      {isError ? (
        <p className="flex h-[220px] items-center justify-center text-xs text-text-muted">The history of this time is not there any more.</p>
      ) : !data ? (
        <Skeleton className="h-[220px]" />
      ) : (
        <ExplorerChart
          result={data}
          hosts={hosts}
          directLabels={false}
          height={220}
          band={band}
          limit={limit}
          shade={shade}
          shadeTone={TONE[incident.severity]}
          label={`${label} of ${hosts.map((h) => h.name).join(', ')} around this incident, ${formatWindow(window.from, window.to)}.`}
        />
      )}
    </Panel>
  );
}

/** Overlapping spans would draw twice as dark. */
function mergeSpans(spans: Array<{ from: number; to: number }>): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  for (const s of [...spans].sort((a, b) => a.from - b.from)) {
    const last = out.at(-1);
    if (last && s.from <= last.to) last.to = Math.max(last.to, s.to);
    else out.push({ ...s });
  }
  return out;
}

function LogEvidence({ alert, now }: { alert: IncidentAlert; now: number }) {
  const window = windowAround(alert.startedAt, alert.resolvedAt, now);
  const { data, isError } = useLogStats(logQueryOf(alert), { range: '1h', custom: window }, false);
  return (
    <Panel
      id="evidence-logs"
      title="Matching log lines"
      meta={data ? data.total.toLocaleString('en-US') : undefined}
      bodyClassName="px-2 pt-3 pb-2"
      actions={
        <Link to={alertLogsLink(alert, window)} className={TOOLBAR_BUTTON}>
          Open in Logs
        </Link>
      }
    >
      {isError ? (
        <p className="flex h-[120px] items-center justify-center text-xs text-text-muted">These lines could not be counted.</p>
      ) : data ? (
        <LogHistogram stats={data} height={120} label={`${data.total.toLocaleString('en-US')} matching lines, ${formatWindow(window.from, window.to)}`} />
      ) : (
        <Skeleton className="h-[120px]" />
      )}
    </Panel>
  );
}
