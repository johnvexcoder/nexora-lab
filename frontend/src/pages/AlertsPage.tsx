import { Link, useSearchParams } from 'react-router-dom';
import { Newspaper } from 'lucide-react';
import { ActivityTab } from '@/components/alerts/ActivityTab';
import { ChannelsTab } from '@/components/alerts/ChannelsTab';
import { IncidentsTab } from '@/components/alerts/IncidentsTab';
import { RulesTab } from '@/components/alerts/RulesTab';
import { SilencesTab } from '@/components/alerts/SilencesTab';
import { TOOLBAR_BUTTON } from '@/components/mission/CustomWindow';
import { PageHeader } from '@/components/mission/Panel';
import { useIncidents } from '@/hooks/useAlerts';
import { ALERT_SEVERITIES } from '@/lib/alerts';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';

const TABS = [
  { id: 'incidents', label: 'Incidents' },
  { id: 'rules', label: 'Rules', permission: 'notifications.view' },
  { id: 'silences', label: 'Silences', permission: 'notifications.view' },
  { id: 'channels', label: 'Channels', permission: 'integrations.view' },
  { id: 'activity', label: 'Activity' },
] as const;

export default function AlertsPage() {
  const [params, setParams] = useSearchParams();
  const has = useAuthStore((s) => s.has);
  // Re-render once we know who is asking
  useAuthStore((s) => s.permissions);
  const highlight = params.get('highlight');
  const tabs = TABS.filter((t) => !('permission' in t) || has(t.permission));
  // Links from before there were tabs lead to the feed
  const wanted = params.get('tab') ?? (highlight ? 'activity' : 'incidents');
  const tab = tabs.find((t) => t.id === wanted)?.id ?? 'incidents';

  function update(changes: Record<string, string | null>) {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(changes)) {
          if (value === null) next.delete(key);
          else next.set(key, value);
        }
        return next;
      },
      { replace: true },
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-[1100px] flex-col gap-4">
      <PageHeader
        title="Alerts"
        actions={
          has('runbooks.view') && (
            <Link to="/digest" className={TOOLBAR_BUTTON}>
              <Newspaper className="size-3.5" aria-hidden="true" />
              Daily digest
            </Link>
          )
        }
      >
        <Summary />
      </PageHeader>
      <nav aria-label="Alerts" className="no-scrollbar -mx-4 flex gap-1 overflow-x-auto border-b border-surface-border px-4 sm:mx-0 sm:px-0">
        {tabs.map((t) => (
          <Link
            key={t.id}
            to={t.id === 'incidents' ? '/alerts' : `/alerts?tab=${t.id}`}
            aria-current={tab === t.id ? 'page' : undefined}
            className={cn(
              '-mb-px flex h-9 shrink-0 items-center border-b-2 px-2.5 text-[13px] font-medium transition-colors focus-visible:rounded-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent',
              tab === t.id ? 'border-accent text-text-primary' : 'border-transparent text-text-muted hover:text-text-primary',
            )}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      {tab === 'incidents' && <IncidentsTab severity={ALERT_SEVERITIES.find((s) => s === params.get('severity')) ?? null} host={params.get('host')} onFilter={update} />}
      {tab === 'rules' && <RulesTab />}
      {tab === 'silences' && <SilencesTab />}
      {tab === 'channels' && <ChannelsTab />}
      {tab === 'activity' && <ActivityTab highlight={highlight} onShown={() => update({ highlight: null, tab: 'activity' })} />}
    </div>
  );
}

function Summary() {
  const { data } = useIncidents({ status: 'active' });
  if (!data) return <>What went wrong, and who hears about it</>;
  const parts = [
    data.open > 0 && `${data.open} open`,
    data.acknowledged > 0 && `${data.acknowledged} acknowledged`,
    data.muted > 0 && `${data.muted} alert${data.muted === 1 ? '' : 's'} silenced`,
  ].filter(Boolean);
  return <>{parts.length > 0 ? parts.join(' · ') : 'Nothing is wrong right now'}</>;
}
