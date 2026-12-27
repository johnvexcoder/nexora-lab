import crypto from 'node:crypto';
import { listRules, simulated } from '../alerts/store';
import { config } from '../config';
import { getDb } from '../db/database';
import { getSetting, setSetting } from '../security/settings';
import { bookSchema, type Book } from './book';

/** Runbooks as they are stored, and the ones a new installation starts with. */

const MAX_BOOKS = 200;

export interface Runbook extends Book {
  id: string;
  /** Whether its schedule and its alerts start it. */
  enabled: boolean;
  updatedBy: string;
  createdAt: number;
  updatedAt: number;
  /** When a trigger last started it, or when it was switched on. */
  triggeredAt: number | null;
}

interface BookRow {
  id: string;
  enabled: number;
  book: string;
  updated_by: string;
  created_at: number;
  updated_at: number;
  triggered_at: number | null;
}

const toBook = (r: BookRow): Runbook => ({
  ...(JSON.parse(r.book) as Book), id: r.id, enabled: r.enabled === 1, updatedBy: r.updated_by, createdAt: r.created_at, updatedAt: r.updated_at, triggeredAt: r.triggered_at,
});

export function listBooks(): Runbook[] {
  return (getDb().prepare('SELECT * FROM runbooks WHERE simulated = ? ORDER BY created_at, name').all(simulated()) as BookRow[]).map(toBook);
}

export function getBook(id: string): Runbook | null {
  const row = getDb().prepare('SELECT * FROM runbooks WHERE id = ? AND simulated = ?').get(id, simulated()) as BookRow | undefined;
  return row ? toBook(row) : null;
}

function insert(id: string, book: Book, enabled: boolean, by: string, now: number): void {
  getDb()
    .prepare('INSERT OR IGNORE INTO runbooks (id, name, enabled, book, updated_by, created_at, updated_at, triggered_at, simulated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, book.name, enabled ? 1 : 0, JSON.stringify(book), by, now, now, enabled ? now : null, simulated());
}

/** Returns null once there are too many. */
export function createBook(book: Book, by: string, now = Date.now()): Runbook | null {
  const { n } = getDb().prepare('SELECT COUNT(*) AS n FROM runbooks WHERE simulated = ?').get(simulated()) as { n: number };
  if (n >= MAX_BOOKS) return null;
  const id = crypto.randomUUID();
  insert(id, book, false, by, now);
  return getBook(id);
}

export function updateBook(id: string, book: Book, by: string, now = Date.now()): Runbook | null {
  // Another schedule starts counting from now
  getDb().prepare('UPDATE runbooks SET name = ?, book = ?, updated_by = ?, updated_at = ?, triggered_at = ? WHERE id = ? AND simulated = ?').run(book.name, JSON.stringify(book), by, now, now, id, simulated());
  return getBook(id);
}

/** Why its triggers can't be switched on, or null. */
export function cannotEnable(book: Book): string | null {
  if (!book.schedule && !book.alert) return 'It has neither a schedule nor alerts that could start it.';
  if (book.schedule && book.hosts.length === 0) return 'To run on a schedule it needs to know on which hosts.';
  const open = book.inputs.filter((i) => !i.default && !(book.alert && !book.schedule && i.kind === 'container'));
  if (open.length > 0) return `Nobody is there to fill in ${open.map((i) => i.label || i.name).join(', ')}. Give it a default value.`;
  return null;
}

export function setEnabled(id: string, enabled: boolean, now = Date.now()): void {
  getDb().prepare('UPDATE runbooks SET enabled = ?, triggered_at = ? WHERE id = ? AND simulated = ?').run(enabled ? 1 : 0, now, id, simulated());
}

export function noteTriggered(id: string, now: number): void {
  getDb().prepare('UPDATE runbooks SET triggered_at = ? WHERE id = ?').run(now, id);
}

export function deleteBook(id: string): void {
  getDb().prepare('DELETE FROM runbooks WHERE id = ? AND simulated = ?').run(id, simulated());
}

/** Put back the runbooks of a configuration snapshot, in place of the current ones. */
export function replaceBooks(books: Runbook[]): void {
  getDb().transaction(() => {
    getDb().prepare('DELETE FROM runbooks WHERE simulated = ?').run(simulated());
    for (const { id, enabled, updatedBy, createdAt, updatedAt: _u, triggeredAt: _t, ...book } of books) {
      insert(id, book, enabled, updatedBy, createdAt);
      // Not everything that would have run since
      if (enabled) noteTriggered(id, Date.now());
    }
  })();
}

/* ── Starters ───────────────────────────────────────────────────────── */

const SEEDED = 'runbooks.seeded';

function starters(demo: boolean): Array<{ id: string; enabled?: boolean; book: Book }> {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const rules = new Set(listRules().map((r) => r.id));
  const mode = demo ? 'demo' : 'live';
  const about = ['container-stopped', 'container-unhealthy'].map((r) => `${mode}-${r}`).filter((r) => rules.has(r));
  const hosts = (...ids: string[]) => (demo ? ids : []);
  return [
    {
      id: 'restart-container',
      book: bookSchema.parse({
        name: 'Restart a container that is down or unhealthy',
        description: 'Looks first, so nothing happens to one that is fine. Then waits until it is healthy again.',
        inputs: [{ name: 'container', label: 'Container', kind: 'container' }],
        alert: about.length > 0 ? { rules: about, cooldown: 30 } : null,
        steps: [
          { check: 'container.unhealthy', with: { name: '{{container}}' }, otherwise: 'finish' },
          { do: 'container.restart', with: { name: '{{container}}' } },
          { check: 'container.healthy', with: { name: '{{container}}' }, within: 5 },
        ],
      }),
    },
    {
      id: 'security-updates',
      book: bookSchema.parse({
        name: 'Security updates, restart at night if needed',
        description: 'One host after the other. Stops at the first one that does not come back well.',
        hosts: hosts('util-debian01', 'docker01', 'docker03'),
        approval: 'required',
        schedule: { days: ['tue'], at: '20:00', timeZone },
        steps: [
          { do: 'updates.install', with: { security: true } },
          { check: 'host.needsRestart', otherwise: 'finish' },
          { window: { from: '02:00', to: '05:00', timeZone } },
          { do: 'host.restart' },
          { check: 'host.back', within: 15 },
          { check: 'alerts.none', within: 10 },
        ],
      }),
    },
    {
      id: 'prune-docker',
      enabled: demo,
      book: bookSchema.parse({
        name: 'Clean up Docker',
        description: 'Removes image layers without a name and the build cache. Containers and volumes stay.',
        hosts: hosts('docker01', 'docker02', 'docker03'),
        order: 'together',
        schedule: { days: ['sun'], at: '04:00', timeZone },
        steps: [{ do: 'docker.prune', with: { all: false } }],
      }),
    },
    {
      id: 'rotate-logs',
      book: bookSchema.parse({
        name: 'Trim logs to 30 days',
        hosts: hosts('docker01', 'docker02', 'docker03', 'util-debian01'),
        order: 'together',
        schedule: { days: ['mon'], at: '04:30', timeZone, monthly: true },
        steps: [{ do: 'logs.rotate', with: { days: 30 } }],
      }),
    },
    {
      id: 'scrub-zfs',
      book: bookSchema.parse({
        name: 'Scrub a ZFS pool',
        description: 'Reads and checks everything on the pool. A pool that is not healthy to begin with is left alone.',
        hosts: hosts('pve2'),
        inputs: [{ name: 'pool', label: 'Pool', kind: 'pool', default: demo ? 'tank' : 'rpool' }],
        schedule: { days: ['sun'], at: '01:00', timeZone, monthly: true },
        steps: [
          { check: 'pool.healthy', with: { name: '{{pool}}' } },
          { do: 'zfs.scrub', with: { name: '{{pool}}' } },
        ],
      }),
    },
  ];
}

/**
 * Start with a useful set, once: a runbook that was deleted stays deleted.
 * In a real lab none of them runs by itself until somebody says so.
 */
export function prepareBooks(now = Date.now()): void {
  const mode = config.mockMode ? 'demo' : 'live';
  const db = getDb();
  let done = getSetting(SEEDED).split(',').filter(Boolean);
  if (!config.mockMode) {
    db.prepare('DELETE FROM runs WHERE simulated = 1').run();
    db.prepare('DELETE FROM terminal_sessions WHERE simulated = 1').run();
    if (db.prepare('DELETE FROM runbooks WHERE simulated = 1').run().changes > 0) done = done.filter((m) => m !== 'demo');
  }
  if (!done.includes(mode)) {
    starters(config.mockMode).forEach((s, i) => insert(`${mode}-${s.id}`, s.book, s.enabled ?? false, 'Nexora', now + i));
    done.push(mode);
  }
  setSetting(SEEDED, done.join(','));
}
