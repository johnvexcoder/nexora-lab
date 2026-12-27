import { useState } from 'react';
import { BellOff, CalendarClock, Plus, X } from 'lucide-react';
import { endpoints } from '@/api/endpoints';
import { Panel } from '@/components/mission/Panel';
import { Button } from '@/components/ui/Button';
import { ErrorState } from '@/components/ui/StateViews';
import { Skeleton } from '@/components/ui/Status';
import { Tooltip } from '@/components/ui/primitives';
import { useAlertAction, useAlertRules, useMutes } from '@/hooks/useAlerts';
import { useClock } from '@/hooks/useClock';
import { describeHosts, describeMuteTime, describeRepeat, listNames } from '@/lib/alerts';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import type { Mute } from '@/types/alerts';
import { MuteDialog, type MuteStart } from './MuteDialog';
import { Problem, QuietNote, ROW_BUTTON, useHostNames } from './parts';

export function SilencesTab() {
  const now = useClock(10_000).getTime();
  const { data, isError, isFetching, refetch } = useMutes();
  const rules = useAlertRules();
  const canRespond = useAuthStore((s) => s.has)('alerts.respond');
  const [creating, setCreating] = useState<MuteStart | null>(null);
  const end = useAlertAction((id: string) => endpoints.alerts.endMute(id));

  if (isError && !data) return <ErrorState title="Unable to load the silences" onRetry={() => void refetch()} retrying={isFetching} />;

  const all = data?.mutes ?? [];
  const groups = [
    { id: 'silences-now', title: 'In effect', list: all.filter((m) => m.active) },
    { id: 'silences-planned', title: 'Planned', list: all.filter((m) => !m.active && m.period) },
    { id: 'silences-over', title: 'Over', list: all.filter((m) => !m.period) },
  ];

  return (
    <>
      {canRespond && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" icon={<BellOff />} onClick={() => setCreating({ kind: 'silence', name: '', hosts: [], rules: [] })}>
            New silence
          </Button>
          <Button size="sm" variant="outline" icon={<Plus />} onClick={() => setCreating({ kind: 'maintenance', name: '', hosts: [], rules: [] })}>
            Plan maintenance
          </Button>
        </div>
      )}
      <Problem error={end.error} />
      {!data ? (
        <Skeleton className="h-40" />
      ) : all.length === 0 ? (
        <Panel id="silences-none" title="Silences and maintenance" flush>
          <QuietNote>Nothing is silenced. Start a silence for something you already know about, or plan maintenance so that a reboot wakes nobody.</QuietNote>
        </Panel>
      ) : (
        groups
          .filter((g) => g.list.length > 0)
          .map((g) => (
            <Panel key={g.id} id={g.id} title={g.title} meta={String(g.list.length)} flush>
              <ul className="divide-y divide-surface-border/70">
                {g.list.map((m) => (
                  <MuteRow key={m.id} mute={m} now={now} rules={rules.data?.rules ?? []} onEnd={canRespond ? () => end.mutate(m.id) : undefined} busy={end.isPending} />
                ))}
              </ul>
            </Panel>
          ))
      )}
      {creating && rules.data && <MuteDialog start={creating} hosts={rules.data.hosts} rules={rules.data.rules} onClose={() => setCreating(null)} />}
    </>
  );
}

function MuteRow({ mute: m, now, rules, onEnd, busy }: { mute: Mute; now: number; rules: Array<{ id: string; name: string }>; onEnd?: () => void; busy: boolean }) {
  const names = useHostNames();
  const Icon = m.kind === 'maintenance' ? CalendarClock : BellOff;
  // A single silence that runs is ended and stays listed; anything else goes
  const action = m.active && !m.repeat ? 'End now' : 'Delete';
  return (
    <li className="flex items-start gap-3 px-4 py-2.5">
      <Icon className={cn('mt-0.5 size-4 shrink-0', m.active ? 'text-text-primary' : 'text-text-muted')} role="img" aria-label={m.kind === 'maintenance' ? 'Maintenance' : 'Silence'} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium text-text-primary">{m.name}</p>
        <p className="text-xs text-text-muted">
          {[
            m.repeat && describeRepeat(m.repeat, Intl.DateTimeFormat().resolvedOptions().timeZone),
            describeMuteTime(m, now),
            describeHosts(m, names),
            m.rules.length > 0 && `only ${listNames(m.rules.map((id) => rules.find((r) => r.id === id)?.name ?? 'a deleted rule'))}`,
            `by ${m.createdBy}`,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </div>
      {m.holding > 0 && <span className="shrink-0 pt-0.5 text-xs text-text-secondary">{m.holding === 1 ? '1 alert kept quiet' : `${m.holding} alerts kept quiet`}</span>}
      {onEnd && (
        <Tooltip content={action}>
          <button type="button" aria-label={`${action}: ${m.name}`} disabled={busy} onClick={onEnd} className={ROW_BUTTON}>
            <X className="size-4" />
          </button>
        </Tooltip>
      )}
    </li>
  );
}
