import crypto from 'node:crypto';
import { simulated } from '../alerts/store';
import { getDb } from '../db/database';
import type { ActionId } from '../operate/catalog';
import { operateChanged } from '../operate/changes';
import { pushApproval } from '../push/devices';
import { dispatchNotification } from '../services/notificationBus';

/**
 * What an AI would like to have done. Nothing happens until a person who may
 * do it approves, and then it runs like any other action, in that person's name.
 */

const KEEP_OPEN_MS = 24 * 3_600_000;
const KEEP_MS = 90 * 86_400_000;
const MAX_OPEN = 20;

export interface Suggestion {
  id: string;
  kind: 'action' | 'runbook';
  /** For an action: the host's key. For a runbook: '' (see `hosts`). */
  host: string;
  hostName: string;
  action: ActionId | null;
  args: Record<string, unknown>;
  runbookId: string | null;
  hosts: string[];
  /** When the runbook was last changed: what is approved is what was suggested. */
  version?: number;
  label: string;
  reason: string;
  /** On whose behalf the AI was asked, and which AI. */
  by: string;
  source: string;
  status: 'open' | 'approved' | 'dismissed' | 'expired';
  decidedBy: string | null;
  decidedAt: number | null;
  /** The operation or the run it became. */
  outcome: string | null;
  createdAt: number;
}

interface Row {
  id: string;
  what: string;
  label: string;
  reason: string;
  by: string;
  source: string;
  status: Suggestion['status'];
  decided_by: string | null;
  decided_at: number | null;
  outcome: string | null;
  created_at: number;
}

type What = Pick<Suggestion, 'kind' | 'host' | 'hostName' | 'action' | 'args' | 'runbookId' | 'hosts' | 'version'>;

const toSuggestion = (r: Row): Suggestion => ({
  ...(JSON.parse(r.what) as What), id: r.id, label: r.label, reason: r.reason, by: r.by, source: r.source,
  status: r.status, decidedBy: r.decided_by, decidedAt: r.decided_at, outcome: r.outcome, createdAt: r.created_at,
});

function expire(now: number): void {
  const db = getDb();
  db.prepare(`UPDATE ai_suggestions SET status = 'expired', decided_at = ? WHERE status = 'open' AND created_at < ?`).run(now, now - KEEP_OPEN_MS);
  db.prepare('DELETE FROM ai_suggestions WHERE created_at < ?').run(now - KEEP_MS);
}

export function listSuggestions(o: { open?: boolean; limit?: number } = {}, now = Date.now()): Suggestion[] {
  expire(now);
  const rows = getDb()
    .prepare(`SELECT * FROM ai_suggestions WHERE simulated = ? ${o.open ? `AND status = 'open'` : ''} ORDER BY created_at DESC LIMIT ?`)
    .all(simulated(), o.limit ?? 50) as Row[];
  return rows.map(toSuggestion);
}

export function getSuggestion(id: string, now = Date.now()): Suggestion | null {
  expire(now);
  const row = getDb().prepare('SELECT * FROM ai_suggestions WHERE id = ? AND simulated = ?').get(id, simulated()) as Row | undefined;
  return row ? toSuggestion(row) : null;
}

/** Null when too many are waiting already. The same thing twice is one suggestion. */
export function suggest(what: What, o: { label: string; reason: string; by: string; source: string; tell: boolean }, now = Date.now()): Suggestion | null {
  const open = listSuggestions({ open: true, limit: MAX_OPEN + 1 }, now);
  const json = JSON.stringify(what);
  const same = open.find((s) => JSON.stringify({ kind: s.kind, host: s.host, hostName: s.hostName, action: s.action, args: s.args, runbookId: s.runbookId, hosts: s.hosts, version: s.version }) === json);
  if (same) return same;
  if (open.length >= MAX_OPEN) return null;
  const id = crypto.randomUUID();
  getDb()
    .prepare('INSERT INTO ai_suggestions (id, what, label, reason, by, source, status, created_at, simulated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, json, o.label, o.reason, o.by, o.source, 'open', now, simulated());
  if (o.tell) {
    dispatchNotification({ id: `ntf-ai-${id}`, title: `${o.source} suggests something`, message: `${o.label}${what.hostName ? ` on ${what.hostName}` : ''}. Nothing happens unless somebody approves it.`, severity: 'info', timestamp: now, read: false, ...(what.host && { serverId: what.host }) });
    pushApproval({ title: `${o.source} suggests something`, body: `${o.label}${what.hostName ? ` on ${what.hostName}` : ''}. Nothing happens unless you approve it.`, path: '/runbooks', tag: `suggestion-${id}` });
  }
  operateChanged();
  return getSuggestion(id, now);
}

/** Settle one that is still open. False when somebody was faster. */
export function decide(id: string, status: 'approved' | 'dismissed', by: string, now = Date.now()): boolean {
  const done = getDb().prepare(`UPDATE ai_suggestions SET status = ?, decided_by = ?, decided_at = ? WHERE id = ? AND status = 'open'`).run(status, by, now, id).changes > 0;
  if (done) operateChanged();
  return done;
}

export function noteOutcome(id: string, outcome: string): void {
  getDb().prepare('UPDATE ai_suggestions SET outcome = ? WHERE id = ?').run(outcome, id);
}

/** It could not be started after all: it is open again. */
export function reopen(id: string): void {
  getDb().prepare(`UPDATE ai_suggestions SET status = 'open', decided_by = NULL, decided_at = NULL WHERE id = ? AND outcome IS NULL`).run(id);
  operateChanged();
}
