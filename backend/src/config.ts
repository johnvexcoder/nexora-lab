import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

function int(value: string | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(`Expected a positive integer, received ${value}`);
  return parsed;
}

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  if (!['true', 'false'].includes(value.toLowerCase())) throw new Error(`Expected true or false, received ${value}`);
  return value.toLowerCase() === 'true';
}

const deploymentProfile = process.env.DEPLOYMENT_PROFILE ?? 'development';

if (!['development', 'lan', 'hardened'].includes(deploymentProfile)) {
  throw new Error('DEPLOYMENT_PROFILE must be development, lan, or hardened');
}

export const config = {
  version: (JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8')) as { version: string }).version,
  deploymentProfile: deploymentProfile as 'development' | 'lan' | 'hardened',
  port: int(process.env.PORT, 4000),
  host: process.env.HOST ?? '0.0.0.0',
  /** The addresses people open Nexora at. The first one is used in links. */
  origins: (process.env.CORS_ORIGIN ?? 'http://localhost:5173').split(',').map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean),
  dataDir: process.env.DATA_DIR ?? path.resolve(__dirname, '../data'),
  mockMode: bool(process.env.MOCK_MODE, true),
  /** Fills the demo up to this many hosts, to see how Nexora does with a large fleet. */
  demoHosts: int(process.env.DEMO_HOSTS, 1),
  demoResetAdmin: bool(process.env.DEMO_RESET_ADMIN, false),
  cookieSecure: bool(process.env.COOKIE_SECURE, false),
  /** How many proxies stand in front, each adding the address it was called from. The bundled web server is one. */
  trustProxy: int(process.env.TRUST_PROXY, 1),
  telemetryIntervalMs: int(process.env.TELEMETRY_INTERVAL_MS, 2000),
  historyRetentionHours: int(process.env.HISTORY_RETENTION_HOURS, 24),
  /** How long the 5-minute rollups stay in SQLite. */
  historyRollupDays: int(process.env.HISTORY_ROLLUP_DAYS, 30),
  /** Optional long-term store. SQLite stays the source for the last 24 hours. */
  victoriaMetrics: {
    url: (process.env.VICTORIAMETRICS_URL ?? '').trim().replace(/\/+$/, ''),
    username: process.env.VICTORIAMETRICS_USERNAME ?? '',
    password: process.env.VICTORIAMETRICS_PASSWORD ?? '',
    /** Must match the server's -retentionPeriod; decides which ranges the UI offers. */
    retentionDays: int(process.env.METRICS_RETENTION_DAYS, 365),
  },
  /** Collected logs. SQLite keeps the recent ones, within both limits. */
  logs: {
    historyDays: int(process.env.LOG_HISTORY_DAYS, 7),
    maxMb: int(process.env.LOG_HISTORY_MAX_MB, 1024),
  },
  /** Optional long-term log store for what SQLite no longer holds. */
  victoriaLogs: {
    url: (process.env.VICTORIALOGS_URL ?? '').trim().replace(/\/+$/, ''),
    username: process.env.VICTORIALOGS_USERNAME ?? '',
    password: process.env.VICTORIALOGS_PASSWORD ?? '',
    /** Must match the server's -retentionPeriod. */
    retentionDays: int(process.env.LOGS_RETENTION_DAYS, 90),
  },
  /** Bearer token that enables the Prometheus /metrics endpoint. Empty = off. */
  metricsExportToken: (process.env.METRICS_EXPORT_TOKEN ?? '').trim(),
  proxmox: {
    host: process.env.PROXMOX_HOST ?? '',
    tokenId: process.env.PROXMOX_TOKEN_ID ?? '',
    tokenSecret: process.env.PROXMOX_TOKEN_SECRET ?? '',
    verifyTls: bool(process.env.PROXMOX_VERIFY_TLS, true),
    pollIntervalMs: int(process.env.PROXMOX_POLL_INTERVAL_MS, 5000),
    enabled: !!(process.env.PROXMOX_HOST && process.env.PROXMOX_TOKEN_ID && process.env.PROXMOX_TOKEN_SECRET),
  },
  /** Dedicated mTLS listener for enrolled agents (Phase 2b). */
  agentTls: {
    enabled: bool(process.env.AGENT_TLS_ENABLED, true),
    port: int(process.env.AGENT_TLS_PORT, 4443),
    /** Port agents dial, when a container or NAT maps it to another number. */
    publicPort: int(process.env.AGENT_TLS_PUBLIC_PORT ?? process.env.AGENT_TLS_PORT, 4443),
    /** Optional https://host:port that agents dial instead of DASHBOARD_URL's host. */
    publicUrl: (process.env.AGENT_TLS_PUBLIC_URL ?? '').trim().replace(/\/+$/, ''),
  },
  docker: {
    enabled: bool(process.env.DOCKER_ENABLED, false),
    /** unix socket path, or a tcp://host:port DOCKER_HOST-style endpoint */
    host: process.env.DOCKER_HOST ?? '/var/run/docker.sock',
    pollIntervalMs: int(process.env.DOCKER_POLL_INTERVAL_MS, 10000),
    /** name pattern (case-insensitive substring) of the PVE guest that hosts Docker */
    hostGuest: process.env.DOCKER_HOST_GUEST ?? 'docker',
  },
};

/** Refuse configurations that are unsafe for the selected deployment profile. */
export function validateProductionConfig(): void {
  const errors: string[] = [];
  const encryptionKey = process.env.SECRET_ENCRYPTION_KEY ?? '';
  const initialPassword = process.env.ADMIN_INITIAL_PASSWORD ?? '';

  if (config.port > 65535) errors.push('PORT must be between 1 and 65535');
  if (initialPassword && initialPassword.length < 10) errors.push('ADMIN_INITIAL_PASSWORD must contain at least 10 characters');
  if (encryptionKey && encryptionKey.length < 32) errors.push('SECRET_ENCRYPTION_KEY must contain at least 32 characters; for an installation that has data, see "The encryption key" in PRODUCTION.md first');
  const proxmoxFields = [config.proxmox.host, config.proxmox.tokenId, config.proxmox.tokenSecret];
  if (proxmoxFields.some(Boolean) && !proxmoxFields.every(Boolean)) errors.push('Set all three PROXMOX_HOST, PROXMOX_TOKEN_ID and PROXMOX_TOKEN_SECRET values');

  if (config.agentTls.port > 65535 || config.agentTls.publicPort > 65535) errors.push('AGENT_TLS_PORT and AGENT_TLS_PUBLIC_PORT must be between 1 and 65535');
  if (config.agentTls.publicUrl) {
    let ok = false;
    try {
      const u = new URL(config.agentTls.publicUrl);
      ok = u.protocol === 'https:' && (u.pathname === '/' || u.pathname === '') && !u.search && !u.hash && !u.username;
    } catch { ok = false; }
    if (!ok) errors.push('AGENT_TLS_PUBLIC_URL must be an https://host[:port] origin without a path');
  }
  for (const [name, url] of [['VICTORIAMETRICS', config.victoriaMetrics.url], ['VICTORIALOGS', config.victoriaLogs.url]]) {
    if (!url) continue;
    let ok = false;
    try {
      const u = new URL(url);
      ok = (u.protocol === 'http:' || u.protocol === 'https:') && !u.search && !u.hash && !u.username && !u.password;
    } catch { ok = false; }
    if (!ok) errors.push(`${name}_URL must be an http(s) URL without credentials; use ${name}_USERNAME and ${name}_PASSWORD`);
  }
  if (config.logs.maxMb < 16) errors.push('LOG_HISTORY_MAX_MB must be at least 16');
  if (config.metricsExportToken && config.metricsExportToken.length < 24) errors.push('METRICS_EXPORT_TOKEN must contain at least 24 characters');
  if (config.demoResetAdmin && config.deploymentProfile !== 'development') {
    errors.push('DEMO_RESET_ADMIN is only allowed with DEPLOYMENT_PROFILE=development');
  }
  if (config.deploymentProfile !== 'development' && initialPassword === 'homelab-demo') {
    errors.push('the documented demo password cannot be used outside the development profile');
  }
  if (config.deploymentProfile === 'hardened') {
    if (config.mockMode) errors.push('MOCK_MODE must be false in the hardened profile');
    if (!config.cookieSecure) errors.push('COOKIE_SECURE must be true in the hardened profile');
    // A key that was moved to a file is random, or about to be replaced by a random one
    if (encryptionKey.length < 32 && !(encryptionKey === '' && fs.existsSync(path.join(config.dataDir, 'secrets.key')))) errors.push('SECRET_ENCRYPTION_KEY must contain at least 32 characters in the hardened profile');
    if (config.proxmox.enabled && !config.proxmox.verifyTls) {
      errors.push('PROXMOX_VERIFY_TLS must be true in the hardened profile');
    }
  }

  if (errors.length > 0) {
    throw new Error(`Unsafe deployment configuration:\n- ${errors.join('\n- ')}`);
  }
}
