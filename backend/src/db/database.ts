import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from '../config';
import type { MetricSnapshot } from '../types';

let db: Database.Database | null = null;

export interface MetricRow {
  id: number;
  server_id: string;
  ts: number;
  cpu: number;
  ram_used_gb: number;
  ram_total_gb: number;
  disk_used_gb: number;
  disk_total_gb: number;
  temp_c: number;
  net_up_mbps: number;
  net_down_mbps: number;
  load: number;
  uptime_seconds: number;
  processes: number;
  status: string;
  simulated: number;
}

export interface NotificationRow {
  id: string;
  title: string;
  message: string;
  severity: string;
  timestamp: number;
  read: number;
  server_id: string | null;
  incident_id: number | null;
}

/** Files from before Nexora looked after this may be readable for everybody on the machine. */
function closeToOthers(dir: string): void {
  for (const name of fs.readdirSync(dir)) {
    if (!/\.db(-wal|-shm)?$|^secrets\.key|^\.admin-initial/.test(name)) continue;
    try {
      const file = path.join(dir, name);
      const { mode } = fs.statSync(file);
      if (mode & 0o077) fs.chmodSync(file, mode & 0o700);
    } catch {
      // On a volume that knows no permissions
    }
  }
}

export function getDb(): Database.Database {
  if (db) return db;

  const dataDir = config.dataDir;
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  closeToOthers(dataDir);

  try {
    fs.accessSync(dataDir, fs.constants.W_OK);
    db = new Database(path.join(dataDir, 'homelab.db'));
  } catch (err) {
    throw new Error(`Cannot open Nexora Lab database in ${dataDir}. The runtime user must own the data directory and database files; see PRODUCTION.md volume-permission recovery.`, { cause: err });
  }
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');

  migrate(db);
  return db;
}

export function dbFilePath(): string {
  return path.join(config.dataDir, 'homelab.db');
}

/** Close the live handle (used by restore/repair). Re-opened lazily. */
export function closeDb(): void {
  if (db) {
    try {
      db.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      // ignore
    }
    db.close();
    db = null;
  }
}

function migrate(database: Database.Database): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS metrics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      server_id TEXT NOT NULL,
      ts INTEGER NOT NULL,
      cpu REAL NOT NULL,
      ram_used_gb REAL NOT NULL,
      ram_total_gb REAL NOT NULL,
      disk_used_gb REAL NOT NULL,
      disk_total_gb REAL NOT NULL,
      temp_c REAL NOT NULL,
      net_up_mbps REAL NOT NULL,
      net_down_mbps REAL NOT NULL,
      load REAL NOT NULL,
      uptime_seconds REAL NOT NULL,
      processes INTEGER NOT NULL,
      status TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_metrics_server_ts ON metrics(server_id, ts);
    CREATE INDEX IF NOT EXISTS idx_metrics_ts ON metrics(ts);

    -- 5-minute averages and peaks, kept far longer than the raw samples.
    -- Averages cover only samples taken while the host was up; NULL = not measured.
    CREATE TABLE IF NOT EXISTS metrics_rollup (
      server_id TEXT NOT NULL,
      ts INTEGER NOT NULL,
      n INTEGER NOT NULL,
      up_n INTEGER NOT NULL,
      cpu REAL, cpu_max REAL,
      ram REAL, ram_max REAL,
      disk REAL, disk_max REAL,
      temp REAL, temp_max REAL,
      net_down REAL, net_down_max REAL,
      net_up REAL, net_up_max REAL,
      load REAL, load_max REAL,
      simulated INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (server_id, ts)
    ) WITHOUT ROWID;

    -- How far the VictoriaMetrics exporter has copied the tables above.
    CREATE TABLE IF NOT EXISTS metrics_export (
      target TEXT PRIMARY KEY,
      last_id INTEGER NOT NULL,
      last_ts INTEGER NOT NULL
    );

    -- Log searches people named and kept. The logs themselves are in logs.db.
    CREATE TABLE IF NOT EXISTS log_queries (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      query TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    -- Alerting. 'simulated' separates what the demo made from the real thing;
    -- every query filters on it, and going live deletes the demo's rows.
    CREATE TABLE IF NOT EXISTS alert_rules (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      severity TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      condition TEXT NOT NULL,
      hosts TEXT NOT NULL DEFAULT '[]',
      except_hosts INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      simulated INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    -- status: open, acknowledged or resolved. notify_at is set while a message
    -- about the incident is due.
    CREATE TABLE IF NOT EXISTS incidents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      severity TEXT NOT NULL,
      status TEXT NOT NULL,
      opened_at INTEGER NOT NULL,
      last_alert_at INTEGER NOT NULL,
      acknowledged_at INTEGER,
      acknowledged_by TEXT,
      resolved_at INTEGER,
      resolved_by TEXT,
      notify_at INTEGER,
      notified_at INTEGER,
      notified_severity TEXT,
      simulated INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_incidents_open ON incidents(status, opened_at);

    -- One row per time a rule fired for a host (and container).
    CREATE TABLE IF NOT EXISTS alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rule_id TEXT NOT NULL,
      rule_name TEXT NOT NULL,
      host TEXT NOT NULL,
      host_name TEXT NOT NULL,
      resource TEXT NOT NULL DEFAULT '',
      severity TEXT NOT NULL,
      summary TEXT NOT NULL,
      value REAL,
      started_at INTEGER NOT NULL,
      fired_at INTEGER NOT NULL,
      resolved_at INTEGER,
      resolution TEXT,
      muted INTEGER NOT NULL DEFAULT 0,
      incident_id INTEGER REFERENCES incidents(id) ON DELETE CASCADE,
      simulated INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_firing ON alerts(rule_id, host, resource) WHERE resolved_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_alerts_incident ON alerts(incident_id);
    CREATE INDEX IF NOT EXISTS idx_alerts_fired ON alerts(fired_at);

    CREATE TABLE IF NOT EXISTS incident_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
      ts INTEGER NOT NULL,
      kind TEXT NOT NULL,
      actor TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_incident_events ON incident_events(incident_id, ts);

    -- Silences (from now for a while) and maintenance windows (planned, may repeat).
    CREATE TABLE IF NOT EXISTS alert_mutes (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      hosts TEXT NOT NULL DEFAULT '[]',
      rules TEXT NOT NULL DEFAULT '[]',
      starts_at INTEGER NOT NULL,
      ends_at INTEGER,
      repeat TEXT,
      simulated INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );

    -- Which incidents a channel hears about. Channels are rows in integrations.
    CREATE TABLE IF NOT EXISTS alert_routes (
      channel_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL,
      min_severity TEXT NOT NULL,
      hosts TEXT NOT NULL DEFAULT '[]',
      resolved INTEGER NOT NULL,
      system INTEGER NOT NULL,
      repeat_minutes INTEGER NOT NULL
    );

    -- Messages on their way out, so a restart or an outage loses none.
    CREATE TABLE IF NOT EXISTS alert_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel_id TEXT NOT NULL,
      incident_id INTEGER REFERENCES incidents(id) ON DELETE CASCADE,
      event TEXT NOT NULL,
      message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      next_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      done_at INTEGER,
      error TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_deliveries_pending ON alert_deliveries(channel_id, id) WHERE status = 'pending';
    CREATE INDEX IF NOT EXISTS idx_deliveries_incident ON alert_deliveries(incident_id);

    -- Containers that were seen running. stopped_at is set once they no longer are.
    CREATE TABLE IF NOT EXISTS alert_containers (
      host TEXT NOT NULL,
      name TEXT NOT NULL,
      stopped_at INTEGER,
      PRIMARY KEY (host, name)
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      severity TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      read INTEGER NOT NULL DEFAULT 0,
      server_id TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_notifications_ts ON notifications(timestamp DESC);

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'VIEWER',
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      password_updated_at INTEGER,
      two_factor_enabled INTEGER NOT NULL DEFAULT 0,
      totp_secret TEXT,
      recovery_codes TEXT,
      disabled INTEGER NOT NULL DEFAULT 0,
      must_change_password INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_login_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      user_id TEXT NOT NULL,
      ip TEXT,
      user_agent TEXT,
      created_at INTEGER NOT NULL,
      last_active_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      user_id TEXT,
      username TEXT,
      role TEXT,
      ip TEXT,
      user_agent TEXT,
      action TEXT NOT NULL,
      target TEXT,
      result TEXT NOT NULL,
      details TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_logs(ts DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_logs(username);
    CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_logs(action);

    CREATE TABLE IF NOT EXISTS integrations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,
      configured INTEGER NOT NULL DEFAULT 0,
      config TEXT,
      secrets TEXT,
      status TEXT NOT NULL DEFAULT 'disabled',
      last_success_at INTEGER,
      last_error_at INTEGER,
      last_error TEXT,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS config_snapshots (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      note TEXT,
      created_at INTEGER NOT NULL,
      created_by TEXT,
      data TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS backups (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      file TEXT NOT NULL,
      size INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      status TEXT NOT NULL,
      note TEXT
    );

    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      host_id TEXT NOT NULL UNIQUE,
      host_name TEXT NOT NULL,
      ip TEXT NOT NULL DEFAULT '',
      api_key_prefix TEXT NOT NULL,
      api_key_hash TEXT NOT NULL,
      os TEXT NOT NULL DEFAULT '',
      cpu_cores INTEGER NOT NULL DEFAULT 0,
      ram_total_gb REAL NOT NULL DEFAULT 0,
      host_type TEXT NOT NULL DEFAULT 'unknown',
      cpu_usage REAL NOT NULL DEFAULT 0,
      ram_used_gb REAL NOT NULL DEFAULT 0,
      disk_used_gb REAL NOT NULL DEFAULT 0,
      disk_total_gb REAL NOT NULL DEFAULT 0,
      net_down_mbps REAL NOT NULL DEFAULT 0,
      net_up_mbps REAL NOT NULL DEFAULT 0,
      uptime_seconds INTEGER NOT NULL DEFAULT 0,
      temp_c REAL,
      load_1 REAL NOT NULL DEFAULT 0,
      containers_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending',
      last_report_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agents_host_id ON agents(host_id);
  `);

  // Incremental column migrations (safe on pre-existing databases).
  const metricColumns = database.prepare('PRAGMA table_info(metrics)').all() as Array<{ name: string }>;
  if (!metricColumns.some((c) => c.name === 'simulated')) {
    database.exec('ALTER TABLE metrics ADD COLUMN simulated INTEGER NOT NULL DEFAULT 0');
  }

  const notificationColumns = database.prepare('PRAGMA table_info(notifications)').all() as Array<{ name: string }>;
  if (!notificationColumns.some((c) => c.name === 'incident_id')) {
    database.exec('ALTER TABLE notifications ADD COLUMN incident_id INTEGER');
  }

  const userColumns = database.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  const hasColumn = (name: string) => userColumns.some((c) => c.name === name);
  if (!hasColumn('email')) database.exec('ALTER TABLE users ADD COLUMN email TEXT');
  if (!hasColumn('security_questions')) database.exec('ALTER TABLE users ADD COLUMN security_questions TEXT');
  if (!hasColumn('email_otp_enabled')) {
    database.exec('ALTER TABLE users ADD COLUMN email_otp_enabled INTEGER NOT NULL DEFAULT 0');
  }

  // Accounts that came through single sign-on have no password of their own.
  if (!hasColumn('no_password')) database.exec('ALTER TABLE users ADD COLUMN no_password INTEGER NOT NULL DEFAULT 0');
  database.exec(`
    CREATE TABLE IF NOT EXISTS sso_identities (
      issuer TEXT NOT NULL,
      subject TEXT NOT NULL,
      user_id TEXT NOT NULL,
      managed INTEGER NOT NULL DEFAULT 0,  -- made by signing in: the provider decides about the role
      label TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      last_login_at INTEGER NOT NULL,
      PRIMARY KEY (issuer, subject)
    );
    CREATE INDEX IF NOT EXISTS idx_sso_identities_user ON sso_identities(user_id);
  `);

  // Agent table incremental migrations (v2 plugin support).
  const agentColumns = database.prepare('PRAGMA table_info(agents)').all() as Array<{ name: string }>;
  const hasAgentCol = (name: string) => agentColumns.some((c) => c.name === name);
  if (!hasAgentCol('plugins_json')) database.exec("ALTER TABLE agents ADD COLUMN plugins_json TEXT NOT NULL DEFAULT '[]'");
  if (!hasAgentCol('capabilities_json')) database.exec("ALTER TABLE agents ADD COLUMN capabilities_json TEXT NOT NULL DEFAULT '[]'");
  if (!hasAgentCol('agent_version')) database.exec("ALTER TABLE agents ADD COLUMN agent_version TEXT NOT NULL DEFAULT '1.0.0'");
  if (!hasAgentCol('process_count')) database.exec("ALTER TABLE agents ADD COLUMN process_count INTEGER NOT NULL DEFAULT 0");
  if (!hasAgentCol('container_count')) database.exec("ALTER TABLE agents ADD COLUMN container_count INTEGER NOT NULL DEFAULT 0");
  if (!hasAgentCol('running_count')) database.exec("ALTER TABLE agents ADD COLUMN running_count INTEGER NOT NULL DEFAULT 0");
  if (!hasAgentCol('unhealthy_count')) database.exec("ALTER TABLE agents ADD COLUMN unhealthy_count INTEGER NOT NULL DEFAULT 0");
  if (!hasAgentCol('vm_id')) database.exec("ALTER TABLE agents ADD COLUMN vm_id TEXT");
  if (!hasAgentCol('parent_ip')) database.exec("ALTER TABLE agents ADD COLUMN parent_ip TEXT");
  if (!hasAgentCol('virt_type')) database.exec("ALTER TABLE agents ADD COLUMN virt_type TEXT");
  if (!hasAgentCol('machine_id')) database.exec("ALTER TABLE agents ADD COLUMN machine_id TEXT NOT NULL DEFAULT ''");
  if (!hasAgentCol('mac_address')) database.exec("ALTER TABLE agents ADD COLUMN mac_address TEXT NOT NULL DEFAULT ''");
  if (!hasAgentCol('host_type_detected')) database.exec("ALTER TABLE agents ADD COLUMN host_type_detected TEXT NOT NULL DEFAULT ''");
  if (!hasAgentCol('hypervisor')) database.exec("ALTER TABLE agents ADD COLUMN hypervisor TEXT NOT NULL DEFAULT ''");
  if (!hasAgentCol('tags_json')) database.exec("ALTER TABLE agents ADD COLUMN tags_json TEXT NOT NULL DEFAULT '{}'");
  // Phase 2b: enrollment, mTLS client certificates and the stream channel.
  if (!hasAgentCol('cert_fingerprint')) database.exec("ALTER TABLE agents ADD COLUMN cert_fingerprint TEXT NOT NULL DEFAULT ''");
  if (!hasAgentCol('cert_fingerprint_prev')) database.exec("ALTER TABLE agents ADD COLUMN cert_fingerprint_prev TEXT NOT NULL DEFAULT ''");
  if (!hasAgentCol('cert_expires_at')) database.exec('ALTER TABLE agents ADD COLUMN cert_expires_at INTEGER');
  if (!hasAgentCol('enrolled_at')) database.exec('ALTER TABLE agents ADD COLUMN enrolled_at INTEGER');
  if (!hasAgentCol('require_mtls')) database.exec('ALTER TABLE agents ADD COLUMN require_mtls INTEGER NOT NULL DEFAULT 0');
  if (!hasAgentCol('rotate_requested_at')) database.exec('ALTER TABLE agents ADD COLUMN rotate_requested_at INTEGER');
  if (!hasAgentCol('last_auth')) database.exec("ALTER TABLE agents ADD COLUMN last_auth TEXT NOT NULL DEFAULT ''");
  if (!hasAgentCol('last_transport')) database.exec("ALTER TABLE agents ADD COLUMN last_transport TEXT NOT NULL DEFAULT ''");
  // What the current certificate's lineage rests on: 'enroll' (a token) or
  // 'key' (the API key alone). Rotating the key revokes 'key' certificates.
  if (!hasAgentCol('cert_origin')) database.exec("ALTER TABLE agents ADD COLUMN cert_origin TEXT NOT NULL DEFAULT ''");
  database.exec(`
    CREATE TABLE IF NOT EXISTS agent_enrollment_tokens (
      id TEXT PRIMARY KEY,
      secret_enc TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      max_uses INTEGER NOT NULL DEFAULT 1,
      uses INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER NOT NULL,
      created_by TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      last_used_at INTEGER,
      revoked_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS agent_pki (
      name TEXT PRIMARY KEY,
      cert_pem TEXT NOT NULL,
      key_enc TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);

  // Agent events table.
  database.exec(`
    CREATE TABLE IF NOT EXISTS agent_events (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      severity TEXT NOT NULL DEFAULT 'info',
      plugin TEXT NOT NULL,
      resource TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL DEFAULT '',
      previous_state TEXT NOT NULL DEFAULT '',
      current_state TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_agent_events_agent_id ON agent_events(agent_id);
    CREATE INDEX IF NOT EXISTS idx_agent_events_timestamp ON agent_events(timestamp);
  `);

  // Actions, terminals, runbooks and updates (src/operate).
  const sessionColumns = database.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>;
  if (!sessionColumns.some((c) => c.name === 'step_up_at')) database.exec('ALTER TABLE sessions ADD COLUMN step_up_at INTEGER');
  database.exec(`
    CREATE TABLE IF NOT EXISTS operators (
      agent_id TEXT PRIMARY KEY,
      key TEXT NOT NULL,          -- the host's identity key as first seen
      new_key TEXT,               -- another one that turned up since
      description TEXT,           -- JSON: what the host allows and has
      seen_at INTEGER NOT NULL,
      FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS operations (
      id TEXT PRIMARY KEY,
      action TEXT NOT NULL,
      host TEXT NOT NULL,
      host_name TEXT NOT NULL,
      agent_id TEXT NOT NULL DEFAULT '',
      args TEXT NOT NULL,
      label TEXT NOT NULL,
      status TEXT NOT NULL,       -- running, ok, failed, unknown
      message TEXT NOT NULL DEFAULT '',
      exit INTEGER,
      output BLOB,
      output_from INTEGER NOT NULL DEFAULT 0,
      by TEXT NOT NULL,
      run_id INTEGER,
      created_at INTEGER NOT NULL,
      ended_at INTEGER,
      simulated INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_operations_created ON operations(created_at);
    CREATE INDEX IF NOT EXISTS idx_operations_running ON operations(status) WHERE status = 'running';
    CREATE TABLE IF NOT EXISTS host_updates (
      host TEXT PRIMARY KEY,
      list TEXT NOT NULL,         -- JSON: manager, packages, restart
      checked_at INTEGER NOT NULL,
      simulated INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS runbooks (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,  -- whether its triggers start it
      book TEXT NOT NULL,         -- JSON
      updated_by TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      triggered_at INTEGER,       -- last start by a trigger, or when it was switched on
      simulated INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      runbook_id TEXT,
      name TEXT NOT NULL,
      cause TEXT NOT NULL,        -- manual, schedule, alert, rollout
      alert_id INTEGER,
      status TEXT NOT NULL,       -- approval, running, ok, failed, cancelled
      message TEXT NOT NULL DEFAULT '',
      steps TEXT NOT NULL,        -- JSON: the steps as they were when it started
      state TEXT NOT NULL,        -- JSON: how far each host is
      by TEXT NOT NULL,
      approved_by TEXT,
      created_at INTEGER NOT NULL,
      ended_at INTEGER,
      simulated INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_runs_created ON runs(created_at);
    CREATE INDEX IF NOT EXISTS idx_runs_open ON runs(status) WHERE status IN ('approval', 'running');
    CREATE TABLE IF NOT EXISTS terminal_sessions (
      id TEXT PRIMARY KEY,
      host TEXT NOT NULL,
      host_name TEXT NOT NULL,
      container TEXT NOT NULL DEFAULT '',
      login TEXT NOT NULL DEFAULT '',
      user_id TEXT NOT NULL,
      by TEXT NOT NULL,
      ip TEXT NOT NULL DEFAULT '',
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      ending TEXT NOT NULL DEFAULT '',
      recording INTEGER NOT NULL DEFAULT 0,
      simulated INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_terminal_sessions_started ON terminal_sessions(started_at);
  `);

  // Dashboards, wallboards and the status page (src/boards).
  database.exec(`
    CREATE TABLE IF NOT EXISTS boards (
      id TEXT PRIMARY KEY,
      owner_id TEXT,              -- null once that person is gone
      shared INTEGER NOT NULL DEFAULT 0,
      name TEXT NOT NULL,
      board TEXT NOT NULL,        -- JSON
      version INTEGER NOT NULL DEFAULT 1,
      updated_by TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      simulated INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_boards_owner ON boards(owner_id);
    CREATE TABLE IF NOT EXISTS walls (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      wall TEXT NOT NULL,         -- JSON: name, boards, seconds, theme
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      seen_at INTEGER,
      simulated INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS status_days (
      item TEXT NOT NULL,         -- what the status page watches, e.g. container:nas/plex
      day TEXT NOT NULL,          -- in the page's time zone
      good REAL NOT NULL,         -- minutes it worked
      total REAL NOT NULL,        -- minutes it was looked at
      simulated INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (item, day, simulated)
    );
  `);

  // API tokens (src/security/tokens.ts)
  database.exec(`
    CREATE TABLE IF NOT EXISTS api_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      prefix TEXT NOT NULL,       -- how it begins, to tell them apart
      hash TEXT NOT NULL UNIQUE,
      scopes TEXT NOT NULL,       -- JSON
      created_at INTEGER NOT NULL,
      expires_at INTEGER,
      last_used_at INTEGER,
      last_ip TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  // Where copies of this database go (src/copies)
  database.exec(`
    CREATE TABLE IF NOT EXISTS copy_storages (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,         -- folder, s3, webdav, sftp
      config TEXT NOT NULL,       -- JSON
      secrets TEXT,               -- JSON, encrypted
      plan TEXT NOT NULL,         -- JSON: how often, how long to keep, how often to test
      enabled INTEGER NOT NULL DEFAULT 1,
      state TEXT NOT NULL,        -- JSON: how it went, and what is there
      created_at INTEGER NOT NULL,
      simulated INTEGER NOT NULL DEFAULT 0
    );
  `);

  // Sites (src/sites)
  database.exec(`
    CREATE TABLE IF NOT EXISTS agent_places (
      place    TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      since    INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sites (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      simulated INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS site_hosts (
      host TEXT PRIMARY KEY,
      site_id TEXT NOT NULL,
      FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
    );
  `);

  // Browsers that get notifications (src/push)
  database.exec(`
    CREATE TABLE IF NOT EXISTS push_devices (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      session_id TEXT NOT NULL,   -- signing that one out ends the notifications
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      label TEXT NOT NULL,
      wishes TEXT NOT NULL,       -- JSON
      created_at INTEGER NOT NULL,
      last_sent_at INTEGER,
      error TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_push_devices_user ON push_devices(user_id);
  `);

  // The copilot and AI agents (src/ai)
  database.exec(`
    CREATE TABLE IF NOT EXISTS ai_connections (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,     -- anthropic, openai, ollama, … (ai/providers)
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      model TEXT NOT NULL,
      key TEXT,                   -- encrypted
      active INTEGER NOT NULL DEFAULT 0,
      test TEXT,                  -- JSON: how the last test of exactly these settings went
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ai_chats (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      messages TEXT NOT NULL,     -- JSON
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      simulated INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_ai_chats_user ON ai_chats(user_id, updated_at);
    CREATE TABLE IF NOT EXISTS ai_suggestions (
      id TEXT PRIMARY KEY,
      what TEXT NOT NULL,         -- JSON: the action or the runbook
      label TEXT NOT NULL,
      reason TEXT NOT NULL,
      by TEXT NOT NULL,
      source TEXT NOT NULL,
      status TEXT NOT NULL,       -- open, approved, dismissed, expired
      decided_by TEXT,
      decided_at INTEGER,
      outcome TEXT,               -- id of the operation or number of the run
      created_at INTEGER NOT NULL,
      simulated INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_ai_suggestions_created ON ai_suggestions(created_at);
    CREATE TABLE IF NOT EXISTS incident_summaries (
      incident_id INTEGER PRIMARY KEY,
      text TEXT NOT NULL,
      model TEXT NOT NULL,
      state TEXT NOT NULL,        -- what the incident looked like then
      from_logs INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (incident_id) REFERENCES incidents(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS digests (
      day TEXT NOT NULL,
      digest TEXT NOT NULL,       -- JSON
      created_at INTEGER NOT NULL,
      simulated INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, simulated)
    );
    CREATE TABLE IF NOT EXISTS ai_questions (
      user_id TEXT NOT NULL,
      at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ai_questions_user ON ai_questions(user_id, at);
    CREATE TABLE IF NOT EXISTS ai_usage (
      day TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      requests INTEGER NOT NULL DEFAULT 0,
      input INTEGER NOT NULL DEFAULT 0,
      output INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, connection_id)
    );
  `);
}

let lastPruneAt = 0;

/** Raw samples are kept this long; older history lives in `metrics_rollup`. */
export function rawRetentionMs(): number {
  return Math.max(24, config.historyRetentionHours) * 3_600_000;
}

/**
 * Persist a batch of snapshots in one transaction. Demo telemetry is flagged,
 * so it can be told apart from (and never exported as) real history.
 */
export function insertMetrics(snapshots: MetricSnapshot[], simulated = config.mockMode): void {
  const database = getDb();
  const stmt = database.prepare(`
    INSERT INTO metrics
      (server_id, ts, cpu, ram_used_gb, ram_total_gb, disk_used_gb, disk_total_gb,
       temp_c, net_up_mbps, net_down_mbps, load, uptime_seconds, processes, status, simulated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const flag = simulated ? 1 : 0;
  const tx = database.transaction((rows: MetricSnapshot[]) => {
    for (const s of rows) {
      stmt.run(
        s.serverId, s.timestamp, s.cpu, s.ramUsedGb, s.ramTotalGb,
        s.diskUsedGb, s.diskTotalGb, s.tempC, s.netUpMbps, s.netDownMbps,
        s.load, s.uptimeSeconds, s.processes, s.status, flag,
      );
    }
  });
  tx(snapshots);

  // Periodic TTL pruning (once every hour) to prevent unbounded DB growth
  const now = Date.now();
  if (now - lastPruneAt > 3600_000) {
    lastPruneAt = now;
    try {
      database.prepare(`DELETE FROM metrics WHERE ts < ?`).run(now - rawRetentionMs());
      database.prepare(`DELETE FROM metrics_rollup WHERE ts < ?`).run(now - config.historyRollupDays * 86_400_000);
    } catch {
      // ignore pruning errors during recovery/backup
    }
  }
}

export function insertNotification(notification: NotificationRow): void {
  const database = getDb();
  database
    .prepare(
      `INSERT OR IGNORE INTO notifications (id, title, message, severity, timestamp, read, server_id, incident_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      notification.id,
      notification.title,
      notification.message,
      notification.severity,
      notification.timestamp,
      notification.read,
      notification.server_id,
      notification.incident_id,
    );
}

export function getNotifications(limit: number, offset = 0): NotificationRow[] {
  const database = getDb();
  return database
    .prepare(
      `SELECT * FROM notifications ORDER BY timestamp DESC LIMIT ? OFFSET ?`,
    )
    .all(limit, offset) as NotificationRow[];
}

/** Demo examples have no place in the feed of a real lab. */
export function purgeSeedNotifications(): void {
  getDb().prepare(`DELETE FROM notifications WHERE id LIKE 'ntf-seed-%' OR id LIKE 'ntf-demo-%'`).run();
}

export function getUnreadCount(): number {
  const database = getDb();
  const row = database.prepare(`SELECT COUNT(*) as c FROM notifications WHERE read = 0`).get() as { c: number };
  return row.c;
}

export function markNotificationsRead(ids: string[]): void {
  const database = getDb();
  const tx = database.transaction((list: string[]) => {
    const stmt = database.prepare(`UPDATE notifications SET read = 1 WHERE id = ?`);
    for (const id of list) stmt.run(id);
  });
  tx(ids);
}

export function markAllNotificationsRead(): void {
  getDb().prepare(`UPDATE notifications SET read = 1`).run();
}

export function countMetrics(): number {
  const database = getDb();
  const row = database.prepare(`SELECT COUNT(*) as c FROM metrics`).get() as { c: number };
  return row.c;
}
