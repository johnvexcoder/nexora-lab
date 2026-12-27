import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import { useIncident } from '@/hooks/useAlerts';
import { ApiError } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { useAuthStore } from '@/store/auth';
import { useTelemetryStore } from '@/store/telemetry';
import type { PageContext } from '@/types/ai';

const retry = (count: number, error: unknown) => !(error instanceof ApiError && error.status < 500) && count < 1;

/** Whether there is a copilot, and for whom. Undefined for people without one. */
export function useCopilotInfo() {
  useAuthStore((s) => s.permissions);
  const has = useAuthStore((s) => s.has);
  const enabled = has('ai.use') || has('integrations.manage');
  return useQuery({ queryKey: ['ai', 'info'], queryFn: endpoints.ai.info, enabled, staleTime: 60_000, retry });
}

/** Whether to offer it: to who may ask, and to who could connect one. */
export function useCopilotOffer(): boolean {
  const { data } = useCopilotInfo();
  return data !== undefined && (data.state === 'ready' || data.state === 'demo' ? data.may.ask : data.may.manage);
}

export function useSuggestions(enabled = true) {
  useAuthStore((s) => s.permissions);
  const allowed = useAuthStore((s) => s.has)('runbooks.view');
  // Below "operate": the live channel says when one comes or is decided
  return useQuery({ queryKey: ['operate', 'suggestions'], queryFn: endpoints.ai.suggestions, enabled: enabled && allowed, refetchInterval: 60_000, retry });
}

export function useSuggestion(id: string) {
  return useQuery({ queryKey: ['operate', 'suggestion', id], queryFn: () => endpoints.ai.suggestion(id).then((r) => r.suggestion), retry });
}

export function useCopilotSettings() {
  return useQuery({ queryKey: ['ai', 'settings'], queryFn: endpoints.ai.settings, retry });
}

/** Change something about the copilot, then show how things are now. */
export function useCopilotAction<Args, Result>(run: (args: Args) => Promise<Result>) {
  const client = useQueryClient();
  return useMutation({ mutationFn: run, onSettled: () => client.invalidateQueries({ queryKey: ['ai'] }) });
}

/** The host or incident somebody is looking at, with its name. */
export function usePageContext(): (PageContext & { name: string }) | null {
  const { pathname } = useLocation();
  const host = decodeURIComponent(/^\/servers\/([^/]+)$/.exec(pathname)?.[1] ?? '');
  const incident = /^\/alerts\/incidents\/(\d+)$/.exec(pathname)?.[1] ?? null;
  const hostName = useTelemetryStore((s) => (host ? s.servers[host]?.spec.name : undefined));
  const { data } = useIncident(incident ? Number(incident) : 0, incident !== null);
  if (host && hostName) return { kind: 'host', id: host, name: hostName };
  if (incident) return { kind: 'incident', id: incident, name: data ? data.title : `Incident ${incident}` };
  return null;
}

export const QUESTIONS = {
  none: ['Is anything wrong right now?', 'Summarize the last 24 hours', 'What was changed today?', 'Which disks are filling up?'],
  host: ['How is this host doing?', 'What changed here in the last 24 hours?', 'Why is it hot?', 'Are there errors in its logs?'],
  incident: ['Why did this happen?', 'What changed before it?', 'What should I check first?'],
} as const;
