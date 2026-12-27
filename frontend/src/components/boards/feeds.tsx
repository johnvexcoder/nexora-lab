import { useMemo } from 'react';
import { IncidentRow } from '@/components/alerts/IncidentRow';
import { InfrastructureTopology } from '@/components/dashboard/InfrastructureTopology';
import { LogRow } from '@/components/logs/LogRow';
import { useIncidents } from '@/hooks/useAlerts';
import { useClock } from '@/hooks/useClock';
import { useRecentLogs } from '@/hooks/useLogs';
import { useNetwork } from '@/hooks/useQueries';
import { fillQuery, titleOf } from '@/lib/boards';
import { searchTerms } from '@/lib/logQuery';
import { useShallow } from 'zustand/react/shallow';
import { selectServers, useTelemetryStore } from '@/store/telemetry';
import type { WidgetOf } from '@/types/boards';
import { Frame, Hint, Loading, Trouble } from './Frame';
import { useHost, useScene } from './scene';

export function AlertsWidget({ widget }: { widget: WidgetOf<'alerts'> }) {
  const { severity, host: ref, resolved, limit } = widget.options;
  const host = useHost(ref);
  const { data, error } = useIncidents({ status: resolved ? 'all' : 'active', severity: severity ?? undefined, host: typeof host === 'object' ? host.id : undefined }, limit);
  const now = useClock(15_000).getTime();
  const list = host === 'gone' ? [] : (data?.incidents.slice(0, limit) ?? []);
  return (
    <Frame title={titleOf(widget)} meta={typeof host === 'object' ? host.name : undefined} flush>
      {!data ? (
        <div className="h-full p-3.5 pt-0">{error ? <Trouble error={error} /> : <Loading />}</div>
      ) : list.length === 0 ? (
        <Hint>{host === 'gone' ? 'This host is not there any more.' : resolved ? 'Nothing has happened yet.' : 'Nothing is wrong right now.'}</Hint>
      ) : (
        <ul className="h-full divide-y divide-surface-border/70 overflow-y-auto">
          {list.map((i) => <IncidentRow key={i.id} incident={i} now={now} />)}
        </ul>
      )}
    </Frame>
  );
}

export function LogsWidget({ widget }: { widget: WidgetOf<'logs'> }) {
  const { query, limit, wrap } = widget.options;
  const { variables, values, hosts, ready } = useScene();
  const filled = useMemo(() => fillQuery(query, variables, values, (key) => hosts.find((h) => h.key === key)?.name), [query, variables, values, hosts]);
  // Until the hosts are known, a name in the search might be wrong
  const { data, error } = useRecentLogs(filled, limit, ready || filled === query);
  const terms = useMemo(() => searchTerms(filled), [filled]);
  return (
    <Frame title={titleOf(widget)} meta={filled ? <span className="font-mono text-[11px]">{filled}</span> : undefined} flush>
      {!data ? (
        <div className="h-full p-3.5 pt-0">{error ? <Trouble error={error} /> : <Loading />}</div>
      ) : data.lines.length === 0 ? (
        <Hint>No line in the last 24 hours.</Hint>
      ) : (
        <div className="h-full overflow-y-auto pb-1.5">
          {data.lines.map((line) => <LogRow key={line.id} line={line} terms={terms} wrap={wrap} />)}
        </div>
      )}
    </Frame>
  );
}

export function TopologyWidget({ widget }: { widget: WidgetOf<'topology'> }) {
  const { topology, isLoading, error } = useNetwork();
  const servers = useTelemetryStore(useShallow(selectServers));
  return (
    <Frame title={titleOf(widget)} meta={topology ? `${topology.nodes.length} nodes` : undefined} flush>
      <div className="h-full overflow-auto">
        <InfrastructureTopology nodes={topology?.nodes ?? []} servers={servers} loading={isLoading} error={error} />
      </div>
    </Frame>
  );
}
