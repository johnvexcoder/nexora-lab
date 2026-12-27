import { useCallback, useEffect, useMemo, useReducer } from 'react';
import type { Board, BoardDetail } from '@/types/boards';

/**
 * A board while somebody works on it. Nothing reaches the Core before "Save";
 * until then the draft lives in this tab, and survives a reload.
 */

interface Draft {
  /** The version it started from. */
  version: number;
  board: Board;
  past: Board[];
  /** What the last change was about: typing one title is one step to undo. */
  about: string | null;
}

type Action = { do: 'change'; board: Board; about: string | null } | { do: 'undo' } | { do: 'reset'; draft: Draft | null };

const STEPS = 100;
const keyOf = (id: string) => `nexora-board-${id}`;

function reduce(draft: Draft | null, action: Action): Draft | null {
  if (action.do === 'reset') return action.draft;
  if (!draft) return null;
  if (action.do === 'undo') return draft.past.length === 0 ? draft : { ...draft, board: draft.past.at(-1)!, past: draft.past.slice(0, -1), about: null };
  if (action.board === draft.board) return draft;
  const same = action.about !== null && action.about === draft.about;
  return { ...draft, board: action.board, past: same ? draft.past : [...draft.past.slice(-STEPS + 1), draft.board], about: action.about };
}

function load(id: string): Draft | null {
  try {
    const kept = JSON.parse(sessionStorage.getItem(keyOf(id)) ?? 'null') as { version: number; board: Board } | null;
    return kept && Array.isArray(kept.board?.widgets) ? { ...kept, past: [], about: null } : null;
  } catch {
    return null;
  }
}

/** Whether something is left from before that was not saved. */
export const hasDraft = (id: string): boolean => load(id) !== null;
export const dropDraft = (id: string): void => sessionStorage.removeItem(keyOf(id));

export function useDraft(id: string, saved: BoardDetail | undefined, editing: boolean) {
  const [draft, dispatch] = useReducer(reduce, null);

  // Start with what is saved, or go on where somebody left off
  if (editing && saved && draft === null) dispatch({ do: 'reset', draft: load(id) ?? { version: saved.version, board: saved.board, past: [], about: null } });
  if (!editing && draft !== null) dispatch({ do: 'reset', draft: null });

  const dirty = useMemo(() => Boolean(draft && saved && JSON.stringify(draft.board) !== JSON.stringify(saved.board)), [draft, saved]);

  useEffect(() => {
    if (!draft) return;
    if (!dirty) return dropDraft(id);
    try {
      sessionStorage.setItem(keyOf(id), JSON.stringify({ version: draft.version, board: draft.board }));
    } catch {
      /* storage is full or off: then a reload loses it */
    }
  }, [draft, dirty, id]);

  return {
    board: draft?.board ?? null,
    version: draft?.version ?? 0,
    dirty,
    canUndo: (draft?.past.length ?? 0) > 0,
    change: useCallback((board: Board, about: string | null = null) => dispatch({ do: 'change', board, about }), []),
    undo: useCallback(() => dispatch({ do: 'undo' }), []),
    /** Go on from another version: after saving, or with what somebody else saved. */
    restart: useCallback((from: BoardDetail) => dispatch({ do: 'reset', draft: { version: from.version, board: from.board, past: [], about: null } }), []),
  };
}
