import { useRulePreview, problemText } from '@/hooks/useAlerts';
import { useDebounced } from '@/hooks/useDebounced';
import { Skeleton } from '@/components/ui/Status';
import { SEVERITY_META } from '@/lib/constants';
import { formatMoment, formatSpan, listNames } from '@/lib/alerts';
import { cn } from '@/lib/utils';
import type { AlertSeverity, ConditionKind, RuleInput, RulePreview } from '@/types/alerts';

const ROWS = 6;
/** More often than this in a week, people stop reading. */
const NOISY = 20;
const CALMER: Record<ConditionKind, string> = {
  metric: 'Move the limit or make it last longer.',
  absence: 'Make it wait longer.',
  log: 'Ask for more lines or a narrower search.',
  anomaly: 'Make it last longer, or speak up only when it is far off.',
};

export function RulePreviewBox({ draft, severity }: { draft: RuleInput | null; severity: AlertSeverity }) {
  const settled = useDebounced(draft, 400);
  const preview = useRulePreview(settled);
  const waiting = draft !== settled || preview.isFetching;

  return (
    <section aria-label="Preview" className="rounded-lg border border-surface-border bg-surface-input px-3.5 py-3 text-[13px]">
      {!draft ? (
        <p className="text-text-muted">Fill in the blanks to see what this rule would do.</p>
      ) : preview.isError ? (
        <p role="alert" className="text-crit">{problemText(preview.error).replace(/^condition\.\w+: /, '')}</p>
      ) : !preview.data ? (
        <Skeleton className="h-10" />
      ) : (
        <div className={cn('flex flex-col gap-3 transition-opacity', waiting && 'opacity-60')} aria-live="polite">
          <Now now={preview.data.now} />
          <Past past={preview.data.past} severity={severity} now={preview.dataUpdatedAt} calmer={CALMER[draft.condition.kind]} />
        </div>
      )}
    </section>
  );
}

function Now({ now }: { now: RulePreview['now'] }) {
  const firing = now.filter((r) => r.state === 'firing');
  const unknown = now.filter((r) => r.state === 'hold' || r.state === 'gone').length;
  return (
    <p className="text-text-secondary">
      <span className="font-medium text-text-primary">Right now: </span>
      {firing.length > 0
        ? `would alert for ${listNames(firing.map((r) => [r.hostName || 'all hosts together', r.resource].filter(Boolean).join(' / ')))}.`
        : now.length === 0
          ? 'there is nothing to watch yet.'
          : unknown === now.length
            ? 'not enough data to tell yet.'
            : 'quiet.'}
    </p>
  );
}

function Past({ past, severity, now, calmer }: { past: RulePreview['past']; severity: AlertSeverity; now: number; calmer: string }) {
  if (!past) return null;
  const { periods, since } = past;
  const window = now - since > 2 * 86_400_000 ? 'Last 7 days' : 'Last 24 hours';
  const byHost = [...new Set(periods.map((p) => p.host))].map((host) => [host, periods.filter((p) => p.host === host)] as const).sort((a, b) => b[1].length - a[1].length);
  const at = (ts: number) => ((Math.min(now, Math.max(since, ts)) - since) / (now - since)) * 100;

  return (
    <div>
      <p className="text-text-secondary">
        <span className="font-medium text-text-primary">{window}: </span>
        {periods.length === 0 ? 'would not have alerted' : `would have alerted ${periods.length === 1 ? 'once' : `${periods.length} times`}${byHost.length > 1 ? ` on ${byHost.length} hosts` : ` on ${byHost[0][1][0].hostName}`}`}
        {past.complete ? '.' : ' in the part that could be searched in time.'}
        {periods.length > NOISY && <span className="text-warn"> That is a lot. {calmer}</span>}
      </p>
      {periods.length > 0 && (
        <div className="mt-2 flex flex-col gap-1.5">
          {byHost.slice(0, ROWS).map(([host, list]) => (
            <div key={host} className="flex items-center gap-3">
              <span className="w-24 shrink-0 truncate text-xs text-text-muted">{list[0].hostName}</span>
              <div className="relative h-3 min-w-0 flex-1 rounded-sm bg-surface-active">
                {list.map((p) => (
                  <span
                    key={p.from}
                    title={`${formatMoment(p.from, now)}, ${formatSpan(p.to - p.from)}`}
                    className={cn('absolute inset-y-0 rounded-[2px]', SEVERITY_META[severity].dot)}
                    style={{ left: `${at(p.from)}%`, width: `max(3px, ${at(p.to) - at(p.from)}%)` }}
                  />
                ))}
              </div>
            </div>
          ))}
          <div className="flex justify-between pl-27 text-[11px] text-text-muted">
            <span>{formatMoment(since, now)}</span>
            {byHost.length > ROWS && <span>and {byHost.length - ROWS} more hosts</span>}
            <span>now</span>
          </div>
        </div>
      )}
    </div>
  );
}
