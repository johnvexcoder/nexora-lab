import type { StoredLine } from './store';

/** New lines on their way to live tails. */

type Listener = (lines: StoredLine[]) => void;
const listeners = new Set<Listener>();

export function onLines(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function broadcastLines(lines: StoredLine[]): void {
  if (lines.length === 0) return;
  for (const listener of listeners) {
    try {
      listener(lines);
    } catch (err) {
      console.error('[logs] live tail listener failed:', err);
    }
  }
}
