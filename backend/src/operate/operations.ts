import crypto from 'node:crypto';
import { simulated } from '../alerts/store';
import { config } from '../config';
import { getDb } from '../db/database';
import { audit } from '../security/audit';
import { getBoolSetting } from '../security/settings';
import { aim, actionOf, allows, obstacleTo, type ActionId, type Target } from './catalog';
import { operateChanged } from './changes';
import { converse, type OperatorResult } from './channel';
import * as demo from './demo';
import type { Hosts } from './hosts';
import { distrust, onOperatorReady } from './operators';
import { noteUpdates } from './updates';

/** Actions being carried out, and what became of those before. */

const MIN = 60_000;
/** How much of what a command prints is kept: the end of it. */
const MAX_OUTPUT = 512 * 1024;
const CREDIT = 256 * 1024;
const SAVE_MS = 1_000;
const RETRY_MS = 15_000;
const KEEP_MS = 90 * 24 * 60 * MIN;
const KEEP_MAX = 5_000;

export type OperationStatus = 'running' | 'ok' | 'failed' | 'unknown';

export interface OperationRow {
  id: string;
  action: ActionId;
  host: string;
  host_name: string;
  agent_id: string;
  args: string;
  label: string;
  status: OperationStatus;
  message: string;
  exit: number | null;
  output: Buffer | null;
  output_from: number;
  by: string;
  run_id: number | null;
  created_at: number;
  ended_at: number | null;
}

/** On whose behalf. Runs of a runbook have no user of their own. */
export interface Actor {
  username: string;
  id?: string;
  role?: string;
  ip?: string;
}

interface Live {
  row: OperationRow;
  chunks: Buffer[];
  bytes: number;
  /** Position of the first byte that is kept. */
  from: number;
  saver: NodeJS.Timeout | null;
}
const live = new Map<string, Live>();
/** Cut off from their host, waiting for it to come back. */
const adrift = new Map<string, string>();

/** Why nothing may be changed right now, or null. Requests of people are stopped before they get here. */
export function halted(): string | null {
  if (getBoolSetting('security.emergencyLock')) return 'Nexora is locked.';
  if (getBoolSetting('security.readOnly')) return 'Nexora is in read-only mode.';
  if (getBoolSetting('security.safeMode')) return 'Nexora is in safe mode.';
  return null;
}

export class Refused extends Error {}

export function getOperation(id: string): OperationRow | undefined {
  return getDb().prepare('SELECT * FROM operations WHERE id = ? AND simulated = ?').get(id, simulated()) as OperationRow | undefined;
}

/** Start an action. Throws `Refused` with a message for people when it can't. */
export function startOperation(t: Target, by: Actor, runId: number | null = null, now = Date.now()): OperationRow {
  const why = halted() ?? obstacleTo(t);
  if (why) throw new Refused(why);
  const db = getDb();
  const args = JSON.stringify(t.args);
  const same = db.prepare(`SELECT 1 FROM operations WHERE status = 'running' AND host = ? AND action = ? AND args = ? AND simulated = ?`).get(t.host.key, t.action, args, simulated());
  if (same) throw new Refused('This is being done already.');
  const row: OperationRow = {
    id: crypto.randomUUID(), action: t.action, host: t.host.key, host_name: t.host.name, agent_id: t.host.agentId ?? '', args, label: t.label,
    status: 'running', message: '', exit: null, output: null, output_from: 0, by: by.username, run_id: runId, created_at: now, ended_at: null,
  };
  db.prepare(
    `INSERT INTO operations (id, action, host, host_name, agent_id, args, label, status, by, run_id, created_at, simulated)
     VALUES (@id, @action, @host, @host_name, @agent_id, @args, @label, @status, @by, @run_id, @created_at, ${simulated()})`,
  ).run(row);
  // Nexora looking for updates by itself is not worth a line twice a day
  if (by.id || runId !== null || !actionOf(t.action).harmless) {
    audit({
      ts: now, userId: by.id, username: by.username, role: by.role, ip: by.ip, action: `operate.${t.action}`, target: t.host.name, result: 'success',
      details: JSON.stringify({ operation: row.id, ...t.args, ...(runId !== null && { run: runId }) }),
    });
  }
  live.set(row.id, { row, chunks: [], bytes: 0, from: 0, saver: null });
  if (config.mockMode) {
    demo.perform(t.host.id, t.action, t.args, { output: (text) => collect(row.id, Buffer.from(text)), done: (r) => finish(row.id, r) });
  } else ask(row.id, false);
  operateChanged();
  return row;
}

function ask(id: string, attach: boolean): void {
  const l = live.get(id);
  if (!l) return;
  const { row } = l;
  adrift.delete(id);
  const session = converse(
    row.agent_id,
    { id, action: row.action, args: JSON.parse(row.args) as Record<string, unknown>, by: row.by, attach, offset: l.from + l.bytes, credit: CREDIT },
    {
      distrust: (key) => distrust(row.agent_id, key),
      output: (data) => {
        collect(id, data);
        session.grant(data.length);
      },
      result: (r) => finish(id, r),
      lost: (reason, sent) => {
        if (!sent && !attach) return finish(id, { ok: false, exit: 0, message: reason, unknown: false, endedAt: Date.now() });
        // It goes on without us. Ask again when the host is back.
        adrift.set(id, row.agent_id);
        setTimeout(() => adrift.has(id) && ask(id, true), RETRY_MS).unref();
        const hours = actionOf(row.action).hours ?? 0.5;
        if (Date.now() - row.created_at > hours * 60 * MIN) finish(id, { ok: false, exit: 0, message: 'The host has not been heard of since. Look there to see how it went.', unknown: true, endedAt: Date.now() });
      },
    },
  );
}

function collect(id: string, data: Buffer): void {
  const l = live.get(id);
  if (!l || data.length === 0) return;
  l.chunks.push(data);
  l.bytes += data.length;
  while (l.bytes - l.chunks[0].length >= MAX_OUTPUT) {
    const gone = l.chunks.shift()!;
    l.bytes -= gone.length;
    l.from += gone.length;
  }
  l.saver ??= setTimeout(() => save(l), SAVE_MS);
}

function save(l: Live): void {
  if (l.saver) clearTimeout(l.saver);
  l.saver = null;
  const output = Buffer.concat(l.chunks);
  l.chunks = output.length > 0 ? [output] : [];
  getDb().prepare('UPDATE operations SET output = ?, output_from = ? WHERE id = ?').run(output, l.from, l.row.id);
}

function finish(id: string, r: OperatorResult): void {
  const l = live.get(id);
  if (!l) return;
  save(l);
  live.delete(id);
  adrift.delete(id);
  const status: OperationStatus = r.ok ? 'ok' : r.unknown ? 'unknown' : 'failed';
  const { row } = l;
  getDb().prepare('UPDATE operations SET status = ?, message = ?, exit = ?, ended_at = ? WHERE id = ?').run(status, r.message, r.exit, Date.now(), id);
  if (!r.ok) {
    audit({ ts: Date.now(), username: row.by, action: `operate.${row.action}`, target: row.host_name, result: 'failure', details: JSON.stringify({ operation: id, message: r.message.slice(0, 500) }) });
  }
  if (r.ok && row.action === 'updates.check') noteUpdates(row.host, r.data);
  if (r.ok && row.action === 'updates.install' && followUp) followUp(row.host);
  operateChanged();
}

let followUp: ((host: string) => void) | null = null;

/** Pick up what was under way when Nexora stopped, and keep an eye on it. */
export function startOperations(hosts: () => Hosts): void {
  const db = getDb();
  if (config.mockMode) {
    db.prepare(`UPDATE operations SET status = 'unknown', message = 'Nexora was restarted meanwhile.', ended_at = ? WHERE status = 'running' AND simulated = 1`).run(Date.now());
  } else {
    db.prepare('DELETE FROM operations WHERE simulated = 1').run();
    db.prepare('DELETE FROM host_updates WHERE simulated = 1').run();
    for (const row of db.prepare(`SELECT * FROM operations WHERE status = 'running'`).all() as OperationRow[]) {
      const output = row.output ?? Buffer.alloc(0);
      live.set(row.id, { row, chunks: output.length > 0 ? [output] : [], bytes: output.length, from: row.output_from, saver: null });
      adrift.set(row.id, row.agent_id);
      setTimeout(() => adrift.has(row.id) && ask(row.id, true), RETRY_MS).unref();
    }
  }
  onOperatorReady((agentId) => {
    for (const [id, agent] of [...adrift]) if (agent === agentId) ask(id, true);
  });
  followUp = (host) => {
    const t = aim(hosts(), 'updates.check', host, { refresh: false });
    if (typeof t === 'string') return;
    tryStart(t);
  };
  prune();
  setInterval(prune, 6 * 60 * MIN).unref();
}

function tryStart(t: Target): void {
  try {
    startOperation(t, { username: 'Nexora' });
  } catch (err) {
    if (!(err instanceof Refused)) throw err;
  }
}

const CHECK_MS = 12 * 60 * MIN;
const CHECK_AGAIN_MS = 60 * MIN;

/** Look for updates twice a day where that is allowed, a few hosts at a time. */
export function checkForUpdates(hosts: Hosts, now = Date.now()): void {
  if (!getBoolSetting('updates.autoCheck') || halted()) return;
  const last = getDb().prepare(`SELECT status, created_at FROM operations WHERE host = ? AND action = 'updates.check' AND simulated = ? ORDER BY created_at DESC LIMIT 1`);
  let started = 0;
  for (const host of hosts.all()) {
    if (!host.online || !allows(host, 'updates')) continue;
    const op = last.get(host.key, simulated()) as { status: OperationStatus; created_at: number } | undefined;
    if (op && (op.status === 'running' || now - op.created_at < (op.status === 'ok' ? CHECK_MS : CHECK_AGAIN_MS))) continue;
    const t = aim(hosts, 'updates.check', host.key, { refresh: true });
    if (typeof t !== 'string') tryStart(t);
    if (++started === 3) return;
  }
}

function prune(now = Date.now()): void {
  getDb().prepare(`DELETE FROM operations WHERE status <> 'running' AND (created_at < ? OR id IN (SELECT id FROM operations ORDER BY created_at DESC LIMIT -1 OFFSET ?))`).run(now - KEEP_MS, KEEP_MAX);
}

/** What a command has printed, from a position on. Whole characters only. */
export function outputOf(row: OperationRow, from: number): { text: string; next: number; skipped: boolean } {
  const l = live.get(row.id);
  const all = l ? Buffer.concat(l.chunks) : (row.output ?? Buffer.alloc(0));
  const start = l ? l.from : row.output_from;
  const at = Math.min(Math.max(from, start), start + all.length);
  let end = all.length;
  if (l) {
    // The last character may still be on its way
    let i = end - 1;
    while (i >= 0 && i > end - 4 && (all[i] & 0xc0) === 0x80) i--;
    if (i >= 0 && all[i] >= 0xc0 && i + (all[i] >= 0xf0 ? 4 : all[i] >= 0xe0 ? 3 : 2) > end) end = i;
  }
  return { text: all.subarray(at - start, Math.max(end, at - start)).toString('utf8'), next: start + Math.max(end, at - start), skipped: at > from };
}

export const runningOperations = (): Array<Pick<OperationRow, 'id' | 'host' | 'action'>> =>
  getDb().prepare(`SELECT id, host, action FROM operations WHERE status = 'running' AND simulated = ?`).all(simulated()) as OperationRow[];

export function listOperations(o: { host?: string; before?: number; limit: number; run?: number }): OperationRow[] {
  // Nexora looking for updates by itself only matters when it fails
  const where = ['simulated = ?', `NOT (action = 'updates.check' AND by = 'Nexora' AND status <> 'failed')`];
  const params: unknown[] = [simulated()];
  if (o.host) {
    where.push('host = ?');
    params.push(o.host);
  }
  if (o.run !== undefined) {
    where.push('run_id = ?');
    params.push(o.run);
  }
  if (o.before) {
    where.push('created_at < ?');
    params.push(o.before);
  }
  return getDb().prepare(`SELECT id, action, host, host_name, args, label, status, message, exit, by, run_id, created_at, ended_at FROM operations WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id LIMIT ?`).all(...params, o.limit) as OperationRow[];
}
