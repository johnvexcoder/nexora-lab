import { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { useAuthStore } from '@/store/auth';
import type { ActionRequest, OperateHost, Operation } from '@/types/operate';

/** The live channel says when something changed; this is for when it is down. */
const REFRESH = 30_000;
const refused = (error: unknown) => error instanceof ApiError && (error.status === 401 || error.status === 403);
const poll = (query: { state: { error: unknown } }) => (refused(query.state.error) ? false : REFRESH);
const retry = (count: number, error: unknown) => !refused(error) && !(error instanceof ApiError && error.status === 404) && count < 1;

/** Whether this person may see what is done to hosts. Follows signing in and out. */
export function useCanOperate(): boolean {
  useAuthStore((s) => s.permissions);
  return useAuthStore((s) => s.has)('runbooks.view');
}

const none: OperateHost[] = [];

export function useOperateHosts() {
  const enabled = useCanOperate();
  const { data, ...query } = useQuery({ queryKey: ['operate', 'hosts'], queryFn: endpoints.operate.hosts, refetchInterval: poll, retry, enabled });
  const hosts = data?.hosts ?? none;
  const byId = useMemo(() => new Map(hosts.map((h) => [h.id, h])), [hosts]);
  return { ...query, hosts, byId, halted: data?.halted ?? null };
}

export function useServices(host: string, enabled: boolean) {
  return useQuery({ queryKey: ['operate', 'services', host], queryFn: () => endpoints.operate.services(host), refetchInterval: poll, retry, enabled });
}

export function useActionPreview(request: ActionRequest | null) {
  return useQuery({ queryKey: ['operate', 'preview', request], queryFn: () => endpoints.operate.preview(request!), enabled: request !== null, retry: false, gcTime: 0 });
}

function pages<Row>(key: unknown[], load: (params: URLSearchParams) => Promise<{ rows: Row[]; more: boolean }>, cursor: (row: Row) => number, params: Record<string, string | undefined>, size: number) {
  return {
    queryKey: ['operate', ...key, params, size],
    queryFn: ({ pageParam }: { pageParam: number }) => {
      const query = new URLSearchParams({ limit: String(size) });
      for (const [k, v] of Object.entries(params)) if (v) query.set(k, v);
      if (pageParam) query.set('before', String(pageParam));
      return load(query);
    },
    initialPageParam: 0,
    getNextPageParam: (last: { rows: Row[]; more: boolean }) => (last.more && last.rows.length > 0 ? cursor(last.rows.at(-1)!) : undefined),
    refetchInterval: poll,
    retry,
    placeholderData: keepPreviousData,
  };
}

export function useOperations(filter: { host?: string } = {}, size = 30) {
  const enabled = useCanOperate();
  return useInfiniteQuery({ ...pages(['operations'], (q) => endpoints.operate.operations(q).then((r) => ({ rows: r.operations, more: r.more })), (o) => o.createdAt, filter, size), enabled });
}

export function useRuns(filter: { runbook?: string } = {}, size = 30) {
  const enabled = useCanOperate();
  return useInfiniteQuery({ ...pages(['runs'], (q) => endpoints.operate.runs(q).then((r) => ({ rows: r.runs, more: r.more })), (r) => r.id, filter, size), enabled });
}

export function useTerminalLog(size = 20) {
  const enabled = useAuthStore((s) => s.has)('terminal.open');
  return useInfiniteQuery({ ...pages(['terminals'], (q) => endpoints.operate.terminals(q).then((r) => ({ rows: r.terminals, more: r.more })), (t) => t.startedAt, {}, size), enabled });
}

export function useRun(id: number) {
  return useQuery({ queryKey: ['operate', 'run', id], queryFn: () => endpoints.operate.run(id), refetchInterval: (q) => (q.state.data?.endedAt === null ? 5_000 : false), retry });
}

export function useRunbooks() {
  const enabled = useCanOperate();
  return useQuery({ queryKey: ['operate', 'runbooks'], queryFn: endpoints.operate.runbooks, refetchInterval: poll, retry, enabled });
}

export function useUpdates() {
  const enabled = useCanOperate();
  return useQuery({ queryKey: ['operate', 'updates'], queryFn: endpoints.operate.updates, refetchInterval: poll, retry, enabled });
}

export function useHostUpdates(host: string | null) {
  return useQuery({ queryKey: ['operate', 'updates', host], queryFn: () => endpoints.operate.hostUpdates(host!), enabled: host !== null, retry });
}

/** Change something, then show how things are now. */
export function useOperateAction<Args, Result>(run: (args: Args) => Promise<Result>) {
  const client = useQueryClient();
  return useMutation({ mutationFn: run, onSettled: () => client.invalidateQueries({ queryKey: ['operate'] }) });
}

/** An action and what it prints, followed until it has ended. */
export function useOperation(id: string): { operation: Operation | null; text: string; skipped: boolean; error: unknown } {
  const [state, setState] = useState<{ operation: Operation | null; text: string; skipped: boolean; error: unknown }>({ operation: null, text: '', skipped: false, error: null });

  useEffect(() => {
    let timer: number | undefined;
    let gone = false;
    let from = 0;
    let tries = 0;
    const ask = async () => {
      try {
        const { operation, output } = await endpoints.operate.operation(id, from);
        if (gone) return;
        from = output.next;
        tries = 0;
        // Once it falls behind there is a gap; what comes after it stands alone
        setState((s) => ({ operation, text: output.skipped ? output.text : s.text + output.text, skipped: s.skipped || output.skipped, error: null }));
        if (operation.status === 'running') timer = window.setTimeout(ask, 800);
      } catch (error) {
        if (gone) return;
        setState((s) => ({ ...s, error }));
        if (!refused(error) && !(error instanceof ApiError && error.status === 404) && tries++ < 30) timer = window.setTimeout(ask, 3_000);
      }
    };
    void ask();
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [id]);

  return state;
}
