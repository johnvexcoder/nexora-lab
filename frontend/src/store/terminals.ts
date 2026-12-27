import { create } from 'zustand';

/** Which terminals are open. The shells themselves live in components/terminal/session.ts. */

export interface TerminalTab {
  id: string;
  /** Host key. */
  host: string;
  hostName: string;
  /** Empty for a shell on the host itself. */
  container: string;
  status: 'opening' | 'open' | 'closed';
  login: string;
  recording: boolean;
  /** Why it was closed. */
  message: string;
}

export type TerminalTarget = Pick<TerminalTab, 'host' | 'hostName' | 'container'>;

interface TerminalState {
  tabs: TerminalTab[];
  active: string | null;
  /** Asked for elsewhere in the dashboard; the terminal page opens it. */
  wanted: TerminalTarget | null;

  want: (target: TerminalTarget | null) => void;
  add: (tab: TerminalTab) => void;
  change: (id: string, changes: Partial<TerminalTab>) => void;
  remove: (id: string) => void;
  show: (id: string | null) => void;
}

export const useTerminalStore = create<TerminalState>((set) => ({
  tabs: [],
  active: null,
  wanted: null,

  want: (wanted) => set({ wanted }),
  add: (tab) => set((s) => ({ tabs: [...s.tabs, tab], active: tab.id })),
  change: (id, changes) => set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...changes } : t)) })),
  remove: (id) =>
    set((s) => {
      const at = s.tabs.findIndex((t) => t.id === id);
      const tabs = s.tabs.filter((t) => t.id !== id);
      return { tabs, active: s.active === id ? (tabs[Math.min(at, tabs.length - 1)]?.id ?? null) : s.active };
    }),
  show: (active) => set({ active }),
}));
