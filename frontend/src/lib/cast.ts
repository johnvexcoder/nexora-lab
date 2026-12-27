/** Terminal recordings, as the Core keeps them (asciicast v2). */

export type CastEvent = { at: number } & ({ kind: 'output'; text: string } | { kind: 'size'; cols: number; rows: number });

export interface Cast {
  cols: number;
  rows: number;
  events: CastEvent[];
  /** Seconds, after long pauses were shortened. */
  duration: number;
}

const between = (n: number, low: number, high: number) => Math.min(high, Math.max(low, Math.round(n)));

/** Sizes come from a file, so they are kept within what a terminal can have. */
export const cleanSize = (cols: number, rows: number) => ({ cols: Number.isFinite(cols) ? between(cols, 20, 500) : 80, rows: Number.isFinite(rows) ? between(rows, 5, 200) : 24 });

/** Reads a recording. Nobody wants to watch a prompt for ten minutes, so pauses are at most `pause` seconds long. */
export function parseCast(source: string, pause = 2): Cast | null {
  const lines = source.split('\n');
  let head: { version?: unknown; width?: unknown; height?: unknown };
  try {
    head = JSON.parse(lines[0]) as typeof head;
  } catch {
    return null;
  }
  if (head?.version !== 2) return null;
  const events: CastEvent[] = [];
  let before = 0;
  let at = 0;
  for (const line of lines.slice(1)) {
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      // The last line is cut when Nexora stopped in the middle of it
      continue;
    }
    if (!Array.isArray(entry)) continue;
    const [time, kind, data] = entry as unknown[];
    if (typeof time !== 'number' || typeof data !== 'string') continue;
    at += Math.min(pause, Math.max(0, time - before));
    before = Math.max(before, time);
    if (kind === 'o') events.push({ at, kind: 'output', text: data });
    else if (kind === 'r') {
      const [cols, rows] = data.split('x').map(Number);
      events.push({ at, kind: 'size', ...cleanSize(cols, rows) });
    }
  }
  return { ...cleanSize(Number(head.width), Number(head.height)), events, duration: at };
}
