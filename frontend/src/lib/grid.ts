import type { Box } from '@/types/boards';

/**
 * How widgets lie on a board. Pure functions: a drag is worked out anew from
 * the layout it started with, so it ends the same however the pointer got there.
 */

export const COLUMNS = 12;
export const ROW = 56;
export const GAP = 12;

const crossesX = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w;
const middle = (b: Box) => b.y + b.h / 2;
const byPlace = (a: Box, b: Box) => a.y - b.y || a.x - b.x;
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** Put down one after the other, each right below what is in its columns. */
function stack<T extends Box>(order: T[]): T[] {
  const placed: T[] = [];
  for (const item of order) {
    const y = placed.reduce((low, p) => (crossesX(p, item) ? Math.max(low, p.y + p.h) : low), 0);
    placed.push(item.y === y ? item : { ...item, y });
  }
  return placed;
}

/** In the order they were given, so that React keeps them apart from their place. */
const inOrderOf = <T extends Box>(items: T[], placed: T[]): T[] => {
  const byId = new Map(placed.map((p) => [p.id, p]));
  return items.map((i) => byId.get(i.id)!);
};

/** No gaps from top to bottom, and nothing on top of something else. */
export const tidy = <T extends Box>(items: T[]): T[] => inOrderOf(items, stack([...items].sort(byPlace)));

/** Drop an item somewhere else. What it lands on makes room. */
export function moveTo<T extends Box>(items: T[], id: string, to: { x: number; y: number }): T[] {
  const from = items.find((i) => i.id === id);
  if (!from) return items;
  const item = { ...from, x: clamp(Math.round(to.x), 0, COLUMNS - from.w), y: Math.max(0, Math.round(to.y)) };
  const others = items.filter((i) => i.id !== id).sort(byPlace);
  const goesUnder = (other: T) => {
    if (!crossesX(item, other)) return false;
    // Coming from above it has to get halfway past; from elsewhere it stays on top until then
    const wasAbove = crossesX(from, other) && from.y < other.y;
    return wasAbove ? item.y + item.h > middle(other) : item.y >= middle(other);
  };
  // Below the last thing it goes under, or where it belongs by its height
  const last = others.reduce((found, other, i) => (goesUnder(other) ? i : found), -1);
  const firstOver = others.findIndex((o) => crossesX(item, o) && !goesUnder(o));
  const at = last !== -1 ? last + 1 : firstOver !== -1 ? firstOver : others.findIndex((o) => o.y > item.y);
  return inOrderOf(items, stack([...others.slice(0, at === -1 ? undefined : at), item, ...(at === -1 ? [] : others.slice(at))]));
}

/** Give an item another size. It stays where it is and pushes away what it grows into. */
export function resizeTo<T extends Box>(items: T[], id: string, size: { w: number; h: number }, min = { w: 1, h: 1 }): T[] {
  const from = items.find((i) => i.id === id);
  if (!from) return items;
  const item = { ...from, w: clamp(Math.round(size.w), Math.min(min.w, COLUMNS - from.x), COLUMNS - from.x), h: clamp(Math.round(size.h), min.h, 40) };
  const order = [...items].sort(byPlace);
  // What it rests on, and what that rests on
  const under = [from];
  for (const other of order.slice(0, order.indexOf(from)).reverse()) if (under.some((u) => crossesX(u, other))) under.unshift(other);
  const base = under.slice(0, -1);
  return inOrderOf(items, stack([...base, item, ...order.filter((o) => o !== from && !base.includes(o))]));
}

const DIRECTIONS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as const;
export type Arrow = keyof typeof DIRECTIONS;
export const isArrow = (key: string): key is Arrow => key in DIRECTIONS;

const places = (items: Box[]) => items.map((i) => `${i.x},${i.y}`).join();

/** One step with the keyboard. Up and down go on until something changes place. */
export function nudge<T extends Box>(items: T[], id: string, arrow: Arrow): T[] {
  const item = items.find((i) => i.id === id);
  if (!item) return items;
  const [dx, dy] = DIRECTIONS[arrow];
  for (let n = 1; n <= (dy === 0 ? 1 : heightOf(items) + 1); n++) {
    const next = moveTo(items, id, { x: item.x + dx, y: item.y + dy * n });
    if (places(next) !== places(items)) return next;
  }
  return items;
}

export const grow = (item: Box, arrow: Arrow): { w: number; h: number } => ({ w: item.w + DIRECTIONS[arrow][0], h: item.h + DIRECTIONS[arrow][1] });

/** A free place for something new: the first gap it fits in, or a new row. */
export function findRoom(items: Box[], size: { w: number; h: number }): { x: number; y: number } {
  const bottom = heightOf(items);
  for (let y = 0; y < bottom; y++) {
    for (let x = 0; x + size.w <= COLUMNS; x++) {
      const box = { id: '', x, y, ...size };
      const free = items.every((i) => !crossesX(i, box) || i.y >= y + size.h || i.y + i.h <= y);
      // Only where it would stay: it falls up otherwise
      if (free && (y === 0 || items.some((i) => crossesX(i, box) && i.y + i.h === y))) return { x, y };
    }
  }
  return { x: 0, y: bottom };
}

/** Rows it takes. */
export const heightOf = (items: Box[]): number => items.reduce((n, i) => Math.max(n, i.y + i.h), 0);

/**
 * For narrow screens: two columns, in the order one reads them. Things are
 * half as wide as the screen or fill it, and nothing stands next to a hole.
 */
export function twoColumns<T extends Box>(items: T[], isHalf: (item: T) => boolean): T[] {
  const placed: T[] = [];
  const height = [0, 0];
  const fillHole = () => {
    const last = placed.at(-1);
    if (last?.w === 1 && height[0] !== height[1] && last.y === Math.min(...height)) {
      placed[placed.length - 1] = { ...last, x: 0, w: 2 };
      height.fill(last.y + last.h);
    }
  };
  for (const item of [...items].sort(byPlace)) {
    if (isHalf(item)) {
      const x = height[1] < height[0] ? 1 : 0;
      placed.push({ ...item, x, w: 1, y: height[x] });
      height[x] += item.h;
    } else {
      fillHole();
      const y = Math.max(...height);
      placed.push({ ...item, x: 0, w: 2, y });
      height.fill(y + item.h);
    }
  }
  fillHole();
  return inOrderOf(items, placed);
}
