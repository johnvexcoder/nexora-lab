import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { Globe, ShieldCheck } from 'lucide-react';
import type { NetworkNode, ServerRuntime } from '@/types';
import { getStatusMeta } from '@/components/topology/nodes';
import { cn, pct } from '@/lib/utils';
import { classifyEntity } from '@/lib/infrastructure/entity';
import { DistroIcon } from '@/components/ui/DistroIcon';
import { StatusDot } from '@/components/ui/Status';
import { TONE_BAR, TONE_TEXT, toneFor, type MetricKind } from '@/lib/fleetModel';
import {
  INFRA_HOST_TYPES,
  isWorkload,
} from '@/lib/fleet';

/** Node types that map to a top-level host card under the gateway. */
const HOST_CARD_TYPES: ReadonlySet<NetworkNode['type']> = INFRA_HOST_TYPES;

const PLATFORM_LABEL: Record<string, string> = {
  hypervisor: 'Hypervisor',
  physical: 'Physical Server',
  gateway: 'Gateway',
  switch: 'Switch',
  docker: 'Docker Host',
  podman: 'Podman Host',
  kubernetes: 'Kubernetes',
  storage: 'Storage',
  nas: 'NAS',
  firewall: 'Firewall',
  vm: 'Virtual Machine',
  lxc: 'Container',
  container: 'Container',
};

function statusMeta(status: NetworkNode['status']) {
  return getStatusMeta(status);
}

function buildServerLookup(servers: ServerRuntime[]): Map<string, ServerRuntime> {
  const m = new Map<string, ServerRuntime>();
  for (const s of servers) {
    m.set(s.spec.id, s);
    m.set(s.spec.hostname, s);
    if (s.spec.ip) m.set(s.spec.ip, s);
  }
  return m;
}

function MetricBar({
  label,
  value,
  kind,
  suffix = '%',
}: {
  label: string;
  value: number | null;
  kind: MetricKind;
  suffix?: string;
}) {
  const known = value != null && Number.isFinite(value);
  const clamped = known ? Math.min(100, Math.max(0, value)) : 0;
  const tone = toneFor(kind, known ? value : null);
  return (
    <div className="flex items-center gap-2">
      <span className="w-8 shrink-0 text-2xs font-medium tracking-[0.04em] text-text-muted uppercase">{label}</span>
      <span className="relative h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-surface-active" aria-hidden="true">
        {known && kind !== 'temp' && (
          <span className={cn('absolute inset-y-0 left-0 rounded-full transition-[width] duration-500', TONE_BAR[tone])} style={{ width: `${clamped}%` }} />
        )}
      </span>
      <span className={cn('w-10 shrink-0 text-right text-[11px] tabular', known ? TONE_TEXT[tone] : 'text-text-faint')}>
        {known ? `${Math.round(value)}${suffix}` : '—'}
      </span>
    </div>
  );
}

function HostCard({
  node,
  server,
  onSelect,
  onRelationshipOpen,
  onRelationshipClose,
}: {
  node: NetworkNode;
  server?: ServerRuntime;
  onSelect: () => void;
  onRelationshipOpen: (anchor: DOMRect) => void;
  onRelationshipClose: () => void;
}) {
  const meta = statusMeta(node.status);
  const profile = server ? classifyEntity(server) : null;
  const displayName = profile?.displayName ?? node.label;
  const platform = profile?.platform ?? PLATFORM_LABEL[node.type] ?? node.type;
  const ramPct =
    server && server.spec.ramTotalGb > 0
      ? pct(server.ramUsedGb, server.spec.ramTotalGb)
      : null;
  const diskPct =
    server && server.spec.diskTotalGb > 0
      ? pct(server.diskUsedGb, server.spec.diskTotalGb)
      : null;
  const cpu = node.cpuPercent ?? server?.cpu ?? null;
  const temp = profile?.temperature;

  const vmCount = server ? server.spec.profile.vms ?? 0 : null;
  const containerCount = server ? server.spec.profile.containers ?? 0 : null;

  return (
    <button
      type="button"
      onClick={onSelect}
      onPointerEnter={(event) => onRelationshipOpen(event.currentTarget.getBoundingClientRect())}
      onPointerLeave={onRelationshipClose}
      onFocus={(event) => onRelationshipOpen(event.currentTarget.getBoundingClientRect())}
      onBlur={onRelationshipClose}
      className="group relative flex w-56 flex-col gap-2.5 rounded-lg border border-surface-border bg-surface-elevated p-3 text-left transition-colors duration-150 hover:border-text-faint/60 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
      aria-label={`${displayName}, ${platform}, ${meta.label}${server?.spec.ip ? `, ${server.spec.ip}` : ''}`}
      aria-describedby={`rel-${node.id}`}
    >
      <div className="flex items-start gap-2.5">
        <DistroIcon os={server?.spec.os} size="md" />
        <div className="min-w-0 flex-1 leading-tight">
          <div className="truncate text-[13px] font-medium text-text-primary">{displayName}</div>
          <div className="truncate text-[11px] text-text-muted">{platform}</div>
          <div className="mt-0.5 truncate font-mono text-[10px] text-text-faint">{server?.spec.ip ?? node.ip ?? '—'}</div>
        </div>
        <span className="mt-0.5 inline-flex shrink-0 items-center gap-1.5 text-[11px] text-text-secondary">
          <StatusDot status={node.status} className="size-2 [&>span]:size-2" />
          {meta.label}
        </span>
      </div>

      {((vmCount ?? 0) > 0 || (containerCount ?? 0) > 0) && (
        <div className="text-[11px] text-text-muted tabular">
          {(vmCount ?? 0) > 0 && <span><span className="text-text-primary">{vmCount}</span> VMs</span>}
          {(vmCount ?? 0) > 0 && (containerCount ?? 0) > 0 && <span className="mx-1.5 text-text-faint">·</span>}
          {(containerCount ?? 0) > 0 && <span><span className="text-text-primary">{containerCount}</span> containers</span>}
        </div>
      )}

      <div className="flex flex-col gap-1.5 border-t border-surface-border pt-2">
        <MetricBar label="CPU" value={cpu} kind="cpu" />
        <MetricBar label="Mem" value={ramPct} kind="ram" />
        <MetricBar label="Disk" value={diskPct} kind="disk" />
        <MetricBar label="Temp" value={temp?.available ? temp.value : null} suffix="°C" kind="temp" />
      </div>
    </button>
  );
}

export function InfrastructureTopology({
  nodes,
  servers,
  loading,
  error,
  className,
}: {
  nodes: NetworkNode[];
  servers: ServerRuntime[];
  loading?: boolean;
  error?: Error | null;
  className?: string;
}) {
  const navigate = useNavigate();
  const [relationship, setRelationship] = useState<{
    node: NetworkNode;
    server?: ServerRuntime;
    children: NetworkNode[];
    anchor: DOMRect;
  } | null>(null);
  const serverByNodeId = useMemo(() => buildServerLookup(servers), [servers]);

  const internet = nodes.find((n) => n.type === 'internet');
  const gateway = nodes.find((n) => n.type === 'gateway');
  const hosts = useMemo(
    () =>
      nodes.filter((n) => HOST_CARD_TYPES.has(n.type) && n.type !== 'gateway' && n.type !== 'switch'),
    [nodes],
  );
  const childrenByParent = useMemo(() => {
    const map = new Map<string, NetworkNode[]>();
    for (const n of nodes) {
      if (!n.parentId) continue;
      const arr = map.get(n.parentId) ?? [];
      arr.push(n);
      map.set(n.parentId, arr);
    }
    return map;
  }, [nodes]);
  const workloadCount = nodes.filter((n) => isWorkload(n.type)).length;

  function selectHost(node: NetworkNode) {
    const server = serverByNodeId.get(node.id) ?? serverByNodeId.get(node.label) ?? (node.ip ? serverByNodeId.get(node.ip) : undefined);
    if (server) {
      navigate(`/servers/${encodeURIComponent(server.spec.id)}`);
    } else {
      navigate(`/network?node=${encodeURIComponent(node.id)}`);
    }
  }

  if (loading && hosts.length === 0 && !gateway) {
    return (
      <div className="flex h-72 items-center justify-center text-sm text-text-muted">
        Loading infrastructure…
      </div>
    );
  }

  if (!loading && error && hosts.length === 0) {
    return (
      <div className="flex h-72 items-center justify-center px-6 text-center text-sm text-text-secondary">
        Unable to load infrastructure topology.
      </div>
    );
  }

  if (!loading && !error && hosts.length === 0 && !gateway) {
    return (
      <div className="flex h-72 items-center justify-center text-sm text-text-muted">
        No infrastructure nodes discovered.
      </div>
    );
  }

  const internetMeta = internet ? statusMeta(internet.status) : undefined;
  const gatewayMeta = gateway ? statusMeta(gateway.status) : undefined;

  return (
    <div className={cn('relative flex h-full flex-col items-center overflow-hidden px-4 py-6', className)}>
      <div className="grid-backdrop pointer-events-none absolute inset-0 opacity-40" aria-hidden="true" />

      {/* Internet */}
      {internet && (
        <div className="relative z-10 flex flex-col items-center">
          <div className="flex items-center gap-2 rounded-lg border border-surface-border bg-surface-elevated px-3 py-1.5">
            <Globe className="size-3.5 text-text-muted" />
            <span className="text-xs font-medium text-text-primary">Internet</span>
            {internetMeta && <StatusDot status={internet.status} className="size-2 [&>span]:size-2" />}
          </div>
          <span className="h-5 w-px bg-surface-border" aria-hidden="true" />
        </div>
      )}

      {/* Gateway */}
      {gateway && (
        <div className="relative z-10 mt-0.5 flex flex-col items-center">
          <div className="flex items-center gap-3 rounded-lg border border-surface-border bg-surface-elevated px-3 py-2">
            <span className="flex size-7 items-center justify-center rounded-md border border-surface-border bg-surface-input text-text-secondary">
              <ShieldCheck className="size-3.5" />
            </span>
            <div className="leading-tight">
              <div className="text-[13px] font-medium text-text-primary">Router / Firewall</div>
              <div className="font-mono text-[10px] text-text-faint">
                {(servers.find((s) => s.spec.role === 'gateway')?.spec.ip) ?? '—'}
              </div>
            </div>
            <span className="inline-flex items-center gap-1.5 text-[11px] text-text-secondary">
              <StatusDot status={gateway.status} className="size-2 [&>span]:size-2" />
              {gatewayMeta?.label ?? 'Unknown'}
            </span>
          </div>
        </div>
      )}

      {/* Branch connectors */}
      {hosts.length > 0 && (
        <div className="relative z-10 flex flex-col items-center" aria-hidden="true">
          <span className="h-5 w-px bg-surface-border" />
          <span className="h-px w-3/4 max-w-2xl bg-surface-border" />
        </div>
      )}

      {/* Host row */}
      {hosts.length > 0 && (
        <div className="relative z-10 mt-4 flex max-w-full flex-wrap items-stretch justify-center gap-3">
          {hosts.map((node) => (
            <HostCard
              key={node.id}
              node={node}
              server={serverByNodeId.get(node.id) ?? serverByNodeId.get(node.label) ?? (node.ip ? serverByNodeId.get(node.ip) : undefined)}
              onSelect={() => selectHost(node)}
              onRelationshipOpen={(anchor) => setRelationship({
                node,
                server: serverByNodeId.get(node.id) ?? serverByNodeId.get(node.label) ?? (node.ip ? serverByNodeId.get(node.ip) : undefined),
                children: childrenByParent.get(node.id) ?? [],
                anchor,
              })}
              onRelationshipClose={() => setRelationship((current) => current?.node.id === node.id ? null : current)}
            />
          ))}
        </div>
      )}

      {relationship && createPortal(
        <RelationshipTooltip {...relationship} />,
        document.body,
      )}

      {hosts.length > 0 && workloadCount > 0 && (
        <p className="relative z-10 mt-4 text-[11px] text-text-muted">
          {workloadCount} workload{workloadCount === 1 ? '' : 's'} (VMs / containers) across this infrastructure
        </p>
      )}
    </div>
  );
}

function RelationshipTooltip({
  node,
  server,
  children,
  anchor,
}: {
  node: NetworkNode;
  server?: ServerRuntime;
  children: NetworkNode[];
  anchor: DOMRect;
}) {
  const width = 224;
  const viewportWidth = document.documentElement.clientWidth;
  const viewportHeight = document.documentElement.clientHeight;
  const left = Math.min(viewportWidth - width / 2 - 12, Math.max(width / 2 + 12, anchor.left + anchor.width / 2));
  const estimatedHeight = 92 + Math.min(children.length, 8) * 18;
  const placeAbove = anchor.bottom + estimatedHeight + 12 > viewportHeight;
  const childLabels = children.map((child) => child.label).slice(0, 8);

  return (
    <div
      id={`rel-${node.id}`}
      role="tooltip"
      className="pointer-events-none fixed z-[100] w-56 -translate-x-1/2 rounded-xl border border-surface-border bg-surface-elevated p-3 text-left shadow-popover"
      style={{
        left,
        top: placeAbove ? anchor.top - 8 : anchor.bottom + 8,
        transform: `translate(-50%, ${placeAbove ? '-100%' : '0'})`,
      }}
    >
      <div className="text-xs font-semibold text-text-primary">{server ? classifyEntity(server).displayName : node.label}</div>
      <div className="font-mono text-[10px] text-text-secondary">{server?.spec.ip ?? node.ip ?? '—'}</div>
      <div className="mt-0.5 text-[10px] text-text-muted">{statusMeta(node.status).label}</div>
      <div className="mt-2 text-[10px] font-semibold uppercase tracking-wider text-text-muted">Children</div>
      {childLabels.length > 0 ? (
        <ul className="mt-1 flex flex-col gap-0.5 text-[11px] text-text-secondary">
          {childLabels.map((label) => <li key={label} className="truncate">• {label}</li>)}
        </ul>
      ) : (
        <p className="mt-1 text-[11px] text-text-muted">Empty</p>
      )}
    </div>
  );
}
