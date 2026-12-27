/**
 * Agent PKI: a private CA that issues the agents' mTLS client certificates
 * and the agent listener's server certificate.
 *
 * - The CA (ECDSA P-384, 25 years) is created on first use. Its private key
 *   is stored encrypted with the secrets key, like integration secrets, and
 *   is re-encrypted by `dashboardctl rotate-secrets`.
 * - The server certificate is minted at every start with a fresh key and is
 *   never stored. It names the fixed host `nexora-core`: agents pin the CA
 *   and verify that name, so the listener works under any IP or hostname.
 * - Client certificates last 90 days. Their subject CN is the agent id and
 *   their SHA-256 fingerprint is recorded on the agent row; the fingerprint
 *   match, not the CA signature alone, is what authenticates a request, so
 *   replacing or deleting the row revokes a certificate immediately.
 * - The command certificate signs what an agent's operator is asked to do
 *   (src/operate). It lasts a day and, like the server's, is never stored.
 */
import crypto, { type KeyObject } from 'node:crypto';
import { getDb } from '../db/database';
import { encryptSecret, decryptSecret } from './crypto';
import { getEncryptionKey } from './secrets';
import { issueCertificate, fingerprint } from './x509';
import { config } from '../config';

export const SERVER_NAME = 'nexora-core';
export const CA_NAME = 'Nexora Agent CA';
export const CLIENT_CERT_DAYS = 90;
const DAY = 86_400_000;
const CA_YEARS = 25;
/** Back-date notBefore so a slightly slow agent clock still accepts new certs. */
const SKEW_MS = 10 * 60_000;

interface Ca {
  certPem: string;
  key: KeyObject;
  publicKey: KeyObject;
  fingerprint: string;
  expiresAt: number;
}

let cachedCa: Ca | null = null;
let cachedCommand: { key: KeyObject; der: Buffer; until: number } | null = null;
let cachedServer: { keyPem: string; certPem: string } | null = null;

function loadCa(row: { cert_pem: string; key_enc: string }): Ca {
  const pem = decryptSecret(row.key_enc, getEncryptionKey());
  if (pem === null) throw new Error('Unable to decrypt the agent CA key; SECRET_ENCRYPTION_KEY or secrets.key changed');
  const key = crypto.createPrivateKey(pem);
  const cert = new crypto.X509Certificate(row.cert_pem);
  return {
    certPem: row.cert_pem,
    key,
    publicKey: crypto.createPublicKey(key),
    fingerprint: cert.fingerprint256,
    expiresAt: Date.parse(cert.validTo),
  };
}

/** The agent CA, created and persisted on first call. */
export function getAgentCa(): Ca {
  if (cachedCa) return cachedCa;
  const db = getDb();
  const row = db.prepare("SELECT cert_pem, key_enc FROM agent_pki WHERE name = 'ca'").get() as
    | { cert_pem: string; key_enc: string }
    | undefined;
  if (row) {
    cachedCa = loadCa(row);
    return cachedCa;
  }
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-384' });
  const now = Date.now();
  const notAfter = new Date(now);
  notAfter.setUTCFullYear(notAfter.getUTCFullYear() + CA_YEARS);
  const certPem = issueCertificate({
    profile: 'ca',
    subject: CA_NAME,
    subjectKey: publicKey,
    issuer: CA_NAME,
    issuerKey: privateKey,
    issuerPublicKey: publicKey,
    notBefore: new Date(now - SKEW_MS),
    notAfter,
  });
  const keyEnc = encryptSecret(privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, getEncryptionKey());
  // INSERT OR IGNORE + re-read: two racing callers converge on one CA.
  db.prepare("INSERT OR IGNORE INTO agent_pki (name, cert_pem, key_enc, created_at) VALUES ('ca', ?, ?, ?)").run(certPem, keyEnc, now);
  const stored = db.prepare("SELECT cert_pem, key_enc FROM agent_pki WHERE name = 'ca'").get() as { cert_pem: string; key_enc: string };
  cachedCa = loadCa(stored);
  return cachedCa;
}

/** Server key and certificate for the agent listener (in memory only). */
export function getServerCredentials(): { keyPem: string; certPem: string; caPem: string } {
  const ca = getAgentCa();
  if (!cachedServer) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-384' });
    const now = Date.now();
    cachedServer = {
      keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
      certPem: issueCertificate({
        profile: 'server',
        subject: SERVER_NAME,
        subjectKey: publicKey,
        issuer: CA_NAME,
        issuerKey: ca.key,
        issuerPublicKey: ca.publicKey,
        notBefore: new Date(now - SKEW_MS),
        notAfter: new Date(Math.min(now + 397 * DAY, ca.expiresAt)),
        dnsNames: [SERVER_NAME],
      }),
    };
  }
  return { ...cachedServer, caPem: ca.certPem };
}

/** Subject of the command certificate; operators accept no other name. */
const COMMAND_NAME = 'nexora-command';

/** Sign a request for an operator. */
export function signCommand(message: Buffer): { cert: Buffer; signature: Buffer } {
  const ca = getAgentCa();
  const now = Date.now();
  if (!cachedCommand || cachedCommand.until - now < DAY / 24) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-384' });
    const until = Math.min(now + DAY, ca.expiresAt);
    const pem = issueCertificate({
      profile: 'command',
      subject: COMMAND_NAME,
      subjectKey: publicKey,
      issuer: CA_NAME,
      issuerKey: ca.key,
      issuerPublicKey: ca.publicKey,
      notBefore: new Date(now - SKEW_MS),
      notAfter: new Date(until),
    });
    cachedCommand = { key: privateKey, der: new crypto.X509Certificate(pem).raw, until };
  }
  return { cert: cachedCommand.der, signature: crypto.sign('sha384', message, cachedCommand.key) };
}

/**
 * Parse an agent public key (base64 SubjectPublicKeyInfo DER). Only ECDSA
 * P-384 is accepted, so every client certificate has the same shape.
 */
export function parseAgentPublicKey(b64: string): KeyObject | null {
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(b64) || b64.length > 1024) return null;
  try {
    const key = crypto.createPublicKey({ key: Buffer.from(b64, 'base64'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'secp384r1') return null;
    return key;
  } catch {
    return null;
  }
}

export interface IssuedClientCert {
  certPem: string;
  fingerprint: string;
  expiresAt: number;
}

/** Issue a 90-day client certificate for an agent. */
export function issueAgentCertificate(agentId: string, publicKey: KeyObject): IssuedClientCert {
  const ca = getAgentCa();
  const now = Date.now();
  const expiresAt = Math.min(now + CLIENT_CERT_DAYS * DAY, ca.expiresAt);
  const certPem = issueCertificate({
    profile: 'client',
    subject: agentId,
    subjectKey: publicKey,
    issuer: CA_NAME,
    issuerKey: ca.key,
    issuerPublicKey: ca.publicKey,
    notBefore: new Date(now - SKEW_MS),
    notAfter: new Date(expiresAt),
  });
  return { certPem, fingerprint: fingerprint(certPem), expiresAt };
}

/** Where enrolled agents should dial the mTLS listener (port 0: disabled). */
export function mtlsAdvert(): { mtlsPort: number; mtlsUrl: string; serverName: string } {
  return config.agentTls.enabled
    ? { mtlsPort: config.agentTls.publicPort, mtlsUrl: config.agentTls.publicUrl, serverName: SERVER_NAME }
    : { mtlsPort: 0, mtlsUrl: '', serverName: SERVER_NAME };
}

/** Re-encrypt the CA key under a new secrets key (part of rotate-secrets). */
export function reencryptCaKey(oldKey: Buffer, newKey: Buffer): number {
  const db = getDb();
  const rows = db.prepare('SELECT name, key_enc FROM agent_pki').all() as Array<{ name: string; key_enc: string }>;
  const stmt = db.prepare('UPDATE agent_pki SET key_enc = ? WHERE name = ?');
  for (const row of rows) {
    const plain = decryptSecret(row.key_enc, oldKey);
    if (plain === null) throw new Error(`Cannot decrypt agent PKI key ${row.name}; rotation aborted`);
    stmt.run(encryptSecret(plain, newKey), row.name);
  }
  cachedCa = null;
  return rows.length;
}

/** Test hook: forget cached CA and server credentials. */
export function resetPkiCache(): void {
  cachedCa = null;
  cachedServer = null;
  cachedCommand = null;
}
