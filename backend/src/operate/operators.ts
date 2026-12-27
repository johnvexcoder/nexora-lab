import { getDb } from '../db/database';
import { audit } from '../security/audit';
import { agentStreams } from '../services/agentStream';
import { operateChanged } from './changes';
import { converse, keyFingerprint, type OperatorResult } from './channel';
import { descriptionSchema, operatorRow } from './hosts';

/**
 * Who the operators are and what they allow. A host's identity key is
 * remembered from the first time it shows up, like SSH does with hosts:
 * another one later is not talked to until an administrator has looked.
 */

const hostName = (agentId: string) => (getDb().prepare('SELECT host_name FROM agents WHERE id = ?').get(agentId) as { host_name: string } | undefined)?.host_name ?? agentId;

function note(action: string, agentId: string, details: string, who?: { id: string; username: string; role: string }): void {
  audit({ ts: Date.now(), userId: who?.id, username: who?.username ?? 'agent', role: who?.role, action, target: hostName(agentId), result: 'success', details });
}

/** Why a key is not to be trusted, or null. Remembers it if it is the first. */
export function distrust(agentId: string, key: string): string | null {
  const row = operatorRow(agentId);
  const now = Date.now();
  if (!row) {
    getDb().prepare('INSERT INTO operators (agent_id, key, seen_at) VALUES (?, ?, ?)').run(agentId, key, now);
    note('operator.trusted', agentId, `first key: ${keyFingerprint(key)}`);
    return null;
  }
  if (row.key === key) {
    if (row.new_key) getDb().prepare('UPDATE operators SET new_key = NULL WHERE agent_id = ?').run(agentId);
    return null;
  }
  if (row.new_key !== key) {
    getDb().prepare('UPDATE operators SET new_key = ? WHERE agent_id = ?').run(key, agentId);
    note('operator.key_changed', agentId, `${keyFingerprint(row.key)} → ${keyFingerprint(key)}`);
    operateChanged();
  }
  return 'This host shows another identity than before. An administrator has to check it in Settings → Agents.';
}

/** An administrator has compared the new key with what the host says. */
export function acceptKey(agentId: string, fingerprint: string, who: { id: string; username: string; role: string }): boolean {
  const row = operatorRow(agentId);
  if (!row?.new_key || keyFingerprint(row.new_key) !== fingerprint) return false;
  getDb().prepare('UPDATE operators SET key = new_key, new_key = NULL, description = NULL WHERE agent_id = ?').run(agentId);
  note('operator.key_accepted', agentId, fingerprint, who);
  void describe(agentId);
  return true;
}

let serial = 0;

/** Ask for something that answers at once and changes nothing. */
export function look(agentId: string, action: string, args: Record<string, unknown> = {}, by = 'Nexora'): Promise<OperatorResult> {
  return new Promise((resolve) => {
    const failed = (message: string) => resolve({ ok: false, exit: 0, message, unknown: false, endedAt: Date.now() });
    converse(agentId, { id: `look-${Date.now().toString(36)}-${(serial++).toString(36)}`, action, args, by, credit: 0 }, {
      distrust: (key) => distrust(agentId, key),
      result: resolve,
      lost: failed,
    });
  });
}

async function describe(agentId: string): Promise<void> {
  const result = await look(agentId, 'describe');
  const parsed = descriptionSchema.safeParse(result.data ?? null);
  if (result.ok && parsed.success) {
    getDb().prepare('UPDATE operators SET description = ?, seen_at = ? WHERE agent_id = ?').run(JSON.stringify(parsed.data), Date.now(), agentId);
    for (const fn of readyListeners) fn(agentId);
  } else if (agentStreams.operatorReady(agentId)) {
    console.warn(`[operate] ${hostName(agentId)} did not say what it allows: ${result.message}`);
  }
  operateChanged();
}

const readyListeners: Array<(agentId: string) => void> = [];

/** Called whenever an operator has just introduced itself. */
export function onOperatorReady(fn: (agentId: string) => void): void {
  readyListeners.push(fn);
}

export function watchOperators(): void {
  agentStreams.onOperator((agentId, ready) => {
    if (ready) void describe(agentId);
    else operateChanged();
  });
}
