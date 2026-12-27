import { randomBytes } from 'node:crypto';
import { getDb } from '../db/database';
import { getEncryptionKey } from '../security/secrets';
import { decryptSecret, encryptSecret } from '../security/crypto';
import { getBoolSetting } from '../security/settings';
import { guardedRequest, whyNot } from '../security/outbound';

export type IntegrationKind =
  | 'uptime_kuma' | 'prometheus'
  // Notification channels: see alerts/channels.ts
  | 'telegram' | 'email' | 'ntfy' | 'gotify' | 'discord' | 'slack' | 'webhook';

export interface IntegrationInput {
  name: string;
  kind: IntegrationKind;
  enabled?: boolean;
  config?: Record<string, unknown>;
  secrets?: Record<string, string>;
}

export interface IntegrationPublic {
  id: string;
  name: string;
  kind: IntegrationKind;
  enabled: boolean;
  configured: boolean;
  config: Record<string, unknown> | null;
  secretFields: string[];
  status: string;
  lastSuccessAt: number | null;
  lastErrorAt: number | null;
  lastError: string | null;
  updatedAt: number;
}

interface IntegrationRow {
  id: string;
  name: string;
  kind: string;
  enabled: number;
  configured: number;
  config: string | null;
  secrets: string | null;
  status: string;
  last_success_at: number | null;
  last_error_at: number | null;
  last_error: string | null;
  updated_at: number;
}

/** Which secret fields each integration kind may hold (for masking UI). */
export const INTEGRATION_SECRET_FIELDS: Record<IntegrationKind, string[]> = {
  uptime_kuma: ['token'],
  telegram: ['botToken'],
  email: [],
  ntfy: ['token'],
  gotify: ['token'],
  discord: ['url'],
  slack: ['url'],
  webhook: ['signingKey', 'authorization'],
  prometheus: ['bearerToken'],
};

export function toPublic(row: IntegrationRow): IntegrationPublic {
  const secrets: Record<string, string> = row.secrets ? JSON.parse(row.secrets) : {};
  const secretFields = Object.keys(secrets).filter((field) => {
    const payload = secrets[field];
    return typeof payload === 'string' && payload.startsWith('v1:');
  });
  return {
    id: row.id,
    name: row.name,
    kind: row.kind as IntegrationKind,
    enabled: row.enabled === 1,
    configured: row.configured === 1,
    config: row.config ? JSON.parse(row.config) : null,
    secretFields,
    status: row.status,
    lastSuccessAt: row.last_success_at,
    lastErrorAt: row.last_error_at,
    lastError: row.last_error,
    updatedAt: row.updated_at,
  };
}

/** Secrets are NEVER returned. Only the field names are exposed. */
function mask(row: IntegrationRow): IntegrationPublic {
  return toPublic(row);
}

export function listIntegrations(): IntegrationPublic[] {
  const rows = getDb().prepare('SELECT * FROM integrations ORDER BY updated_at DESC').all() as IntegrationRow[];
  return rows.map(mask);
}

export function getIntegration(id: string): IntegrationRow | null {
  const row = getDb().prepare('SELECT * FROM integrations WHERE id = ?').get(id) as IntegrationRow | undefined;
  return row ?? null;
}

/** Resolve the decrypted secret value for a field (internal use only). */
export function secretValue(id: string, field: string): string | null {
  const row = getIntegration(id);
  if (!row?.secrets) return null;
  const secrets: Record<string, string> = JSON.parse(row.secrets);
  const payload = secrets[field];
  if (!payload) return null;
  return decryptSecret(payload, getEncryptionKey());
}

export function createIntegration(input: IntegrationInput): IntegrationPublic {
  const id = randomBytes(8).toString('hex');
  const now = Date.now();
  const { secrets, configured } = encryptSecrets(input.secrets ?? {}, input.config ?? {});
  getDb()
    .prepare(
      `INSERT INTO integrations (id, name, kind, enabled, configured, config, secrets, status, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'disabled', ?)`,
    )
    .run(
      id,
      input.name.trim(),
      input.kind,
      input.enabled ? 1 : 0,
      configured ? 1 : 0,
      input.config && Object.keys(input.config).length ? JSON.stringify(input.config) : null,
      secrets,
      now,
    );
  return mask(getIntegration(id)!);
}

export function updateIntegration(id: string, input: Partial<IntegrationInput>): IntegrationPublic | null {
  const row = getIntegration(id);
  if (!row) return null;
  const db = getDb();
  const sets: string[] = [];
  const params: unknown[] = [];
  if (input.name !== undefined) {
    sets.push('name = ?');
    params.push(input.name.trim());
  }
  if (input.kind !== undefined) {
    sets.push('kind = ?');
    params.push(input.kind);
  }
  if (input.enabled !== undefined) {
    sets.push('enabled = ?');
    params.push(input.enabled ? 1 : 0);
  }
  if (input.config !== undefined) {
    sets.push('config = ?');
    params.push(Object.keys(input.config ?? {}).length ? JSON.stringify(input.config) : null);
  }
  // A secret stays with the server it was given for: at another address, it has to be entered again
  const before = (row.config ? JSON.parse(row.config) : {}) as Record<string, unknown>;
  const moved = (input.kind !== undefined && input.kind !== row.kind) || (input.config !== undefined && serverOf(input.config) !== serverOf(before));
  if (moved && input.secrets === undefined) input = { ...input, secrets: {} };
  if (input.secrets !== undefined) {
    // Fields left out keep what is stored; an empty one is removed
    const { secrets, configured } = encryptSecrets(input.secrets, input.config ?? before, moved ? {} : row.secrets ? JSON.parse(row.secrets) : {});
    sets.push('secrets = ?');
    params.push(secrets);
    sets.push('configured = ?');
    params.push(configured ? 1 : 0);
  }
  if (sets.length === 0) return mask(row);
  sets.push('status = ?, updated_at = ?');
  params.push(row.enabled === 1 ? 'idle' : 'disabled', Date.now(), id);
  db.prepare(`UPDATE integrations SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  return mask(getIntegration(id)!);
}

/** Which machine a configuration talks to. */
function serverOf(config: Record<string, unknown>): string {
  const address = String(config.url ?? config.apiUrl ?? config.server ?? config.host ?? '');
  try {
    return new URL(address).origin;
  } catch {
    return address;
  }
}

/**
 * Secrets that have to be entered again (or emptied) because the address has
 * changed. Otherwise somebody could have a stored token sent to themselves.
 */
export function secretsToReenter(id: string, input: Partial<IntegrationInput>): string[] {
  const row = getIntegration(id);
  if (!row?.secrets || input.config === undefined) return [];
  if (serverOf(input.config) === serverOf((row.config ? JSON.parse(row.config) : {}) as Record<string, unknown>)) return [];
  return Object.keys(JSON.parse(row.secrets) as Record<string, string>).filter((field) => input.secrets?.[field] === undefined);
}

export function deleteIntegration(id: string): boolean {
  return getDb().prepare('DELETE FROM integrations WHERE id = ?').run(id).changes > 0;
}

function encryptSecrets(
  secrets: Record<string, string>,
  config: Record<string, unknown>,
  stored: Record<string, string> = {},
): { secrets: string; configured: boolean } {
  const key = getEncryptionKey();
  const encrypted = { ...stored };
  for (const [field, value] of Object.entries(secrets)) {
    if (value) encrypted[field] = encryptSecret(value, key);
    else delete encrypted[field];
  }
  const hasAllSecrets = Object.values(encrypted).length > 0 || Object.keys(secrets).length === 0;
  const configured = hasAllSecrets && Object.keys(config).length > 0;
  return { secrets: JSON.stringify(encrypted), configured };
}

/** Feature-flag gating for integration endpoints. */
export function integrationEnabledByFeature(kind: IntegrationKind): boolean {
  const feature = { uptime_kuma: 'uptime_kuma_integration', prometheus: 'prometheus_integration' }[kind as string];
  // Notification channels have a switch of their own
  return feature === undefined || getBoolSetting(`feature.${feature}`);
}

async function httpProbe(raw: string): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, latencyMs: 0, error: 'invalid URL' };
  }
  const start = Date.now();
  try {
    const { status } = await guardedRequest(url, { headers: { accept: 'application/json, text/plain, */*' }, timeoutMs: 6_000 });
    const latencyMs = Date.now() - start;
    if (status >= 200 && status < 300) return { ok: true, latencyMs };
    return { ok: false, latencyMs, error: status >= 300 && status < 400 ? `HTTP ${status}: it sends Nexora somewhere else. Enter that address directly.` : `HTTP ${status}` };
  } catch (err) {
    return { ok: false, latencyMs: Date.now() - start, error: whyNot(err, url.host) };
  }
}

/** Per-kind connectivity checks. Error message must NOT leak secret values. */
async function probeKind(kind: IntegrationKind, row: IntegrationRow): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const config = row.config ? (JSON.parse(row.config) as Record<string, unknown>) : {};

  switch (kind) {
    case 'uptime_kuma': {
      const url = typeof config.url === 'string' ? config.url : '';
      return httpProbe(url);
    }
    case 'prometheus': {
      const base = typeof config.url === 'string' ? config.url.replace(/\/$/, '') : '';
      return httpProbe(`${base}/api/v1/status`);
    }
    default:
      return { ok: false, latencyMs: 0, error: 'test notification channels under Alerts' };
  }
}

/** Test connectivity against the real target (no secrets in the response). */
export async function testIntegration(id: string): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const row = getIntegration(id);
  if (!row) return { ok: false, latencyMs: 0, error: 'not found' };
  if (!integrationEnabledByFeature(row.kind as IntegrationKind)) {
    return { ok: false, latencyMs: 0, error: 'feature disabled' };
  }
  if (row.configured !== 1) {
    return { ok: false, latencyMs: 0, error: 'not configured' };
  }
  const result = await probeKind(row.kind as IntegrationKind, row);
  if (result.ok) {
    markIntegrationOk(id);
  } else {
    markIntegrationError(id, result.error ?? 'test failed');
  }
  return result;
}

export function markIntegrationOk(id: string): void {
  getDb().prepare(`UPDATE integrations SET status = 'ok', last_success_at = ?, last_error_at = NULL, last_error = NULL WHERE id = ?`).run(Date.now(), id);
}

export function markIntegrationError(id: string, error: string): void {
  getDb().prepare('UPDATE integrations SET status = ?, last_error_at = ?, last_error = ? WHERE id = ?').run('error', Date.now(), error.slice(0, 500), id);
}

/** Find the first enabled+configured integration of a given kind. */
export function findActiveIntegration(kind: IntegrationKind): IntegrationRow | null {
  const row = getDb()
    .prepare('SELECT * FROM integrations WHERE kind = ? AND enabled = 1 AND configured = 1 ORDER BY updated_at DESC LIMIT 1')
    .get(kind) as IntegrationRow | undefined;
  return row ?? null;
}
