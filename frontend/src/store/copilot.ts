import { create } from 'zustand';
import { ApiError } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { queryClient } from '@/api/queryClient';
import { withEvent } from '@/lib/copilot';
import type { ChatEvent, ChatMessage, ChatStop, PageContext } from '@/types/ai';

/** The conversation at the side of every page. It goes on while one moves around. */
interface CopilotStore {
  open: boolean;
  chat: string | null;
  messages: ChatMessage[];
  /** An answer is coming in. */
  busy: boolean;
  /** Why there is no answer, or none that is complete. */
  problem: string | null;
  stop: ChatStop | null;
  /** The last question has no answer, or half of one. */
  unanswered: boolean;
  /** Put here by a button somewhere, to be looked at and sent. */
  draft: string;

  show: (draft?: string) => void;
  hide: () => void;
  toggle: () => void;
  setDraft: (draft: string) => void;
  /** Without text: answer the last question again. */
  ask: (text?: string, page?: PageContext) => Promise<void>;
  halt: () => void;
  startNew: () => void;
  resume: (id: string) => Promise<void>;
  /** Somebody else is signed in now. */
  forget: () => void;
}

const FRESH = { chat: null, messages: [] as ChatMessage[], problem: null, stop: null, unanswered: false };

let asking: AbortController | null = null;

/** Whatever was still being looked up when it ended will not come any more. */
const settled = (messages: ChatMessage[]): ChatMessage[] =>
  messages.map((m) => (m.role === 'assistant' && m.parts.some((p) => p.type === 'tool' && p.running) ? { ...m, parts: m.parts.map((p) => (p.type === 'tool' && p.running ? { ...p, running: false, error: true } : p)) } : m));

export const useCopilotStore = create<CopilotStore>((set, get) => ({
  open: false,
  busy: false,
  draft: '',
  ...FRESH,

  show: (draft) => set({ open: true, ...(draft !== undefined && { draft }) }),
  hide: () => set({ open: false }),
  toggle: () => set((s) => ({ open: !s.open })),
  setDraft: (draft) => set({ draft }),

  ask: async (text, page) => {
    if (get().busy) return;
    const control = new AbortController();
    asking = control;
    const mine = () => asking === control;
    set((s) => ({ busy: true, problem: null, stop: null, unanswered: false, messages: text ? [...s.messages, { role: 'user', text }] : s.messages.slice(0, s.messages.map((m) => m.role).lastIndexOf('user') + 1) }));
    const answer = (e: ChatEvent) =>
      set((s) => {
        const last = s.messages.at(-1);
        const before = last?.role === 'assistant' ? s.messages.slice(0, -1) : s.messages;
        return { messages: [...before, { role: 'assistant', parts: withEvent(last?.role === 'assistant' ? last.parts : [], e) }] };
      });
    let ended = false;
    try {
      const { chat } = get();
      for await (const e of endpoints.ai.ask({ ...(chat && { chat }), ...(text && { text }), ...(page && { page }), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }, control.signal)) {
        if (!mine()) return;
        if (e.type === 'chat') set({ chat: e.id });
        else if (e.type === 'done') {
          ended = true;
          set({ stop: e.stop });
        } else if (e.type === 'error') {
          ended = true;
          set({ problem: e.message, unanswered: true });
        } else answer(e);
      }
      if (!ended && mine()) set({ problem: 'The connection broke off before the answer was complete.', unanswered: true });
    } catch (err) {
      if (!mine()) return;
      if (control.signal.aborted) set({ unanswered: true });
      else set({ problem: err instanceof ApiError ? (err.detail ?? 'That did not work. Try again.') : 'Nexora can not be reached right now.', unanswered: true });
    } finally {
      if (mine()) {
        asking = null;
        set((s) => ({ busy: false, messages: settled(s.messages) }));
        void queryClient.invalidateQueries({ queryKey: ['ai'] });
      }
    }
  },

  halt: () => asking?.abort(),

  startNew: () => {
    asking?.abort();
    asking = null;
    set({ ...FRESH, busy: false });
  },

  resume: async (id) => {
    get().startNew();
    const { messages, unanswered } = await endpoints.ai.chat(id);
    set({ ...FRESH, chat: id, messages, unanswered });
  },

  forget: () => {
    get().startNew();
    set({ open: false, draft: '' });
  },
}));
