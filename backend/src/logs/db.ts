import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from '../config';

/**
 * Collected logs live in their own database file. They outgrow everything
 * else quickly and can be read again from the hosts, so they don't belong in
 * the backups of homelab.db.
 */

let db: Database.Database | null = null;

export function logDb(): Database.Database {
  if (db) return db;
  db = new Database(path.join(config.dataDir, 'logs.db'));
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('cache_size = -16000');
  // Like LIKE '%text%', but ignores case in every alphabet; expects lower case
  db.function('contains_text', { deterministic: true }, (msg, text) => (String(msg).toLowerCase().includes(String(text)) ? 1 : 0));
  db.exec(`
    -- Where lines come from. host is the agent's host id (the server id in demo mode)
    CREATE TABLE IF NOT EXISTS log_streams (
      id INTEGER PRIMARY KEY,
      host TEXT NOT NULL,
      source TEXT NOT NULL,
      unit TEXT NOT NULL DEFAULT '',
      container TEXT NOT NULL DEFAULT '',
      image TEXT NOT NULL DEFAULT '',
      project TEXT NOT NULL DEFAULT '',
      service TEXT NOT NULL DEFAULT '',
      simulated INTEGER NOT NULL DEFAULT 0,
      last_ts INTEGER NOT NULL DEFAULT 0,
      UNIQUE (host, source, unit, container)
    );

    -- id is the line's time in microseconds, moved past any line already
    -- there: it orders lines, pages through them and spots repeats at once.
    CREATE TABLE IF NOT EXISTS logs (
      id INTEGER PRIMARY KEY,
      stream INTEGER NOT NULL,
      level INTEGER NOT NULL,
      msg TEXT NOT NULL
    );

    -- Lines per minute. Answers "how many" without reading lines, and tells
    -- a search which minutes are worth reading.
    CREATE TABLE IF NOT EXISTS log_counts (
      minute INTEGER NOT NULL,
      stream INTEGER NOT NULL,
      level INTEGER NOT NULL,
      n INTEGER NOT NULL,
      PRIMARY KEY (minute, stream, level)
    ) WITHOUT ROWID;

    -- What each host last said about its log sources
    CREATE TABLE IF NOT EXISTS log_hosts (
      host TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT '{}',
      seen_at INTEGER NOT NULL
    );

    -- Lines VictoriaLogs may not have on disk yet. sent: when it took them, in
    -- milliseconds; NULL for lines still to be sent
    CREATE TABLE IF NOT EXISTS log_outbox (id INTEGER PRIMARY KEY, sent INTEGER);

    CREATE TABLE IF NOT EXISTS log_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  return db;
}

export function getMeta(key: string): string | null {
  return (logDb().prepare('SELECT value FROM log_meta WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null;
}

export function setMeta(key: string, value: string): void {
  logDb().prepare('INSERT INTO log_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

/** For tests and shutdown. */
export function closeLogDb(): void {
  db?.close();
  db = null;
}
