import crypto from 'node:crypto';
import { config } from '../config';
import { getDb } from '../db/database';
import { getSetting, setSetting } from '../security/settings';
import { defaultRules } from './defaults';
import type { AlertSeverity, Condition, Rule, RuleInput } from './model';

/** Rules, and the split between what the demo made and what is real. */

/** The value of every `simulated` column this process reads and writes. */
export const simulated = (): 0 | 1 => (config.mockMode ? 1 : 0);

const MAX_RULES = 200;

interface RuleRow {
  id: string;
  name: string;
  severity: string;
  enabled: number;
  condition: string;
  hosts: string;
  except_hosts: number;
  note: string;
  created_by: string;
  created_at: number;
  updated_at: number;
}

function toRule(r: RuleRow): Rule {
  return {
    id: r.id,
    name: r.name,
    severity: r.severity as AlertSeverity,
    enabled: r.enabled === 1,
    condition: JSON.parse(r.condition) as Condition,
    hosts: JSON.parse(r.hosts) as string[],
    except: r.except_hosts === 1,
    note: r.note,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function listRules(): Rule[] {
  return (getDb().prepare('SELECT * FROM alert_rules WHERE simulated = ? ORDER BY created_at, name').all(simulated()) as RuleRow[]).map(toRule);
}

export function getRule(id: string): Rule | null {
  const row = getDb().prepare('SELECT * FROM alert_rules WHERE id = ? AND simulated = ?').get(id, simulated()) as RuleRow | undefined;
  return row ? toRule(row) : null;
}

function insertRule(id: string, input: RuleInput, by: string, now: number): void {
  getDb()
    .prepare(
      `INSERT OR IGNORE INTO alert_rules (id, name, severity, enabled, condition, hosts, except_hosts, note, simulated, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, input.name, input.severity, input.enabled ? 1 : 0, JSON.stringify(input.condition), JSON.stringify(input.hosts), input.except ? 1 : 0, input.note, simulated(), by, now, now);
}

/** Returns null once there are too many. */
export function createRule(input: RuleInput, by: string, now = Date.now()): Rule | null {
  const { n } = getDb().prepare('SELECT COUNT(*) AS n FROM alert_rules WHERE simulated = ?').get(simulated()) as { n: number };
  if (n >= MAX_RULES) return null;
  const id = crypto.randomUUID();
  insertRule(id, input, by, now);
  return getRule(id);
}

export function updateRule(id: string, input: RuleInput, now = Date.now()): Rule | null {
  getDb()
    .prepare('UPDATE alert_rules SET name = ?, severity = ?, enabled = ?, condition = ?, hosts = ?, except_hosts = ?, note = ?, updated_at = ? WHERE id = ? AND simulated = ?')
    .run(input.name, input.severity, input.enabled ? 1 : 0, JSON.stringify(input.condition), JSON.stringify(input.hosts), input.except ? 1 : 0, input.note, now, id, simulated());
  return getRule(id);
}

export function deleteRule(id: string): void {
  getDb().prepare('DELETE FROM alert_rules WHERE id = ? AND simulated = ?').run(id, simulated());
}

/** Put back the rules of a configuration snapshot, in place of the current ones. */
export function replaceRules(rules: Rule[]): void {
  getDb().transaction(() => {
    getDb().prepare('DELETE FROM alert_rules WHERE simulated = ?').run(simulated());
    for (const r of rules) {
      insertRule(r.id, r, r.createdBy, r.createdAt);
    }
  })();
}

const SEEDED = 'alerts.seeded';

/**
 * Start with a useful set of rules, once: a rule that was deleted stays
 * deleted. A lab that goes live loses what the demo made.
 */
export function prepareRules(now = Date.now()): void {
  const mode = config.mockMode ? 'demo' : 'live';
  if (!config.mockMode) purgeSimulatedAlerts();
  const done = getSetting(SEEDED).split(',').filter(Boolean);
  if (done.includes(mode)) return;
  // One millisecond apart, so they list in this order
  defaultRules(config.mockMode).forEach(({ id, ...rule }, i) => insertRule(`${mode}-${id}`, rule, 'Nexora', now + i));
  setSetting(SEEDED, [...done, mode].join(','));
}

export function purgeSimulatedAlerts(): void {
  const db = getDb();
  db.transaction(() => {
    const gone = db.prepare('DELETE FROM alert_rules WHERE simulated = 1').run().changes;
    db.prepare('DELETE FROM alerts WHERE simulated = 1').run();
    // Takes timelines and deliveries along
    db.prepare('DELETE FROM incidents WHERE simulated = 1').run();
    db.prepare('DELETE FROM alert_mutes WHERE simulated = 1').run();
    if (gone > 0) {
      db.prepare("DELETE FROM alert_containers").run();
      setSetting(SEEDED, getSetting(SEEDED).split(',').filter((m) => m && m !== 'demo').join(','));
    }
  })();
}
