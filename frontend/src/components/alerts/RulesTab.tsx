import { useState } from 'react';
import { Copy, Ellipsis, Pencil, Plus, Trash2 } from 'lucide-react';
import { endpoints } from '@/api/endpoints';
import { Panel } from '@/components/mission/Panel';
import { Button } from '@/components/ui/Button';
import { ConfirmModal } from '@/components/ui/Modal';
import { ErrorState } from '@/components/ui/StateViews';
import { Skeleton } from '@/components/ui/Status';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/primitives';
import { useAlertAction, useAlertRules } from '@/hooks/useAlerts';
import { useClock } from '@/hooks/useClock';
import { ALERT_SEVERITIES, describeCondition, describeHosts, formatSpan, newRule } from '@/lib/alerts';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import type { AlertRule, RuleInput } from '@/types/alerts';
import { Problem, QuietNote, ROW_BUTTON, SeverityIcon, Switch, useHostNames } from './parts';
import { RuleDialog } from './RuleDialog';

const inputOf = ({ name, severity, enabled, condition, hosts, except, note }: AlertRule): RuleInput => ({ name, severity, enabled, condition, hosts, except, note });

export function RulesTab() {
  const now = useClock(30_000).getTime();
  const { data, isError, isFetching, refetch } = useAlertRules();
  const names = useHostNames();
  const canManage = useAuthStore((s) => s.has)('notifications.manage');
  const [editing, setEditing] = useState<{ start: RuleInput; rule: AlertRule | null } | null>(null);
  const [deleting, setDeleting] = useState<AlertRule | null>(null);
  const update = useAlertAction((rule: AlertRule) => endpoints.alerts.updateRule(rule.id, inputOf(rule)));
  const remove = useAlertAction((id: string) => endpoints.alerts.removeRule(id));

  if (isError && !data) return <ErrorState title="Unable to load the rules" onRetry={() => void refetch()} retrying={isFetching} />;

  const rules = [...(data?.rules ?? [])].sort((a, b) => ALERT_SEVERITIES.indexOf(a.severity) - ALERT_SEVERITIES.indexOf(b.severity) || a.name.localeCompare(b.name));
  // Without the right to read logs the search is withheld, and saving would wipe it
  const withheld = (r: AlertRule) => r.condition.kind === 'log' && r.condition.query === '';

  return (
    <>
      <Panel
        id="alert-rules"
        title="Rules"
        meta={data ? `${rules.filter((r) => r.enabled).length} of ${rules.length} on` : undefined}
        flush
        actions={
          canManage && data && (
            <Button size="sm" icon={<Plus />} onClick={() => setEditing({ start: newRule(), rule: null })}>
              New rule
            </Button>
          )
        }
      >
        <Problem error={update.error} />
        {!data ? (
          <div className="p-4">
            <Skeleton className="h-64" />
          </div>
        ) : rules.length === 0 ? (
          <QuietNote>No rules, so nothing is being watched.</QuietNote>
        ) : (
          <ul className="divide-y divide-surface-border/70">
            {rules.map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-4 py-2.5">
                <Switch checked={r.enabled} disabled={!canManage || withheld(r) || update.isPending} label={`${r.name} on`} onChange={(enabled) => update.mutate({ ...r, enabled })} />
                <div className={cn('flex min-w-0 flex-1 items-start gap-2.5', !r.enabled && 'opacity-55')}>
                  <SeverityIcon severity={r.severity} className="mt-0.5" />
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-medium text-text-primary">{r.name}</p>
                    <p className="text-xs text-text-muted">
                      {describeCondition(r.condition)} · {describeHosts(r, names)}
                    </p>
                    {r.condition.kind === 'log' && r.condition.query && <p className="truncate font-mono text-[11px] text-text-muted">{r.condition.query}</p>}
                  </div>
                </div>
                <span className="hidden w-32 shrink-0 text-right text-xs sm:block">
                  {r.firing > 0 ? (
                    <span className="font-medium text-text-primary">{r.firing === 1 ? 'Alerting now' : `${r.firing} alerts now`}</span>
                  ) : (
                    <span className="text-text-muted">{r.lastFiredAt ? `last ${formatSpan(now - r.lastFiredAt)} ago` : 'never alerted'}</span>
                  )}
                </span>
                {canManage && (
                  <Menu>
                    <MenuTrigger asChild>
                      <button type="button" aria-label={`Actions for ${r.name}`} className={ROW_BUTTON}>
                        <Ellipsis className="size-4" />
                      </button>
                    </MenuTrigger>
                    <MenuContent className="min-w-44">
                      <MenuItem icon={<Pencil />} disabled={withheld(r)} onSelect={() => setEditing({ start: inputOf(r), rule: r })}>
                        Edit
                      </MenuItem>
                      <MenuItem icon={<Copy />} disabled={withheld(r)} onSelect={() => setEditing({ start: { ...inputOf(r), name: `${r.name} (copy)`.slice(0, 80) }, rule: null })}>
                        Duplicate
                      </MenuItem>
                      <MenuSeparator />
                      <MenuItem icon={<Trash2 />} tone="danger" onSelect={() => setDeleting(r)}>
                        Delete
                      </MenuItem>
                    </MenuContent>
                  </Menu>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {editing && data && <RuleDialog key={editing.rule?.id ?? 'new'} start={editing.start} rule={editing.rule} hosts={data.hosts} onClose={() => setEditing(null)} />}
      <ConfirmModal
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        onConfirm={() => deleting && remove.mutate(deleting.id, { onSuccess: () => setDeleting(null) })}
        title={`Delete ${deleting?.name ?? 'rule'}?`}
        description={
          <>
            It stops watching, and alerts it has open end. Past incidents stay.
            <Problem error={remove.error} />
          </>
        }
        confirmLabel="Delete rule"
        busy={remove.isPending}
      />
    </>
  );
}
