# Nexora Lab installation and operations

## Support and release status

Target: a single Linux host with Docker Engine and Compose v2 (`docker compose`), on x86-64 or ARM64. Debian/Ubuntu with systemd are the primary clean-host acceptance targets. ARM64, SELinux hosts and rootless Docker need their own acceptance run before support is claimed. Docker Desktop is useful for development but does not make macOS/Windows hosts supported telemetry targets. Allow roughly 2 GB RAM and 5 GB free disk for an initial small installation, then size storage for telemetry retention and backups.

Install Git, OpenSSL, curl, Docker Engine and its Compose plugin using your distribution/provider instructions. Verify `docker version`, `docker compose version`, available disk and clock synchronization. Access to Docker is effectively administrator access to the host. Native Node is not needed for Compose builds. Builds require access to the npm and container registries.

This candidate has **not** passed the full clean-host release gate. Use [RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md) before promoting a tag. There are no assumed prepublished Nexora Lab container images.

## Clean installation

Use an actual reviewed release tag; `YOUR_REVIEWED_TAG` is a placeholder, not a published release.

```sh
git clone https://github.com/johnvexcoder/nexora-lab.git nexora-lab
cd nexora-lab
git fetch --tags
git checkout YOUR_REVIEWED_TAG
cp .env.example .env
chmod 600 .env
openssl rand -base64 48
```

Copy the generated value into `SECRET_ENCRYPTION_KEY`. Keep it with your off-host backup secrets. Configure:

```dotenv
DEPLOYMENT_PROFILE=lan
MOCK_MODE=false
DEMO_RESET_ADMIN=false
DASHBOARD_BIND_ADDRESS=127.0.0.1
DASHBOARD_PORT=3000
AGENT_TLS_BIND_ADDRESS=127.0.0.1
AGENT_TLS_PORT=4443
CORS_ORIGIN=http://localhost:3000
COOKIE_SECURE=false
DOCKER_ENABLED=false
SECRET_ENCRYPTION_KEY=YOUR_GENERATED_RANDOM_VALUE
ADMIN_INITIAL_PASSWORD=
NEXORA_DATA_VOLUME=homelab-os_homelab-data
```

Do not leave the literal key placeholder in place. An empty initial password creates a random password in `/data/.admin-initial-password`. Alternatively set a unique initial password of at least 10 characters. Existing accounts are never overwritten unless the development-only disposable demo reset is explicitly selected. Environment configuration changes require container recreation.

```sh
docker compose config --quiet
docker compose build --pull
docker compose up -d --wait
docker compose ps
curl --fail http://127.0.0.1:3000/api/health
docker compose exec backend cat /data/.admin-initial-password
```

Visit `http://localhost:3000` on the host, or use an SSH tunnel from your workstation (`ssh -L 3000:127.0.0.1:3000 USER@HOST`). Sign in as `admin`, change the password under account settings, enable TOTP, and store recovery codes securely. Then remove the initial credential file:

```sh
docker compose exec backend rm -f /data/.admin-initial-password
```

If you supplied `ADMIN_INITIAL_PASSWORD`, remove it from `.env` and recreate the backend after the first login. Keep guest access disabled unless intentionally sharing read-only telemetry.

## Trusted LAN access

Set `DASHBOARD_BIND_ADDRESS` to the host's management-LAN address and `CORS_ORIGIN` to the exact browser origin, for example `http://192.168.50.10:3000`. Recreate with `docker compose up -d`. Multiple allowed origins can be comma separated. This also governs browser WebSocket origins.

For remote agents to use mutual TLS, also set `AGENT_TLS_BIND_ADDRESS` to that address and permit TCP/4443 from the subnets your monitored hosts live on. The listener accepts only clients holding a certificate from the Core's agent CA and serves nothing but the agent endpoints. If it isn't reachable, agents fall back to their API key on port 3000.

Permit TCP/3000 only from your trusted management subnet. Do not router-forward it or expose backend port 4000. Docker-published ports can bypass simple host firewall rules: enforce filtering using Docker-aware firewall rules and/or an upstream management-VLAN firewall, and test reachability from an untrusted host. HTTP exposes passwords and agent credentials to observers on that network; use HTTPS where possible.

## Pair a monitored host

**With an enrollment token (recommended, native agent):**

1. In Settings → Agents → Enroll a host, create a token. Choose how long it lives and how many hosts it may enroll. The token is shown once.
2. Run the install command the dashboard shows on the host, as root. It installs the agent, then runs `nexora-agent enroll`. The agent generates its own key pair, receives a 90-day client certificate and an API key, writes `/etc/nexora-agent/agent.env`, and starts.
3. Confirm the host shows the **mTLS** and **Live** badges. On the host, `nexora-agent diagnose` checks the certificate, the mTLS listener and the API-key path.

The token secret never crosses the network and the API key comes back sealed, so enrollment over trusted-LAN HTTP doesn't expose either. Use HTTPS for the dashboard anyway.

**With an API key (Compose agent, or older agents):**

1. In Settings → Agents, create an agent for the host and save its full one-time API key. A displayed prefix is not a usable key.
2. Follow [Nexora Agent's production guide](https://github.com/johnvexcoder/nexora-agent/blob/main/PRODUCTION.md) from the reviewed Agent tag. Set `DASHBOARD_URL=https://YOUR_HOST/api` (or `http://LAN_IP:3000/api` with `ALLOW_INSECURE_HTTP=true` for trusted LAN HTTP). Port 4000 is private in Compose.
3. Confirm registration and fresh metrics in both the Agent logs and dashboard. Authorize the Agent's optional Docker socket override only on Docker hosts. Do not mount a socket into the dashboard.

A native agent that starts with only an API key requests a client certificate by itself and moves to mTLS when the listener is reachable.

**Keys and certificates:**

- Certificates renew automatically 30 days before they expire. **Rotate certificate** asks the agent for a new one immediately (pushed over its live connection, otherwise with its next report). The old certificate keeps working until the new one is first used.
- **Require mTLS** refuses the API key alone for that agent. Enable it only once the agent shows the mTLS badge, because a host that can't reach port 4443 then stops reporting.
- Rotate the API key in Settings when needed and replace the Agent key file. Native agents reload the key per request. For Compose file secrets, recreate the Agent after replacing the host file so the bind mount sees the new file. An enrolled agent keeps reporting with its certificate meanwhile. A certificate the agent obtained with its API key alone is revoked with the key; the agent requests a new one once it has the new key.
- Deleting an agent revokes its key and certificate and closes its live connection at once.
- The agent CA's private key is encrypted with the secrets key and moves with database backups. Its fingerprint is shown under Enroll a host; agents pin it at enrollment.

Optional direct Proxmox polling needs all of `PROXMOX_HOST`, `PROXMOX_TOKEN_ID`, and `PROXMOX_TOKEN_SECRET`; use a read-only monitoring token and trusted TLS certificates. `PROXMOX_VERIFY_TLS=true` is the default. Import your private CA using an explicit trust bundle if needed. Agent-only operation is valid; an empty dashboard before pairing is expected.

## Optional HTTPS and internet exposure

Prefer a VPN. For direct HTTPS exposure, put a maintained reverse proxy on the same host, bind Nexora Lab to loopback, and configure a real DNS name. For example a host-installed Caddy configuration:

```caddyfile
nexora.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Replace the hostname with your own and arrange certificate issuance. Caddy handles WebSocket upgrades. Other proxies must forward `/`, `/api/`, `/ws` and `/api/agent/stream`, preserve Host, and support WebSocket upgrades with a long read timeout. They must also pass `/api/logs/tail` on without buffering, or live logs arrive late. A proxy in another container cannot use its own loopback to reach Nexora Lab: use an explicitly configured private network instead.

Set `DEPLOYMENT_PROFILE=hardened`, `COOKIE_SECURE=true`, `CORS_ORIGIN=https://nexora.example.com`, `MOCK_MODE=false`, a 32+ character random encryption key, and verified Proxmox TLS. Recreate the containers. Permit only the proxy's TCP/443 (and TCP/80 if required for certificate issuance) externally. Keep 3000/4000 unreachable externally. The agent mTLS port (4443) terminates TLS itself and must not sit behind a TLS-terminating proxy; forward it as plain TCP if agents connect from outside, and set `AGENT_TLS_PUBLIC_URL=https://HOST:PORT` (or `AGENT_TLS_PUBLIC_PORT`) when the address agents use differs from the dashboard host and port 4443. Test HTTPS login, Secure cookies, logout, WebSocket updates, and agent pairing through the real proxy. Do not publish until these checks pass. Public `/api/health` is coarse liveness, not confirmation that every monitored host is reachable; authenticated `/api/diagnostics` provides provider detail.

## Long-term metrics

Nexora keeps every sample for 24 hours and 5-minute averages for 30 days in its own database. That needs no setup and feeds the host pages and the **Metrics** page. `HISTORY_RETENTION_HOURS` and `HISTORY_ROLLUP_DAYS` change the two windows; both are part of every database backup.

To keep full detail for months or years, run the bundled [VictoriaMetrics](https://victoriametrics.com/) container. Set in `.env`:

```dotenv
COMPOSE_PROFILES=metrics
VICTORIAMETRICS_URL=http://victoriametrics:8428
METRICS_RETENTION_DAYS=365
```

Then `docker compose up -d --wait`. The first start copies the history Nexora already has, and the Metrics page offers 90-day and 1-year ranges when the retention covers them.

- The last 24 hours always come from Nexora's own database, so live charts keep working when VictoriaMetrics is down. Older windows fall back to the 5-minute averages, with a notice on the page.
- Samples recorded during an outage are sent once VictoriaMetrics is back. After an outage longer than `HISTORY_RETENTION_HOURS`, the older part arrives as 5-minute averages.
- History copied as 5-minute averages has no finer detail: zooming in stops at 5 minutes, and **Peak** shows the highest average, slightly below the true peak.
- VictoriaMetrics data is **not** in Nexora's backups. Back up its volume (`homelab-os_victoria-data`) separately if you need it, using a [VictoriaMetrics snapshot](https://docs.victoriametrics.com/#how-to-work-with-snapshots) or with the container stopped.
- The container has no login and publishes no port. Don't publish 8428. To use a server of your own instead, leave `COMPOSE_PROFILES` unset, point `VICTORIAMETRICS_URL` at it, and set `VICTORIAMETRICS_USERNAME` and `VICTORIAMETRICS_PASSWORD` if it asks for a login.
- Lowering `METRICS_RETENTION_DAYS` deletes older samples for good.

### Prometheus and Grafana

Set `METRICS_EXPORT_TOKEN` to at least 24 random characters (`openssl rand -hex 32`) and recreate the backend. `GET /metrics` on the dashboard address then serves the current state of every host and container. Without a token the endpoint answers 404.

```yaml
scrape_configs:
  - job_name: nexora
    scrape_interval: 15s
    authorization:
      credentials: YOUR_METRICS_EXPORT_TOKEN
    static_configs:
      - targets: ["192.168.50.10:3000"]
```

The token reads host names, addresses and container names, so treat it like a password. Host metrics use the same names in the export and in VictoriaMetrics (`nexora_host_cpu_percent`, `nexora_host_up`, …).

## Logs

Nexora can collect the systemd journal and container logs of every host and search them on the **Logs** page. It is **off by default**, because logs can contain personal data and secrets that applications print. Turn it on per host with the native agent (v3); the Node.js and Compose agents don't send logs.

On a new host, tick **Send its logs** next to the install command, or add `--logs` to it. On a host that already runs the agent, run the installer again; it upgrades the agent, turns logs on and lets it read the system journal:

```sh
curl -fsSL https://github.com/johnvexcoder/nexora-agent/releases/latest/download/get.sh | sudo sh -s -- --logs
```

Add `--docker` for container logs, unless the agent already has access to the socket. The host then appears on the Logs page, where the host count opens a list of what each host sends and what is stopping it. `nexora-agent diagnose` says the same on the host. The agent's README covers excluding units and containers, and the rate limit.

- **Who can read logs:** every signed-in user, viewers included. Guests can't, unless you allow logs under Settings → Access → Guest access.
- **What is kept:** 7 days or 1 GB, whichever comes first (`LOG_HISTORY_DAYS`, `LOG_HISTORY_MAX_MB`), in `logs.db` in the data volume. Allow for that much more disk space.
- **Outages:** agents wait while the Core is down and then catch up from the host's own logs, up to 24 hours back.
- **Backups:** `logs.db` is **not** in Nexora's backups. After a restore the Logs page starts empty and fills up again, unless you use VictoriaLogs (below). Saved searches are part of the backup.

### Long-term logs

To keep logs for months, run the bundled [VictoriaLogs](https://docs.victoriametrics.com/victorialogs/) container. Set in `.env`:

```dotenv
COMPOSE_PROFILES=logs
VICTORIALOGS_URL=http://victorialogs:9428
LOGS_RETENTION_DAYS=90
```

Use `COMPOSE_PROFILES=metrics,logs` to run it next to VictoriaMetrics. Then `docker compose up -d --wait`. Lines already collected are copied first.

- Recent lines still come from `logs.db`, so search and live view keep working when VictoriaLogs is down. Older lines are then missing, with a notice on the page. New lines wait in `logs.db` and are sent once it is back, as long as that is within the limits above.
- If `logs.db` is lost, for example after a restore, lines already in VictoriaLogs can be searched again as soon as Nexora has reached it.
- Allow about 1 CPU and 512 MB of memory, the limits set in `docker-compose.yml`. A text search over a long window takes seconds. When it takes too long, the page shows what it has found and how far back it got, and you can go on from there.
- The container has no health check because its image has no tools to run one. The Logs page says when it can't be reached.
- VictoriaLogs data is not in Nexora's backups. Back up its volume (`homelab-os_victorialogs-data`) with the container stopped if you need it.
- The container has no login and publishes no port. Don't publish 9428. To use a server of your own, leave `COMPOSE_PROFILES` unset, point `VICTORIALOGS_URL` at it, and set `VICTORIALOGS_USERNAME` and `VICTORIALOGS_PASSWORD` if it asks for a login.

## Alerts

Nexora checks its rules every 15 to 60 seconds. A new or upgraded installation starts with rules for hosts that are offline, stopped containers, full storage, high memory, high CPU and high temperature. Change, switch off or delete any of them under **Alerts → Rules**.

A rule can watch for four things:

| Kind | Example |
| --- | --- |
| A value is too high or low | Storage above 85% for 5 minutes |
| Something is gone | No contact with a host for 2 minutes, a container that stopped |
| Log lines | At least 5 lines matching `level:error "connection refused"` in 5 minutes, or no line from a backup job in a day |
| Unlike other days | CPU above what this host does around that time of day |

Before you save a rule, the form shows what it would say now and, where there is history to look at, how often it would have spoken up in the last 7 days (24 hours for log lines).

**Incidents.** Alerts within 10 minutes of each other that share a host or a rule become one incident, so a power cut is one message and not twenty. An incident closes by itself when its last alert ends, and opens again if the same alert is back within 10 minutes. The first message goes out after 30 seconds, so that related alerts fit into it; trouble that is over or acknowledged by then sends none. Acknowledge it to stop reminders. Resolved incidents are kept for 90 days.

**Silences and maintenance.** Both keep matching alerts from opening incidents and sending messages. The alerts are still recorded. Maintenance can be planned once or every week.

**Usual range.** Nexora learns it from the host's own last 14 days and needs at least 3. The Metrics page draws it when a single host is plotted. The rule *Unusual CPU load* uses it and is off at first.

**Who can do what.** Viewers can look, operators can also acknowledge, close, write notes and silence, and administrators can also change rules and channels. Only administrators see which channel got a message. Guests see nothing, unless you allow notifications under Settings → Access → Guest access; then they see incidents without names, notes or instructions.

### Notification channels

Add them under **Alerts → Channels**: ntfy, Gotify, Discord, Slack, Telegram, email or a webhook. Each channel has its own lowest severity, hosts and reminders, and can also carry news about Nexora itself, such as failed backups. **Test** sends a message right away. Email uses the mail server from Settings.

- **After an upgrade,** Telegram, the mail server and any notification integrations you had are listed as channels. Look over what each of them receives.
- **Links in messages:** enter the address of your dashboard on the same page. Without it, messages have no link.
- **A service on the same machine as Nexora** needs its address in your network, such as `http://192.168.1.20:8080`. `localhost` means Nexora's own container, so channels do not send there, nor to link-local addresses such as `169.254.169.254`.
- **When a service is down,** messages wait in the database and are tried again for up to 24 hours. The channel shows the last error.
- **Webhooks** get JSON with `event` (`firing`, `update`, `reminder`, `resolved`, `system` or `test`), `severity`, `title`, `text`, `sentAt` and, for incidents, `url` and `incident`. With a signing key set, the header `X-Nexora-Signature: sha256=…` holds the HMAC-SHA256 of the body.
- **Nexora can't report its own outage.** Have something outside of it, such as Uptime Kuma on another machine, watch `/api/health`.

## Actions, runbooks, updates and terminals

Nexora can restart containers and services, install updates, run maintenance and open terminals. **A host allows nothing until someone with root on that host says so**, and Nexora can't change that from its side. It needs the native agent (v3), enrolled with a token.

On the host:

```sh
sudo nexora-agent operator allow containers updates
sudo nexora-agent operator status
```

A host that joined with an API key instead of a token asks root once to compare the fingerprint of Nexora's agent CA. It is shown under Settings → Agents ("Agent CA (SHA-256)"). In a script, pass it with `--trust-ca`.

| Name | Allows |
| --- | --- |
| `containers` | Start, stop and restart containers and Compose stacks |
| `services` | Start, stop, restart and reload system services |
| `updates` | Look for package updates and install them |
| `power` | Restart or shut down the host |
| `guests` | Start, shut down, stop and restart VMs and LXC guests (Proxmox) |
| `maintenance` | Clean up Docker, rotate logs, scrub ZFS pools |
| `scripts` | Run the scripts root has put in `/etc/nexora-agent/scripts` |
| `terminal` | A shell as the user given with `--terminal-user` |
| `container-terminal` | A shell inside a container |

Names narrow it down: `containers='*,!vaultwarden'`, `services=nginx,php*`. `operator deny updates` takes something back and `operator deny all` stops the service. Settings → Agents shows what each host allows.

**Before anything runs,** the dialog says what goes down with it: ports, the rest of the stack, guests and containers on the host. For the drastic ones you type the host's name.

**Who can do what.** Operators run actions and runbooks. Administrators also write runbooks, approve runs and open terminals. Viewers and guests see none of it. Every action is in the audit log here and in the host's own log.

**Runbooks** are a list of steps: actions, checks, waits, a time of day to wait for, and approvals. They start by hand, on a schedule or by an alert, and go through hosts one by one or all together. A runbook that alerts have started 10 times within an hour is not started again until that hour is over.

**Updates** covers apt, dnf, zypper, pacman and apk. Nexora looks once a day on hosts that allow it (Settings → Agents). A rollout goes through several hosts in an order that updates guests before the host they run on, and stops at the first failure. Only apt and dnf say which updates are for security.

**Terminals** ask for your password or authenticator code again now and then. What the shell prints is recorded for 30 days in the data volume (`terminal-recordings`); what you type is not. Terminals close after 15 minutes without input. All three can be changed under Settings → Agents. Recordings are **not** in Nexora's backups.

**Emergency stop.** Settings → Access → Emergency lock also stops actions, runbooks and terminals. On a host, `sudo nexora-agent operator deny all` does it without Nexora.

## Dashboards, wallboards and the status page

All three are under **Dashboards** in the menu.

**Dashboards** are made of widgets on a grid: numbers, gauges, charts, rankings, hosts, containers, uptime, incidents, logs, topology, links, notes and clocks. Start from a template, from an exported file or from nothing. Drag widgets to move them and pull the corner to resize them; with the keyboard, the arrow keys move a selected widget and Shift with the arrow keys resizes it. A variable such as `$host` puts a picker at the top, and every widget that uses it follows. Everybody can have dashboards of their own. Administrators also decide which ones are shared with everyone, and change those.

**Wallboards** show shared dashboards in turn on a screen nobody signs in to, such as a tablet or a TV:

1. Share the dashboards you want to show.
2. Under **Dashboards → Wallboards**, create one and copy its link. The link is shown once.
3. Open the link on the screen. It stays connected until you renew the link or delete the wallboard.

- **Treat the link like a password.** Whoever has it can read what those dashboards show, and nothing else: a screen can't change anything, open other pages or run other log searches. Renewing the link cuts off every screen that used the old one.
- Without HTTPS, browsers don't let a page keep the screen awake. Switch off the sleep timer on the device instead.
- The arrow keys go to the next or previous dashboard and the space bar pauses.

**The status page** at `/status` tells the people who use your services whether they work, without signing in. It is off until you publish it under **Dashboards → Status page**.

- It shows only the names you type there, up to 90 days of uptime, and your notices. Host names, addresses and container names stay private.
- A stopped or missing container counts as down, and an unhealthy one as not working well. Time under maintenance, announced on the page or planned under Alerts, doesn't count against a service.
- Anybody who can reach Nexora can read it. To publish it further, let your reverse proxy pass on only `/status`, `/assets/`, `/branding/`, `/favicon.svg` and `/api/status`.
- It runs on the machine it reports about. When Nexora or its host is down, so is the page.

The emergency lock under Settings → Access closes wallboards and the status page as well. Dashboards, wallboards and the status page are part of every database backup.

## Backups

Use the online backup API/UI or CLI to create a consistent SQLite snapshot:

```sh
docker compose exec backend node dist/cli/dashboardctl.js backup
```

The CLI prints a file such as `/data/backups/nexora-...db`. Copy that specific file and its `.manifest.json` off-host:

```sh
mkdir -m 700 -p backup-export
docker compose cp backend:/data/backups/ACTUAL_BACKUP.db backup-export/
docker compose cp backend:/data/backups/ACTUAL_BACKUP.db.manifest.json backup-export/
cp .env backup-export/deployment.env
chmod -R go-rwx backup-export
```

If using a generated encryption key, also copy `/data/secrets.key`. Backups contain password hashes, sessions, settings, and encrypted credentials: encrypt the export using your backup system and restrict access. The manifest is not a replacement for the encryption key. Copying a live `homelab.db` file alone is not a safe SQLite/WAL backup. Manual backups are retained indefinitely; automatic daily/weekly/monthly retention is configured in Settings. Check free space and backup delivery separately from container health.

## Restore and disaster recovery

Restore is deliberately offline; the web restore operation returns `offline_restore_required`. Stop all writers first, including other containers/processes using this volume. Keep the old database and its exact encryption key together until recovery is verified.

```sh
docker compose stop frontend backend
# Place the backup in the mounted volume using a one-off stopped-stack service.
docker compose run --rm --no-deps -v "$PWD/backup-export:/restore:ro" backend \
  node dist/cli/dashboardctl.js restore /restore/ACTUAL_BACKUP.db
docker compose run --rm --no-deps backend node dist/cli/dashboardctl.js verify-db
docker compose up -d --wait
```

For total host loss, check out the same release, restore `deployment.env` as `.env` with mode 600, build, and restore the database as above. Restore the exact `SECRET_ENCRYPTION_KEY`, or restore `secrets.key` to `/data/secrets.key` with owner 1000:1000 and mode 600 before starting. Restoring a newer schema into older code is not supported. The CLI retains a `.pre-restore-*` database in the volume; the supplied backup must pass SQLite integrity and Nexora table checks. Verify administrator login, settings, integrations, agent keys, telemetry and backup creation after restoration. Restored sessions/keys may become valid again; revoke sessions and rotate agent keys if recovering from compromise.

## Upgrade and rollback

1. Export a backup and its key; record `git describe --tags --always`, `docker compose images`, `.env`, Compose overrides and the volume name. Keep the previous source tag and images.
2. Read the release notes, including schema changes. Stop the stack before switching tags.
3. Check out the reviewed new tag, validate configuration, build, and start:

```sh
docker compose stop
git fetch --tags
git checkout YOUR_REVIEWED_NEW_TAG
docker compose config --quiet
docker compose build --pull
docker compose up -d --wait
```

4. Verify login, agent telemetry, restart durability and a new backup. If verification fails, stop the stack, check out the previous tag, restore its pre-upgrade database **and matching encryption key**, and start the retained previous images (or rebuild that tag if necessary). SQLite schema migration is forward-only; changing the image alone is not a data rollback. Do not delete volumes during an upgrade.

## Troubleshooting and recovery

- **Volume-permission failure:** the backend runs as UID/GID 1000. Fresh Docker volumes inherit image ownership; old root-owned volumes or bind mounts may not. With the backend stopped and a backup retained, repair only its data mount:

  ```sh
  docker compose stop backend
  docker compose run --rm --no-deps --user 0 --cap-add CHOWN --cap-add DAC_OVERRIDE backend \
    sh -c 'chown -R 1000:1000 /data && chmod 700 /data'
  docker compose up -d --wait
  ```

  If using SELinux, diagnose labels and choose an appropriately labeled dedicated data directory; do not disable SELinux globally. Never apply recursive ownership changes to the host root or Docker socket.
- **No Docker data:** leave `DOCKER_ENABLED=false` on the dashboard. Check the Agent's optional socket mount and socket group. A read-only socket mount still grants daemon authority; use only on trusted hosts.
- **Provider callback startup failure:** current CompositeProvider permits missing optional notification hooks. Rebuild the backend image and verify the running image matches the reviewed source.
- **Login works but live updates fail:** confirm the exact `CORS_ORIGIN`, `/ws` proxy upgrade, and valid session. Revoked sessions are disconnected on the next broadcast. Secure cookies require HTTPS.
- **Agent 401/404:** 401 means missing/revoked key; 404 often means a missing `/api` suffix or wrong port. Do not use a key prefix. Check host clock and logs.
- **Agent shows "API key" instead of "mTLS":** the host can't reach the listener. Check `AGENT_TLS_BIND_ADDRESS`, the firewall for TCP/4443, and `nexora-agent diagnose` on the host. A `403 mtls_required` in the agent log means Require mTLS is on and the certificate path is failing.
- **Enrollment errors:** `enrollment_clock_skew` means the host clock is more than 5 minutes off (enable NTP). `enrollment_token_expired` covers expired, revoked and used-up tokens: create a new one. `host_already_enrolled` means an agent with that host id exists: delete it first, or re-enroll with `nexora-agent enroll --force` after deleting.
- **A host sends no logs:** open the host list on the Logs page. "May not read the journal" and "may not use the container socket" go away after running the installer again with `--logs` or `--docker`. A host that isn't listed has `LOG_SHIPPING=off` or an agent older than v3.
- **A button is grey or a host "doesn't allow" something:** the message holds the command to run on that host. `nexora-agent diagnose` shows what it allows and whether the operator runs. After reinstalling a host, accept its new key under Settings → Agents.
- **Terminals don't open behind another proxy:** it must pass WebSocket upgrades on for `/ws/terminal` as well as `/ws`.
- **No message arrives:** press Test on the channel; the answer says what went wrong. If the test arrives, check the channel's lowest severity and hosts, whether a silence covers the host, and the incident's timeline, which lists every message.
- **Readiness or disk failure:** `docker compose logs --tail=100 backend frontend`; do not paste logs containing secrets publicly. Check disk space, volume ownership and `/api/diagnostics` after authenticating.
- **Forgotten administrator:** stop the backend and run `docker compose run --rm --no-deps backend node dist/cli/dashboardctl.js reset-admin`. Save its one-time output securely; restart. Other CLI commands include `status`, `verify-db`, `recovery`, `repair-db`, and `emergency-unlock`.
- **Encryption keys:** never change an existing environment key directly. Environment-key rotation is intentionally refused rather than silently damaging stored secrets; retain it during this rename. Offline file-key rotation (`rotate-secrets`) creates a pre-rotation database backup and keeps `secrets.key.previous`/`secrets.key.next` for interrupted-operation recovery. Stop the backend first, preserve the old DB/key, and after interruption restore that pair rather than guessing which key belongs to which database.

## Uninstall

`docker compose down` removes the application containers/network and preserves data. Archive the volume and keys before removing a deployment directory. Permanent deletion is a separate intentional operation: identify the exact volume using `docker volume inspect`, then remove only that volume after confirming your backups. Reinstall using the same volume/key to recover. Revoke agent keys or stop agents when retiring the dashboard.
