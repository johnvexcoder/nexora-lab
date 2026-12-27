import crypto from 'node:crypto';
import { getDb } from '../db/database';

/** Named searches, shared by everyone who can view logs. */

const MAX_SAVED = 200;

export interface SavedQuery {
  id: string;
  name: string;
  query: string;
  createdBy: string;
  createdAt: number;
}

export function savedQueries(): SavedQuery[] {
  return getDb().prepare('SELECT id, name, query, created_by AS createdBy, created_at AS createdAt FROM log_queries ORDER BY name COLLATE NOCASE').all() as SavedQuery[];
}

/** Returns null once there are too many. */
export function saveQuery(name: string, query: string, username: string): SavedQuery | null {
  const { n } = getDb().prepare('SELECT COUNT(*) AS n FROM log_queries').get() as { n: number };
  if (n >= MAX_SAVED) return null;
  const saved: SavedQuery = { id: crypto.randomUUID(), name, query, createdBy: username, createdAt: Date.now() };
  getDb().prepare('INSERT INTO log_queries (id, name, query, created_by, created_at) VALUES (@id, @name, @query, @createdBy, @createdAt)').run(saved);
  return saved;
}

export function deleteSavedQuery(id: string): void {
  getDb().prepare('DELETE FROM log_queries WHERE id = ?').run(id);
}
