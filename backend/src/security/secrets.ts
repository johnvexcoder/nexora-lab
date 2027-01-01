import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config';

/**
 * Key management for integration secrets at rest.
 *
 * Key source precedence:
 *   1. SECRET_ENCRYPTION_KEY env var (recommended, survives DATA_DIR wipes)
 *   2. data/secrets.key – generated once, chmod 600
 *
 * Key rotation (dashboardctl rotate-secrets) re-encrypts every stored secret
 * under a new key. The raw key is never exposed via any API.
 */

let cachedKey: Buffer | null = null;

export function getEncryptionKey(): Buffer {
  if (cachedKey) return cachedKey;

  const fromEnv = process.env.SECRET_ENCRYPTION_KEY;
  if (fromEnv) {
    cachedKey = deriveKey(fromEnv);
    return cachedKey;
  }

  const keyFile = path.join(config.dataDir, 'secrets.key');
  if (fs.existsSync(keyFile)) {
    const stored = fs.readFileSync(keyFile);
    if (stored.length !== 32) throw new Error('secrets.key must contain exactly 32 bytes; restore the original key from backup');
    cachedKey = stored;
    return cachedKey;
  }

  const generated = crypto.randomBytes(32);
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.writeFileSync(keyFile, generated, { mode: 0o600 });
  cachedKey = generated;
  return cachedKey;
}

/** Deterministic 32-byte key from a user-provided string (must be >= 16 chars). */
export function deriveKey(secret: string): Buffer {
  const material = secret.length >= 16 ? secret : secret.padEnd(16, '0');
  return crypto.createHash('sha256').update(material).digest();
}

/** Puts the key of the environment where a rotation can replace it. Nothing is encrypted anew. */
export function keyToFile(): string {
  const fromEnv = process.env.SECRET_ENCRYPTION_KEY;
  if (!fromEnv) throw new Error('SECRET_ENCRYPTION_KEY is not set, so the key is in secrets.key already');
  const keyFile = path.join(config.dataDir, 'secrets.key');
  const key = deriveKey(fromEnv);
  if (fs.existsSync(keyFile) && !fs.readFileSync(keyFile).equals(key)) throw new Error(`${keyFile} holds another key. Move it away first, and keep it`);
  fs.writeFileSync(keyFile, key, { mode: 0o600 });
  fs.chmodSync(keyFile, 0o600);
  return keyFile;
}

export function rotateSecrets(): { reencrypted: number } {
  if (process.env.SECRET_ENCRYPTION_KEY) throw new Error('The key comes from SECRET_ENCRYPTION_KEY. Move it to a file first: see "The encryption key" in PRODUCTION.md');
  const oldKey = getEncryptionKey();
  const newKey = process.env.SECRET_ENCRYPTION_KEY
    ? deriveKey(process.env.SECRET_ENCRYPTION_KEY)
    : crypto.randomBytes(32);

  const { decryptSecret, encryptSecret } = require('./crypto') as typeof import('./crypto');
  const { getDb } = require('../db/database') as typeof import('../db/database');
  const rows = getDb().prepare('SELECT id, secrets FROM integrations WHERE secrets IS NOT NULL').all() as Array<{
    id: string;
    secrets: string | null;
  }>;
  let reencrypted = 0;
  const tx = getDb().transaction(() => {
    const stmt = getDb().prepare('UPDATE integrations SET secrets = ? WHERE id = ?');
    for (const row of rows) {
      if (!row.secrets) continue;
      {
        const parsed = JSON.parse(row.secrets) as Record<string, string>;
        const out: Record<string, string> = {};
        for (const [field, payload] of Object.entries(parsed)) {
          const plain = decryptSecret(payload, oldKey);
          if (plain === null) throw new Error(`Cannot decrypt integration ${row.id}; rotation aborted`);
          out[field] = encryptSecret(plain, newKey);
        }
        stmt.run(JSON.stringify(out), row.id);
        reencrypted += 1;
      }
    }
    const connections = getDb().prepare('SELECT id, key FROM ai_connections WHERE key IS NOT NULL').all() as Array<{ id: string; key: string }>;
    for (const { id, key } of connections) {
      const plain = decryptSecret(key, oldKey);
      if (plain === null) throw new Error(`Cannot decrypt the key of AI connection ${id}; rotation aborted`);
      getDb().prepare('UPDATE ai_connections SET key = ? WHERE id = ?').run(encryptSecret(plain, newKey), id);
      reencrypted += 1;
    }
    const storages = getDb().prepare('SELECT id, secrets FROM copy_storages WHERE secrets IS NOT NULL').all() as Array<{ id: string; secrets: string }>;
    for (const { id, secrets } of storages) {
      const plain = decryptSecret(secrets, oldKey);
      if (plain === null) throw new Error(`Cannot decrypt the login of backup storage ${id}; rotation aborted`);
      getDb().prepare('UPDATE copy_storages SET secrets = ? WHERE id = ?').run(encryptSecret(plain, newKey), id);
      reencrypted += 1;
    }
    const { reencryptSettings } = require('./settings') as typeof import('./settings');
    reencrypted += reencryptSettings(oldKey, newKey);
    const { sealTotpSecrets } = require('./users') as typeof import('./users');
    reencrypted += sealTotpSecrets({ from: oldKey, to: newKey });
    const { reencryptEnrollments } = require('../services/agentEnrollment') as typeof import('../services/agentEnrollment');
    reencrypted += reencryptEnrollments(oldKey, newKey);
    // The agent CA private key is encrypted with the same key.
    const { reencryptCaKey } = require('./agentPki') as typeof import('./agentPki');
    reencrypted += reencryptCaKey(oldKey, newKey);
  });
  const keyFile = path.join(config.dataDir, 'secrets.key');
  fs.writeFileSync(`${keyFile}.previous`, oldKey, { mode: 0o600 });
  fs.writeFileSync(`${keyFile}.next`, newKey, { mode: 0o600 });
  tx();

  if (!process.env.SECRET_ENCRYPTION_KEY) {
    const keyFile = path.join(config.dataDir, 'secrets.key');
    fs.writeFileSync(`${keyFile}.next`, newKey, { mode: 0o600 });
    fs.renameSync(`${keyFile}.next`, keyFile);
  }
  cachedKey = newKey;
  return { reencrypted };
}
