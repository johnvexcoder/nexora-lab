import { useMemo, type ReactNode } from 'react';
import type { Values } from '@/lib/boards';
import { useTelemetryStore } from '@/store/telemetry';
import type { BoardVariable } from '@/types/boards';
import type { HistoryRange } from '@/types';
import { SceneContext, useBoardHosts, type Scene } from './scene';

const NONE: Values = {};

/** Gives the widgets below it their hosts, the time and what is picked. */
export function SceneProvider({ range, variables, values = NONE, children }: { range: HistoryRange; variables: BoardVariable[]; values?: Values; children: ReactNode }) {
  const hosts = useBoardHosts();
  const ready = useTelemetryStore((s) => Object.keys(s.servers).length > 0);
  const scene = useMemo<Scene>(() => ({ range, variables, values, hosts, ready }), [range, variables, values, hosts, ready]);
  return <SceneContext.Provider value={scene}>{children}</SceneContext.Provider>;
}
