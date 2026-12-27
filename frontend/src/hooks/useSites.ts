import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { useAuthStore } from '@/store/auth';
import type { Site } from '@/types/sites';

const refused = (error: unknown) => error instanceof ApiError && error.status < 500;

/** Where the hosts are. Under "alerts", so that the live channel refreshes it when an incident comes or goes. */
export function useSites() {
  const who = useAuthStore((s) => s.status);
  return useQuery({
    queryKey: ['alerts', 'sites', who],
    queryFn: endpoints.sites.list,
    enabled: who !== 'loading',
    refetchInterval: (query) => (refused(query.state.error) ? false : 30_000),
    retry: (count, error) => !refused(error) && count < 1,
  });
}

/** The site of a host, by the id it has on its page. */
export function useSiteOf(hostId: string): Site | undefined {
  return useSites().data?.sites.find((s) => s.hosts.includes(hostId));
}

export function useSiteAction<Args, Result>(run: (args: Args) => Promise<Result>) {
  const client = useQueryClient();
  return useMutation({ mutationFn: run, onSuccess: () => client.invalidateQueries({ queryKey: ['alerts', 'sites'] }) });
}
