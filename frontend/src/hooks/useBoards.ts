import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { useAuthStore } from '@/store/auth';

/** The live channel says when something changed; this is for when it is down. */
const REFRESH = 60_000;
const final = (error: unknown) => error instanceof ApiError && [401, 403, 404].includes(error.status);
const poll = (query: { state: { error: unknown } }) => (final(query.state.error) ? false : REFRESH);
const retry = (count: number, error: unknown) => !final(error) && count < 1;

export function useBoards(enabled = true) {
  const allowed = useAuthStore((s) => s.has)('dashboard.view');
  const signedIn = useAuthStore((s) => s.status) === 'authenticated';
  return useQuery({ queryKey: ['boards', 'list'], queryFn: endpoints.boards.list, refetchInterval: poll, retry, enabled: enabled && allowed && signedIn });
}

export function useBoard(id: string) {
  return useQuery({ queryKey: ['boards', 'one', id], queryFn: () => endpoints.boards.get(id), refetchInterval: poll, retry });
}

export function useBoardTemplates(enabled: boolean) {
  return useQuery({ queryKey: ['boards', 'templates'], queryFn: endpoints.boards.templates, enabled, retry });
}

/** Hosts with their containers, to pick from and to watch. */
export function usePlaces(enabled = true) {
  const { data, ...query } = useQuery({ queryKey: ['places'], queryFn: endpoints.boards.places, refetchInterval: 10_000, staleTime: 5_000, enabled, retry });
  return { ...query, hosts: data?.hosts };
}

export function useWalls() {
  return useQuery({ queryKey: ['boards', 'walls'], queryFn: endpoints.walls.list, refetchInterval: poll, retry });
}

/** What a screen shows: its own, or a look at another one for whoever sets it up. */
export function useWallShow(preview: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ['boards', 'wall', preview],
    queryFn: () => (preview === null ? endpoints.wall.show() : endpoints.wall.preview(preview)),
    refetchInterval: 30_000,
    enabled,
    retry: false,
  });
}

export function useStatusPage() {
  return useQuery({ queryKey: ['boards', 'status'], queryFn: endpoints.statusPage.show, refetchInterval: 30_000, retry });
}

export function useStatusSetup() {
  return useQuery({ queryKey: ['boards', 'status-setup'], queryFn: endpoints.statusPage.setup, refetchInterval: poll, retry });
}

/** Change something, then show how things are now. */
export function useBoardAction<Args, Result>(run: (args: Args) => Promise<Result>) {
  const client = useQueryClient();
  return useMutation({ mutationFn: run, onSettled: () => client.invalidateQueries({ queryKey: ['boards'] }) });
}
