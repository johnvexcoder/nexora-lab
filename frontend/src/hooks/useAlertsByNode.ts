import { useMemo } from 'react';
import { useIncidents } from '@/hooks/useAlerts';
import type { Severity } from '@/types';

/** Active incidents of a host, by severity. */
export interface AlertCounts {
  critical: number;
  warning: number;
  info: number;
  success: number;
  total: number;
  /** Those nobody has acknowledged. */
  unread: number;
}

export interface AlertsByNodeMap {
  [serverId: string]: AlertCounts;
}

function emptyCounts(): AlertCounts {
  return { critical: 0, warning: 0, info: 0, success: 0, total: 0, unread: 0 };
}

export function useAlertsByNode(): AlertsByNodeMap {
  const { data } = useIncidents({ status: 'active' });

  return useMemo(() => {
    const map: AlertsByNodeMap = {};
    for (const incident of data?.incidents ?? []) {
      for (const host of incident.hosts) {
        if (!host.id) continue;
        const counts = (map[host.id] ??= emptyCounts());
        counts[incident.severity] += 1;
        counts.total += 1;
        if (incident.status === 'open') counts.unread += 1;
      }
    }
    return map;
  }, [data]);
}

export function useAlertsForNode(serverId: string | undefined): AlertCounts {
  const map = useAlertsByNode();
  return useMemo(() => (serverId ? map[serverId] ?? emptyCounts() : emptyCounts()), [map, serverId]);
}

export function getHighestSeverity(counts: AlertCounts): Severity | null {
  if (counts.critical > 0) return 'critical';
  if (counts.warning > 0) return 'warning';
  if (counts.info > 0) return 'info';
  return null;
}
