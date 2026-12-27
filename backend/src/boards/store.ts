import crypto from 'node:crypto';
import { simulated } from '../alerts/store';
import { getDb } from '../db/database';
import { boardsChanged } from './changes';
import type { Board } from './model';

/** Boards as they are stored: each belongs to somebody, and may be shared with everyone. */

const MAX_PER_USER = 50;
const MAX_SHARED = 200;

export interface StoredBoard extends Board {
  id: string;
  /** Null once that person is gone, and for the ones that came with the demo. */
  ownerId: string | null;
  shared: boolean;
  /** Counts up with every change, so nobody overwrites what they haven't seen. */
  version: number;
  updatedBy: string;
  createdAt: number;
  updatedAt: number;
}

interface BoardRow {
  id: string;
  owner_id: string | null;
  shared: number;
  board: string;
  version: number;
  updated_by: string;
  created_at: number;
  updated_at: number;
}

const toBoard = (r: BoardRow): StoredBoard => ({
  ...(JSON.parse(r.board) as Board), id: r.id, ownerId: r.owner_id, shared: r.shared === 1, version: r.version, updatedBy: r.updated_by, createdAt: r.created_at, updatedAt: r.updated_at,
});

/** Only what is on it. */
export function boardOf(b: StoredBoard): Board {
  const { name, description, range, variables, widgets } = b;
  return { name, description, range, variables, widgets };
}

/** What a person can open: their own, and what is shared. */
export function listBoards(userId: string): StoredBoard[] {
  return (getDb().prepare('SELECT * FROM boards WHERE simulated = ? AND (shared = 1 OR owner_id = ?) ORDER BY name COLLATE NOCASE').all(simulated(), userId) as BoardRow[]).map(toBoard);
}

export function sharedBoards(): StoredBoard[] {
  return (getDb().prepare('SELECT * FROM boards WHERE simulated = ? AND shared = 1 ORDER BY name COLLATE NOCASE').all(simulated()) as BoardRow[]).map(toBoard);
}

export function getBoard(id: string): StoredBoard | null {
  const row = getDb().prepare('SELECT * FROM boards WHERE id = ? AND simulated = ?').get(id, simulated()) as BoardRow | undefined;
  return row ? toBoard(row) : null;
}

export function insertBoard(b: { id?: string; board: Board; ownerId: string | null; shared: boolean; by: string; at?: number }): StoredBoard {
  const id = b.id ?? crypto.randomUUID();
  const at = b.at ?? Date.now();
  getDb()
    .prepare('INSERT OR REPLACE INTO boards (id, owner_id, shared, name, board, version, updated_by, created_at, updated_at, simulated) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)')
    .run(id, b.ownerId, b.shared ? 1 : 0, b.board.name, JSON.stringify(b.board), b.by, at, at, simulated());
  boardsChanged();
  return getBoard(id)!;
}

/** Why somebody can't have another one, or null. */
export function tooMany(userId: string, shared: boolean): string | null {
  const count = (where: string, ...args: unknown[]) => (getDb().prepare(`SELECT COUNT(*) AS n FROM boards WHERE simulated = ? AND ${where}`).get(simulated(), ...args) as { n: number }).n;
  if (shared) return count('shared = 1') >= MAX_SHARED ? 'There are too many shared dashboards. Delete one first.' : null;
  return count('owner_id = ? AND shared = 0', userId) >= MAX_PER_USER ? `You have ${MAX_PER_USER} dashboards already. Delete one first.` : null;
}

/** Null when somebody else has saved another version since. */
export function updateBoard(id: string, version: number, board: Board, by: string, now = Date.now()): StoredBoard | null {
  const { changes } = getDb()
    .prepare('UPDATE boards SET name = ?, board = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ? AND version = ? AND simulated = ?')
    .run(board.name, JSON.stringify(board), by, now, id, version, simulated());
  if (changes === 0) return null;
  boardsChanged();
  return getBoard(id);
}

/** Shared ones keep who made them, so that they can be taken back. */
export function shareBoard(id: string, shared: boolean, ownerId: string | null): void {
  getDb().prepare('UPDATE boards SET shared = ?, owner_id = ? WHERE id = ? AND simulated = ?').run(shared ? 1 : 0, ownerId, id, simulated());
  boardsChanged();
}

export function deleteBoard(id: string): void {
  getDb().prepare('DELETE FROM boards WHERE id = ? AND simulated = ?').run(id, simulated());
  boardsChanged();
}

/** Somebody leaves: what they kept to themselves goes, what they shared stays. */
export function releaseBoards(userId: string): void {
  getDb().prepare('DELETE FROM boards WHERE owner_id = ? AND shared = 0').run(userId);
  getDb().prepare('UPDATE boards SET owner_id = NULL WHERE owner_id = ?').run(userId);
  boardsChanged();
}

/** Put back the shared boards of a configuration snapshot, in place of the current ones. */
export function replaceSharedBoards(boards: StoredBoard[]): void {
  getDb().transaction(() => {
    const versions = new Map(sharedBoards().map((b) => [b.id, b.version]));
    getDb().prepare('DELETE FROM boards WHERE shared = 1 AND simulated = ?').run(simulated());
    for (const b of boards) {
      insertBoard({ id: b.id, board: boardOf(b), ownerId: b.ownerId, shared: true, by: b.updatedBy, at: b.createdAt });
      // Somebody may be editing the version that was there
      getDb().prepare('UPDATE boards SET version = ?, updated_at = ? WHERE id = ?').run(Math.max(b.version, versions.get(b.id) ?? 0) + 1, Date.now(), b.id);
    }
  })();
}
