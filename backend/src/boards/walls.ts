import crypto from 'node:crypto';
import type { Request } from 'express';
import { z } from 'zod';
import { hostsOf } from '../alerts/model';
import { simulated } from '../alerts/store';
import { getDb } from '../db/database';
import type { MetricsProvider } from '../providers/types';
import { createSessionToken, sha256 } from '../security/crypto';
import { getBoolSetting } from '../security/settings';
import { boardsChanged } from './changes';
import { settle, type Board } from './model';
import { boardOf, getBoard } from './store';

/**
 * Wallboards: shared boards that take turns on a screen nobody signs in to.
 * A screen holds the token of its wall. That lets it read what the boards on
 * it show and nothing else; it is not a person and never becomes one.
 */

export const WALL_COOKIE = 'nexora_wall';
const MAX_WALLS = 50;

export const wallSchema = z
  .object({
    name: z.string().trim().min(1, 'give it a name').max(80),
    boards: z.array(z.string().min(1).max(64)).min(1, 'pick at least one dashboard').max(20).transform((v) => [...new Set(v)]),
    /** How long each board stays. */
    seconds: z.number().int().min(5).max(3_600).default(30),
    theme: z.enum(['dark', 'light']).default('dark'),
  })
  .strict();
export type WallInput = z.output<typeof wallSchema>;

export interface Wall extends WallInput {
  id: string;
  createdBy: string;
  createdAt: number;
  /** When a screen last asked for it. */
  seenAt: number | null;
}

interface WallRow {
  id: string;
  wall: string;
  created_by: string;
  created_at: number;
  seen_at: number | null;
}

const toWall = (r: WallRow): Wall => ({ ...(JSON.parse(r.wall) as WallInput), id: r.id, createdBy: r.created_by, createdAt: r.created_at, seenAt: r.seen_at });

export function listWalls(): Wall[] {
  return (getDb().prepare('SELECT * FROM walls WHERE simulated = ? ORDER BY created_at').all(simulated()) as WallRow[]).map(toWall);
}

export function getWall(id: string): Wall | null {
  const row = getDb().prepare('SELECT * FROM walls WHERE id = ? AND simulated = ?').get(id, simulated()) as WallRow | undefined;
  return row ? toWall(row) : null;
}

/** The token is in the answer and nowhere else. Null once there are too many. */
export function createWall(input: WallInput, by: string, now = Date.now()): { wall: Wall; token: string } | null {
  if (listWalls().length >= MAX_WALLS) return null;
  const id = crypto.randomUUID();
  const token = createSessionToken();
  getDb().prepare('INSERT INTO walls (id, token_hash, wall, created_by, created_at, simulated) VALUES (?, ?, ?, ?, ?, ?)').run(id, sha256(token), JSON.stringify(input), by, now, simulated());
  return { wall: getWall(id)!, token };
}

export function updateWall(id: string, input: WallInput): Wall | null {
  getDb().prepare('UPDATE walls SET wall = ? WHERE id = ? AND simulated = ?').run(JSON.stringify(input), id, simulated());
  boardsChanged();
  return getWall(id);
}

/** A new link. Screens with the old one go dark. */
export function renewToken(id: string): string {
  const token = createSessionToken();
  getDb().prepare('UPDATE walls SET token_hash = ?, seen_at = NULL WHERE id = ? AND simulated = ?').run(sha256(token), id, simulated());
  boardsChanged();
  return token;
}

export function deleteWall(id: string): void {
  getDb().prepare('DELETE FROM walls WHERE id = ? AND simulated = ?').run(id, simulated());
  boardsChanged();
}

export function noteSeen(id: string, now = Date.now()): void {
  getDb().prepare('UPDATE walls SET seen_at = ? WHERE id = ?').run(now, id);
}

/** What a screen shows: every board that still is there and still shared, with its variables filled in. */
export function boardsOn(wall: Wall, provider: MetricsProvider): Array<Board & { id: string }> {
  const names = new Map(hostsOf(provider).map((h) => [h.key, h.name]));
  return wall.boards.flatMap((id) => {
    const stored = getBoard(id);
    if (!stored?.shared) return [];
    return [{ ...settle(boardOf(stored), (key) => names.get(key)), id }];
  });
}

/* ── Screens ────────────────────────────────────────────────────────── */

export function wallByToken(token: string): Wall | null {
  // An emergency lock closes the screens as well
  if (token.length < 32 || token.length > 200 || getBoolSetting('security.emergencyLock')) return null;
  const row = getDb().prepare('SELECT * FROM walls WHERE token_hash = ? AND simulated = ?').get(sha256(token), simulated()) as WallRow | undefined;
  return row ? toWall(row) : null;
}

const cookieIn = (header: string | undefined) => new RegExp(`(?:^|;\\s*)${WALL_COOKIE}=([\\w-]+)`).exec(header ?? '')?.[1];

export function wallByCookie(header: string | undefined): Wall | null {
  const token = cookieIn(header);
  return token ? wallByToken(token) : null;
}

/** What a screen may read, by what is on its boards. */
export type WallScope = 'hosts' | 'containers' | 'network' | 'incidents' | 'logs';

export function scopesOf(boards: Board[]): Set<WallScope> {
  const scopes = new Set<WallScope>(['hosts']);
  for (const w of boards.flatMap((b) => b.widgets)) {
    if (w.type === 'topology') scopes.add('network');
    if (w.type === 'alerts' || (w.type === 'stat' && w.options.show === 'incidents')) scopes.add('incidents');
    if (w.type === 'logs') scopes.add('logs');
    if (w.type === 'container' || w.type === 'links' || (w.type === 'stat' && w.options.show === 'containers')) scopes.add('containers');
  }
  return scopes;
}

const SCOPE_OF: Array<[path: string, scope: WallScope]> = [
  ['/api/servers', 'hosts'],
  ['/api/metrics/catalog', 'hosts'],
  ['/api/metrics/query', 'hosts'],
  ['/api/boards/places', 'containers'],
  ['/api/network', 'network'],
  ['/api/alerts/incidents', 'incidents'],
  ['/api/logs/search', 'logs'],
];

/** Whether a request comes from a screen that may make it. */
export function wallMayRead(req: Request, provider: MetricsProvider): boolean {
  if (req.method !== 'GET') return false;
  const scope = SCOPE_OF.find(([path]) => path === `${req.baseUrl}${req.path}`.replace(/\/$/, ''))?.[1];
  const wall = scope && wallByCookie(req.headers.cookie);
  if (!wall) return false;
  const boards = boardsOn(wall, provider);
  if (!scopesOf(boards).has(scope)) return false;
  // Only the searches that are on the wall, or its link would open every log
  return scope !== 'logs' || boards.some((b) => b.widgets.some((w) => w.type === 'logs' && w.options.query === (req.query.q ?? '')));
}
