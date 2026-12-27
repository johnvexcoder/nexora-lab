import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { useAuthStore } from '@/store/auth';
import type { AlertSeverity, RuleInput } from '@/types/alerts';

/** The live channel says when something changed; this is for when it is down. */
const REFRESH = 30_000;
const refused = (error: unknown) => error instanceof ApiError && (error.status === 401 || error.status === 403);
const poll = (query: { state: { error: unknown } }) => (refused(query.state.error) ? false : REFRESH);
const retry = (count: number, error: unknown) => !refused(error) && count < 1;

export interface IncidentFilter {
  status: 'active' | 'resolved' | 'all';
  severity?: AlertSeverity;
  /** The dashboard's id of a host. */
  host?: string;
}

function incidentParams(filter: IncidentFilter, limit: number): URLSearchParams {
  const params = new URLSearchParams({ status: filter.status, limit: String(limit) });
  if (filter.severity) params.set('severity', filter.severity);
  if (filter.host) params.set('host', filter.host);
  return params;
}

export function useIncidents(filter: IncidentFilter, limit = 100) {
  const who = useAuthStore((s) => s.status);
  return useQuery({
    queryKey: ['alerts', 'incidents', filter, limit, who],
    queryFn: () => endpoints.alerts.incidents(incidentParams(filter, limit)),
    refetchInterval: poll,
    retry,
    placeholderData: keepPreviousData,
    enabled: who !== 'loading',
  });
}

/** Incidents nobody has taken yet, for the navigation. */
export function useOpenIncidents(): number {
  return useIncidents({ status: 'active' }).data?.open ?? 0;
}

export function useIncidentHistory(filter: Omit<IncidentFilter, 'status'>) {
  const who = useAuthStore((s) => s.status);
  return useInfiniteQuery({
    queryKey: ['alerts', 'history', filter, who],
    queryFn: ({ pageParam }) => {
      const params = incidentParams({ ...filter, status: 'resolved' }, 20);
      if (pageParam) params.set('before', String(pageParam));
      return endpoints.alerts.incidents(params);
    },
    initialPageParam: 0,
    getNextPageParam: (last) => (last.more ? last.incidents.at(-1)?.id : undefined),
    retry,
    placeholderData: keepPreviousData,
    enabled: who !== 'loading',
  });
}

export function useIncident(id: number, wanted = true) {
  const who = useAuthStore((s) => s.status);
  return useQuery({ queryKey: ['alerts', 'incident', id, who], queryFn: () => endpoints.alerts.incident(id), refetchInterval: poll, retry, enabled: wanted && who !== 'loading' });
}

export function useAlertRules(enabled = true) {
  const allowed = useAuthStore((s) => s.has)('notifications.view');
  return useQuery({ queryKey: ['alerts', 'rules'], queryFn: endpoints.alerts.rules, refetchInterval: poll, retry, enabled: enabled && allowed });
}

/** What the rule being edited would do. Waits until typing stops. */
export function useRulePreview(rule: RuleInput | null) {
  return useQuery({
    queryKey: ['alert-preview', rule],
    queryFn: () => endpoints.alerts.previewRule(rule!),
    enabled: rule !== null,
    retry: false,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    gcTime: 60_000,
  });
}

export function useMutes() {
  return useQuery({ queryKey: ['alerts', 'mutes'], queryFn: endpoints.alerts.mutes, refetchInterval: poll, retry });
}

export function useChannels(enabled = true) {
  return useQuery({ queryKey: ['alerts', 'channels'], queryFn: endpoints.alerts.channels, refetchInterval: poll, retry, enabled });
}

/** Change something about alerts, then show how things are now. */
export function useAlertAction<Args, Result>(run: (args: Args) => Promise<Result>) {
  const client = useQueryClient();
  return useMutation({ mutationFn: run, onSettled: () => client.invalidateQueries({ queryKey: ['alerts'] }) });
}

/** What went wrong, in words. */
export function problemText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.detail) return error.detail;
    if (error.status === 403) return 'Your account may not do this.';
    if (error.status === 404) return 'Somebody has deleted this in the meantime.';
    if (error.status === 423 || error.message === 'read_only') return 'Nexora is in read-only mode.';
  }
  return 'That did not work. Try again.';
}
