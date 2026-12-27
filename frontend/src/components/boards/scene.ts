import { createContext, useContext, useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { fillRef, pickHosts, type BoardHost, type Values } from '@/lib/boards';
import { toHostRows } from '@/lib/fleetModel';
import { selectServers, useTelemetryStore } from '@/store/telemetry';
import type { BoardVariable } from '@/types/boards';
import type { HistoryRange } from '@/types';

/** What every widget of a board needs to know. */
export interface Scene {
  range: HistoryRange;
  variables: BoardVariable[];
  values: Values;
  hosts: BoardHost[];
  /** False until the first hosts are in. */
  ready: boolean;
}

export const SceneContext = createContext<Scene | null>(null);

export function useScene(): Scene {
  const scene = useContext(SceneContext);
  if (!scene) throw new Error('A widget needs a board around it.');
  return scene;
}

export function useBoardHosts(): BoardHost[] {
  const servers = useTelemetryStore(useShallow(selectServers));
  return useMemo(() => {
    const keys = new Map(servers.map((s) => [s.spec.id, s.agentHostId ?? s.spec.id]));
    return toHostRows(servers).map((row) => ({ ...row, key: keys.get(row.id)! }));
  }, [servers]);
}

/** The hosts a widget is about, by what its options say. */
export function useHosts(refs: string[]): BoardHost[] {
  const { values, hosts } = useScene();
  return useMemo(() => pickHosts(refs, values, hosts), [refs, values, hosts]);
}

/** One host, or why there is none. */
export function useHost(ref: string): BoardHost | 'unset' | 'gone' {
  const { values, hosts } = useScene();
  const key = fillRef(ref, values);
  return !key ? 'unset' : (hosts.find((h) => h.key === key) ?? 'gone');
}
