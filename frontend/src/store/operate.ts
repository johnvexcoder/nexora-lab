import { create } from 'zustand';
import type { ActionRequest } from '@/types/operate';

/** The one place where actions are confirmed and followed, wherever they were asked for. */
interface OperateState {
  /** Waits for a yes. */
  asking: ActionRequest | null;
  /** The action whose output is shown. */
  watching: string | null;
  /** Started here and closed since: say so when they end. */
  following: string[];

  ask: (request: ActionRequest) => void;
  watch: (id: string) => void;
  /** Close the dialog. An action that still runs is followed. */
  leave: (running?: string) => void;
  drop: (id: string) => void;
}

export const useOperateStore = create<OperateState>((set) => ({
  asking: null,
  watching: null,
  following: [],

  ask: (asking) => set({ asking, watching: null }),
  watch: (id) => set((s) => ({ watching: id, asking: null, following: s.following.filter((x) => x !== id) })),
  leave: (running) => set((s) => ({ asking: null, watching: null, following: running && !s.following.includes(running) ? [...s.following, running] : s.following })),
  drop: (id) => set((s) => ({ following: s.following.filter((x) => x !== id) })),
}));
