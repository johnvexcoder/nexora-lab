import { useState } from 'react';
import { PackageCheck, RefreshCw, RotateCw, Search } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { endpoints } from '@/api/endpoints';
import { Problem, QuietNote } from '@/components/alerts/parts';
import { PageHeader, Panel } from '@/components/mission/Panel';
import { Obstacle, StatusIcon } from '@/components/operate/parts';
import { RolloutDialog } from '@/components/operate/RolloutDialog';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { ErrorState } from '@/components/ui/StateViews';
import { Skeleton } from '@/components/ui/Status';
import { useClock } from '@/hooks/useClock';
import { useHostUpdates, useOperateAction, useUpdates } from '@/hooks/useOperate';
import { formatSpan } from '@/lib/alerts';
import { SEVERITY_ORDER } from '@/lib/operate';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import { useOperateStore } from '@/store/operate';
import type { HostUpdateSummary, PackageUpdate, UpdateSeverity } from '@/types/operate';

/** What has to be done first is on top. */
function urgency(h: HostUpdateSummary): number {
  if (h.problem) return 9;
  if (h.worst) return SEVERITY_ORDER.indexOf(h.worst);
  if (h.security) return 4;
  if (h.restart) return 5;
  return h.pending > 0 ? 6 : 7;
}

export default function UpdatesPage() {
  const { data, isError, isFetching, refetch } = useUpdates();
  const now = useClock(30_000).getTime();
  const has = useAuthStore((s) => s.has);
  const [params, setParams] = useSearchParams();
  const [rolling, setRolling] = useState(false);
  const check = useOperateAction(endpoints.operate.checkUpdates);
  const ask = useOperateStore((s) => s.ask);

  if (isError && !data) return <ErrorState title="Unable to load the updates" onRetry={() => void refetch()} retrying={isFetching} />;

  const all = [...(data?.hosts ?? [])].sort((a, b) => urgency(a) - urgency(b) || a.name.localeCompare(b.name));
  const known = all.filter((h) => !h.problem);
  const others = all.filter((h) => h.problem && h.state !== 'agentless');
  const agentless = all.filter((h) => h.state === 'agentless').length;
  const pending = known.filter((h) => h.pending > 0);
  const security = known.reduce((n, h) => n + (h.security ?? 0), 0);
  const restarts = known.filter((h) => h.restart).length;
  const busy = known.some((h) => h.busy);
  const open = all.find((h) => h.key === params.get('host')) ?? null;
  const show = (key: string | null) => setParams(key ? { host: key } : {}, { replace: true });

  return (
    <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-4">
      <PageHeader
        title="Updates"
        actions={
          <>
            {has('servers.manage') && (
              <Button variant="outline" icon={<RefreshCw className={cn(busy && 'motion-safe:animate-spin')} />} disabled={check.isPending || busy || known.length === 0} onClick={() => check.mutate(undefined)}>
                {busy ? 'Looking…' : 'Look now'}
              </Button>
            )}
            {has('runbooks.run') && has('servers.manage') && (
              <Button icon={<PackageCheck />} disabled={pending.length === 0} onClick={() => setRolling(true)}>
                Install…
              </Button>
            )}
          </>
        }
      >
        {!data
          ? 'Pending packages on every host'
          : pending.length === 0
            ? restarts > 0
              ? `All installed, ${restarts} ${restarts === 1 ? 'host waits' : 'hosts wait'} for a restart`
              : 'Everything is up to date'
            : [`${pending.length} ${pending.length === 1 ? 'host has' : 'hosts have'} updates`, security > 0 && `${security} for security`, restarts > 0 && `${restarts} waiting for a restart`].filter(Boolean).join(' · ')}
      </PageHeader>
      <Problem error={check.error} />

      <Panel id="updates" title="Hosts" meta={data ? String(known.length) : undefined} flush>
        {!data ? (
          <div className="p-4">
            <Skeleton className="h-64" />
          </div>
        ) : known.length === 0 ? (
          <QuietNote>No host allows Nexora to look for updates yet. On a host with an agent, run: sudo nexora-agent operator allow updates</QuietNote>
        ) : (
          <ul className="divide-y divide-surface-border/70">
            {known.map((h) => (
              <li key={h.key} className="relative flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-surface-hover/60">
                <div className="min-w-0 flex-1">
                  <button type="button" onClick={() => show(h.key)} className="block max-w-full truncate text-left text-[13px] font-medium text-text-primary after:absolute after:inset-0 focus-visible:outline-hidden focus-visible:after:ring-2 focus-visible:after:ring-accent focus-visible:after:ring-inset">
                    {h.name}
                  </button>
                  <p className="truncate text-xs text-text-muted">
                    {h.busy ? 'Looking right now' : h.checkedAt === null ? 'Not looked yet' : `${h.manager}, looked ${formatSpan(Math.max(0, now - h.checkedAt))} ago`}
                  </p>
                </div>
                {h.restart && (
                  <Badge tone="warn">
                    <RotateCw className="size-3" aria-hidden="true" />
                    <span className="max-sm:sr-only">Restart needed</span>
                  </Badge>
                )}
                {h.worst && <SeverityBadge severity={h.worst} />}
                <span className="w-28 shrink-0 text-right text-xs tabular">
                  {h.checkedAt === null ? (
                    <span className="text-text-faint">—</span>
                  ) : h.pending === 0 ? (
                    <span className="text-text-muted">Up to date</span>
                  ) : (
                    <>
                      <span className="font-medium text-text-primary">{h.pending} pending</span>
                      <span className="block text-text-muted">{h.security === null ? 'security unknown' : h.security > 0 ? `${h.security} security` : 'none for security'}</span>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {others.length > 0 && (
        <Panel id="not-looked" title="Hosts Nexora can't look at" meta={String(others.length)}>
          <ul className="flex flex-col gap-3">
            {others.map((h) => (
              <li key={h.key}>
                <Obstacle text={h.problem!} />
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {agentless > 0 && <p className="text-xs text-text-muted">{agentless === 1 ? 'One more host has' : `${agentless} more hosts have`} no Nexora Agent, so nothing is known about {agentless === 1 ? 'it' : 'them'}.</p>}

      {open && (
        <HostUpdatesDialog
          host={open}
          onClose={() => show(null)}
          onInstall={has('servers.manage') ? (onlySecurity) => ask({ host: open.key, action: 'updates.install', args: { security: onlySecurity } }) : undefined}
          onRestart={has('servers.manage') && open.canRestart ? () => ask({ host: open.key, action: 'host.restart', args: {} }) : undefined}
        />
      )}
      {rolling && <RolloutDialog hosts={known} onClose={() => setRolling(false)} />}
    </div>
  );
}

const TONE: Record<UpdateSeverity, 'crit' | 'warn' | 'neutral'> = { critical: 'crit', important: 'warn', moderate: 'neutral', low: 'neutral' };

function SeverityBadge({ severity }: { severity: UpdateSeverity }) {
  return <Badge tone={TONE[severity]}>{severity[0].toUpperCase() + severity.slice(1)}</Badge>;
}

const order = (p: PackageUpdate) => (p.severity ? SEVERITY_ORDER.indexOf(p.severity) : p.security ? 4 : 5);

function HostUpdatesDialog({ host: h, onClose, onInstall, onRestart }: { host: HostUpdateSummary; onClose: () => void; onInstall?: (security: boolean) => void; onRestart?: () => void }) {
  const { data, error } = useHostUpdates(h.checkedAt === null ? null : h.key);
  const [query, setQuery] = useState('');
  const words = query.trim().toLowerCase();
  const packages = [...(data?.packages ?? [])].filter((p) => p.name.toLowerCase().includes(words)).sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
  return (
    <Modal
      open
      onClose={onClose}
      title={h.name}
      subtitle={h.pending === 0 ? 'Up to date' : `${h.pending} pending${h.security ? `, ${h.security} for security` : ''}`}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          {onRestart && h.restart && (
            <Button variant="outline" icon={<RotateCw />} onClick={onRestart}>
              Restart host
            </Button>
          )}
          {onInstall && h.security !== null && h.security > 0 && h.security < h.pending && (
            <Button variant="outline" onClick={() => onInstall(true)}>
              Install {h.security} for security
            </Button>
          )}
          {onInstall && h.pending > 0 && <Button onClick={() => onInstall(false)}>Install all</Button>}
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {h.problem && <Obstacle text={h.problem} />}
        {h.restart && (
          <p className="flex items-center gap-2 text-[13px] text-text-secondary">
            <StatusIcon status={{ label: 'Restart needed', tone: 'warn' }} />
            Updates that are installed already take effect after a restart.
          </p>
        )}
        {data && !data.tellsSecurity && data.packages.length > 0 && <p className="text-xs leading-relaxed text-text-muted">{h.manager} doesn't say which updates are for security.</p>}
        {h.checkedAt === null ? (
          <p className="text-[13px] text-text-muted">Nexora has not looked for updates here yet.</p>
        ) : !data && !error ? (
          <Skeleton className="h-40" />
        ) : (
          data &&
          data.packages.length > 0 && (
            <>
              {data.packages.length > 12 && (
                <label className="flex h-8 items-center gap-2 rounded-lg border border-surface-border bg-surface-input px-2.5 text-text-muted">
                  <Search className="size-3.5" aria-hidden="true" />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a package" aria-label="Find a package" className="min-w-0 flex-1 bg-transparent text-[13px] text-text-primary outline-hidden placeholder:text-text-faint" />
                </label>
              )}
              <ul className="divide-y divide-surface-border/70">
                {packages.slice(0, 300).map((p) => (
                  <li key={p.name} className="flex items-center gap-3 py-1.5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-mono text-xs text-text-primary">{p.name}</p>
                      <p className="truncate font-mono text-[11px] text-text-muted">
                        {p.from ? `${p.from} → ` : ''}
                        {p.to}
                      </p>
                    </div>
                    {p.severity ? <SeverityBadge severity={p.severity} /> : p.security && <Badge tone="warn">Security</Badge>}
                  </li>
                ))}
              </ul>
              {packages.length > 300 && <p className="text-xs text-text-muted">And {packages.length - 300} more. Search to find one.</p>}
            </>
          )
        )}
        <Problem error={error} />
      </div>
    </Modal>
  );
}
