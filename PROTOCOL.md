# Nexora Lab — Agent Protocol

Status: active (versioned migration defined in the Nexora workspace spec)
Source of truth: `nexora-workspace/docs/CORE-AGENT-PROTOCOL.md`

## Endpoints served

All under `/api/agent`, mounted at `backend/src/routes/agent.ts`. The agent-only endpoints are exempt from CSRF (they authenticate with a client certificate or an API-key header, not cookies).

They are served in two places:

- the **main port** (through nginx, `X-Agent-Key` authentication), and
- the **agent mTLS listener** (`AGENT_TLS_PORT`, default 4443, `backend/src/services/agentTls.ts`), which serves only the ingest routes and the stream, authenticates by client certificate, and requires TLS 1.3.

### Agent-facing

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| POST | `/enroll` | enrollment token (HMAC) | Trade a one-time token for an agent row, a client certificate and an API key. Main port only, 10/min/IP |
| POST | `/report` | certificate or `X-Agent-Key` | Telemetry (full report on first boot, deltas after) |
| POST | `/register` | certificate or `X-Agent-Key` | Host identity + capabilities |
| POST | `/events` | certificate or `X-Agent-Key` | Batched state-change events |
| POST | `/logs` | certificate or `X-Agent-Key` | Batch of log lines, from hosts with log shipping on |
| POST | `/cert/renew` | certificate or `X-Agent-Key` | Certify a new agent key (renewal, rotation, or a key-only agent's first certificate) |
| GET (upgrade) | `/stream` | certificate or `X-Agent-Key` | Persistent WebSocket, subprotocol `nexora.agent.v1` |

### Admin-facing (`/api/admin/agents`)

| Method | Path | Permission | Purpose |
|--------|------|------------|---------|
| GET | `/` | settings.view | List agents, with `stream: {connected, auth, since}`; key hashes are not returned |
| GET | `/pki` | settings.view | CA fingerprint and expiry, certificate lifetime, advertised mTLS endpoint |
| GET | `/enrollment-tokens` | settings.view | Last 100 tokens with status (`active`, `used`, `expired`, `revoked`); never the secret |
| POST | `/enrollment-tokens` | settings.manage | `{label?, ttlMinutes 5–10080, maxUses 1–1000}` → the token, shown once |
| DELETE | `/enrollment-tokens/:id` | settings.manage | Revoke a token |
| POST | `/:id/rotate-certificate` | settings.manage | Ask the agent for a new certificate; `{delivered}` says whether it was pushed over the stream |
| PUT | `/:id/require-mtls` | settings.manage | `{required}`: refuse the API key alone (409 if the agent has no certificate) |
| POST | `/` | settings.manage | Create an agent by hand (API key only) |
| DELETE | `/:id` | settings.manage | Delete an agent; its stream is closed with 4001 |
| POST | `/:id/accept-key` | settings.manage | Accept the operator's new identity key after a reinstall |
| POST | `/:id/rotate-key` | settings.manage | Rotate the API key; `{certificateRevoked}` says whether a certificate obtained with the old key was revoked |

### Legacy admin routes (`/api/agent`)

| Method | Path | Permission | Purpose |
|--------|------|------------|---------|
| GET | `/` | settings.view | List agents |
| POST | `/` | settings.manage | Create agent (generates `hl_*` API key) |
| DELETE | `/:id` | settings.manage | Delete agent + its events |
| POST | `/:id/rotate-key` | settings.manage | Rotate API key |
| POST | `/heartbeat-check` | settings.manage | Mark stale agents offline (>30 s) |
| GET | `/:id/events` | settings.view | Read agent events |

## Authentication

`authenticateAgent()` in `backend/src/routes/agent.ts` accepts, in order:

1. **Client certificate** (mTLS listener). The peer certificate must chain to the agent CA, its CN must be the agent id, and its SHA-256 fingerprint must equal `agents.cert_fingerprint` or `agents.cert_fingerprint_prev`. The first request with the current certificate clears the previous one.
2. **API key.** `X-Agent-Key` header, `hl_` prefix, SHA-256 hashed and matched against `agents.api_key_hash`. Plaintext keys are never stored. Key rotation produces a new hash; in-flight old keys are rejected once the row updates. When `agents.require_mtls = 1` the key alone is refused with `403 mtls_required`.

Each report records `last_auth` (`mtls` | `key`) and `last_transport` (`stream` | `http`).

## Agent CA

`backend/src/security/agentPki.ts` and `x509.ts`. The Core runs a private CA:

| Item | Value |
|------|-------|
| Algorithm | ECDSA P-384 with SHA-384 for the CA, server and client certificates |
| CA | `CN=Nexora Agent CA`, 25 years, created on first use; private key encrypted with the secrets key in `agent_pki` (re-encrypted on secret rotation) |
| Server certificate | `CN`/SAN `nexora-core`, minted in memory at every start. Agents pin the CA and verify the name `nexora-core`, so the listener works behind any IP or hostname |
| Client certificate | `CN=<agent id>`, clientAuth only, 90 days. Agents submit only a public key (P-384 SPKI); private keys never leave the host |

## Enrollment (`POST /enroll`, scheme `nexora-enroll-v1`)

A token looks like `nxe_<16 hex id>.<43-char base64url secret>`. The Core stores the secret encrypted, and the secret never crosses the network: both sides derive

```
authKey = HMAC-SHA256(secret, "nexora-enroll-v1 auth")
sealKey = HMAC-SHA256(secret, "nexora-enroll-v1 seal")
```

Request: `{scheme, tokenId, timestamp, nonce, hostId, hostName, publicKey, os?, hostType?, agentVersion?, signature}`, where `signature = base64url(HMAC(authKey, join("\n", scheme, tokenId, timestamp, nonce, hostId, hostName, publicKey)))`.

The Core checks the signature (constant time, with a dummy MAC for unknown ids), the clock skew (±5 min), the nonce (replays are refused), the token's expiry, revocation and use count, the public key (P-384 only), and that the host id isn't already enrolled. It then creates the agent row (status `pending`) in one transaction with the use count.

Response: `{agentId, hostId, caCertificate, certificate, sealedApiKey, mtlsPort, mtlsUrl, serverName, certExpiresAt, caFingerprint, proof}`.

- `sealedApiKey` = base64url(iv[12] ‖ AES-256-GCM(sealKey, apiKey, aad = nonce) ‖ tag[16]).
- `proof` = base64url(HMAC(authKey, join("\n", "nexora-enroll-v1 response", nonce, agentId, hostId, sha256hex(caCertificate), sha256hex(certificate), sealedApiKey, mtlsPort, mtlsUrl, serverName))).

Because the proof covers the CA, the agent can trust the CA it pins even over plain HTTP: anyone who could forge the proof would need the token.

| Status | Error | Meaning |
|--------|-------|---------|
| 401 | `enrollment_token_invalid` | Unknown token or bad signature |
| 400 | `enrollment_clock_skew` | Host clock more than 5 min off |
| 401 | `enrollment_replayed` | Nonce seen before |
| 410 | `enrollment_token_expired` | Expired, revoked or used up |
| 400 | `invalid_public_key` | Not a P-384 SPKI |
| 409 | `host_already_enrolled` | Delete the existing agent first |

## Certificate lifecycle (`POST /cert/renew`)

Body `{publicKey}` (strict). Returns `{agentId, certificate, caCertificate, caFingerprint, certExpiresAt, mtlsPort, mtlsUrl, serverName}`.

- The certificate that authenticated the call (or the current one, for a key-authenticated call) stays valid as `cert_fingerprint_prev` until the new one is first used, so a lost response can't lock an agent out.
- Agents renew 30 days before expiry, hourly checks.
- **Rotation**: an admin sets `rotate_requested_at`. The Core pushes `{"type":"rotate"}` on the stream, or adds `rotateCertificate: true` to the next report response. A successful renewal clears it.
- **Over the API key alone** the Core certifies only a first certificate, a replacement for an expired one, or an admin-requested rotation. Otherwise it answers `403 mtls_required_for_renewal`, so a leaked key can't mint a certificate while the agent holds a valid one.
- `agents.cert_origin` records what the certificate's lineage rests on: `enroll` (a token) or `key`. A renewal over mTLS keeps the origin; one over the key sets `key`. **Rotating the API key revokes `key`-origin certificates** (and clears Require mTLS for that agent), so access obtained through a leaked key ends with it. The agent then requests a new certificate with its new key. Enrolled certificates survive a key rotation.

## Stream (`/api/agent/stream`)

WebSocket, subprotocol `nexora.agent.v1` (required; 400 without it), JSON text frames, 4 MiB maximum. On the main port nginx proxies it (`frontend/nginx.conf`); on the mTLS listener it authenticates by certificate. A refused upgrade carries the HTTP status and JSON error of the equivalent HTTP request.

| Direction | Message | Purpose |
|-----------|---------|---------|
| Core → agent | `{"type":"welcome","agentId","heartbeatMs","auth"}` | Sent on connect |
| Core → agent | `{"type":"ping","ts"}` / agent → `{"type":"pong","ts"}` | Every 20 s; the Core closes an idle stream after 65 s |
| agent → Core | `{"type":"report"\|"events"\|"logs","id","payload"}` | Same body as the HTTP endpoint |
| Core → agent | `{"type":"ack","id","status","body"}` | HTTP-equivalent status and body |
| Core → agent | `{"type":"collect"}` | Report now |
| Core → agent | `{"type":"rotate"}` | Renew the certificate |
| agent → Core | `{"type":"op.ready","ready"}` | The operator on that host is there, is gone, or allows something else |
| both | `op.open`, `op.data`, `op.close` with `ch` | A sealed channel to the operator (see [Actions](#actions-op)) |

One stream per agent: a new one replaces the old (close 4000). Deleting the agent, rotating its key or requiring mTLS re-checks the credential and closes with 4001 if it no longer holds; each report, events and logs message is re-checked too. Rate limit: 100 messages per 10 s.

| Close | Meaning |
|-------|---------|
| 4000 | Replaced by a newer connection |
| 4001 | Credentials revoked |
| 4002 | Idle |

## Actions (`op.*`)

Everything done to a host goes through the operator, a separate root service of the agent, over sealed channels in the stream. The wire format is in the Agent's [docs/PROTOCOL.md](https://github.com/johnvexcoder/nexora-agent/blob/main/docs/PROTOCOL.md#actions-the-operator-go-agent). The Core's side is `backend/src/operate/channel.ts`:

- The Core signs each request with a command key whose certificate (`nexora-command`, code signing) comes from the agent CA. The private key is stored encrypted, like the CA's.
- It pins the operator's identity key at the first contact (`backend/src/operate/operators.ts`). A different key later stops all actions on that host until an administrator accepts it under Settings → Agents.
- Relayed frames don't count toward the 100 messages per 10 s; output is limited by credit instead.

## Ingestion behavior (`POST /report`)

Zod-validated (`AgentReportSchema`, `.passthrough()`). Steps:

1. **Flat metric extraction** (`extractFlatMetrics`): `plugins[].data` keys map to the `agents` table columns for quick dashboard display (cpu, ram, disk, net, temp, containers, tags, etc.). Missing `undefined` fields fall back to previously stored values — a missing metric is never forced to zero.
2. **Delta merge**: incoming `plugins[]` replace-by-plugin into stored `plugins_json`.
3. **Capabilities** stored to `capabilities_json`.
4. **Container state-change detection**: stopped/started/added containers generate notifications.
5. Single `UPDATE` marking `status='online'`, `last_report_at=now`.

## Ingestion behavior (`POST /register`)

Zod-validated (`AgentRegistrationSchema`, `.strict()`). Persists identity fields (host_name, ip, os, host_type, machine_id, mac, virt_type, hypervisor), `capabilities_json`, and `agent_version`. The agent row must pre-exist (created by admin); registration claims it.

## Ingestion behavior (`POST /events`)

Zod-validated (`AgentEventsSchema`, `.strict()`). Verifies `body.hostId === agent.host_id` (else `403 agent_identity_mismatch`). Dedupes by composite key `{agent_id}:{event.id}` via `INSERT OR IGNORE` inside a transaction. Responds `{ ok: true, accepted: N }`.

## Ingestion behavior (`POST /logs`)

```json
{
  "hostId": "agent-0123456789ab",
  "streams": [
    { "source": "journal", "unit": "ssh" },
    { "source": "container", "container": "web", "image": "nginx:1.29", "project": "shop", "service": "web" }
  ],
  "entries": [[0, 1798300000123456, 6, "Accepted publickey for lab"], [1, 1798300000200000, 3, "upstream timed out"]],
  "status": { "journal": "ok", "containers": "ok" }
}
```

- An entry is `[index into streams, Unix time in microseconds, syslog severity 0-7, message]`. At most 1000 entries and 1000 streams.
- `status` says how each source is doing: `ok`, `off`, `denied` (no permission), `unavailable` (no journal or engine) or `error`. A batch may carry only a status.
- Answers `{ ok, accepted, duplicates, expired }`. Batches may be repeated: lines already stored are skipped. Lines older than the retention are dropped.
- `hostId` must be the agent's own, else `403 agent_identity_mismatch`. A batch the Core can't read gets `422`, and the agent skips it. Agents take `400`, `404` and other schema errors to mean a Core without log support and ask again later, so a batch that is valid JSON never gets `400`.

Code: `backend/src/logs/ingest.ts`. The lines go to `logs.db`, never to `homelab.db`.

## Offline detection

`POST /heartbeat-check` flips `online` agents to `offline` when `last_report_at` is older than 30 s. `AgentMetricsProvider` reconciles agent rows when constructing `MetricSnapshot[]`.

## Versioning contract

Current wire format is **v0, implicit** — the Core derives format from convention, not from an explicit `protocolVersion`. The `X-Agent-Version` header is sent by the Agent but is not currently read by the ingest routes.

The Nexora target is a **versioned v1 envelope**:

```json
{ "protocolVersion": 1, "agentVersion": "…", "nodeId": "…", "hostname": "…", "timestamp": 1234567890, "payload": { … } }
```

Backward-compatibility rules that the Core must honor:

1. Requests without `protocolVersion` (or `X-Protocol-Version`) are v0 — accept as today, forever during migration.
2. The Core must not reject requests that carry an explicit `protocolVersion`; schemas already tolerate it where `.passthrough()` and are explicitly widened for the `.strict()` schemas to accept an optional `protocolVersion` integer.
3. Unknown future versions are accepted but not acted on beyond logging (no silent reinterpretation).
4. Missing metrics stay distinct from zero — never reinterpret `null`/absent as `0`.

Required backward-compatibility adapters (identified):

| Adapter | Where | Status |
|---------|-------|--------|
| Accept optional `protocolVersion` in strict schemas (register/events) | `backend/src/routes/agent.ts` | readied in this task |
| Parse `X-Protocol-Version` header to select parser | agent routes (future) | pending — gated behind agent adoption |
| Unwrap v1 `payload` and reuse existing v0 handlers | agent routes (future) | pending |
| Persist negotiated protocol version / deprecation log for v0 | agent routes (future) | pending |
| Mirror agent protocols through `AgentMetricsProvider` unmodified | provider layer | no change needed |

See `docs/CURRENT-CORE-ARCHITECTURE.md` §7 for the audit snapshot of this
surface.
