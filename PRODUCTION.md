# Nexora Lab installation and operations

## Support and release status

Target: a single Linux host with Docker Engine and Compose v2 (`docker compose`), on x86-64 or ARM64. Debian/Ubuntu with systemd are the primary clean-host acceptance targets. ARM64, SELinux hosts and rootless Docker need their own acceptance run before support is claimed. Docker Desktop is useful for development but does not make macOS/Windows hosts supported telemetry targets. Allow roughly 2 GB RAM and 5 GB free disk for an initial small installation, then size storage for telemetry retention and backups.

Install Git, OpenSSL, curl, Docker Engine and its Compose plugin using your distribution/provider instructions. Verify `docker version`, `docker compose version`, available disk and clock synchronization. Access to Docker is effectively administrator access to the host. Native Node is not needed for Compose builds. Builds require access to the npm and container registries.

This candidate has **not** passed the full clean-host release gate. Use [RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md) before promoting a tag. The steps below build Nexora on your machine. From version 1.1.0-rc.1 on, a [release](#releases) also brings images that are ready to run.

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

For remote agents to use mutual TLS, also set `AGENT_TLS_BIND_ADDRESS` to that address and permit TCP/4443 from the subnets your monitored hosts live on. The listener accepts only clients holding a certificate from the Core's agent CA and serves nothing but the agent endpoints. If it isn't reachable, agents fall back to their API key on port 3000. Over plain HTTP they stop doing that once mutual TLS has worked, so that nobody can get at the key by blocking the port: keep the listener reachable, or set `MTLS=off` on the host if you give it up.

Permit TCP/3000 only from your trusted management subnet. Do not router-forward it or expose backend port 4000. Docker-published ports can bypass simple host firewall rules: enforce filtering using Docker-aware firewall rules and/or an upstream management-VLAN firewall, and test reachability from an untrusted host. HTTP exposes passwords and agent credentials to observers on that network; use HTTPS where possible.

## Pair a monitored host

**With an enrollment token (recommended, native agent):**

1. In Settings → Agents → Enroll a host, create a token. Choose how long it lives and how many hosts it may enroll. The token is shown once.
2. Run the install command the dashboard shows on the host, as root. It installs the agent, then runs `nexora-agent enroll`, which asks for the token. The token isn't part of the command, so it doesn't end up in the shell history. The agent generates its own key pair, receives a 90-day client certificate and an API key, writes `/etc/nexora-agent/agent.env`, and starts.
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

Replace the hostname with your own and arrange certificate issuance. Caddy handles WebSocket upgrades. Other proxies must forward `/`, `/api/`, `/ws` and `/api/agent/stream`, preserve Host, and support WebSocket upgrades with a long read timeout. They must also pass `/api/logs/tail` and `/api/ai/` on without buffering, or live logs and the copilot's answers arrive late. A proxy in another container cannot use its own loopback to reach Nexora Lab: use an explicitly configured private network instead.

Set `TRUST_PROXY=2` when a proxy of your own stands in front: one for it and one for the bundled web server. Without it, everybody seems to come from the proxy's address, and one person's wrong passwords slow everybody down. Never set it higher than the number of proxies there really are, or visitors can claim any address they like.

Set `DEPLOYMENT_PROFILE=hardened`, `COOKIE_SECURE=true`, `CORS_ORIGIN=https://nexora.example.com`, `MOCK_MODE=false`, a 32+ character random encryption key, and verified Proxmox TLS. Recreate the containers. Permit only the proxy's TCP/443 (and TCP/80 if required for certificate issuance) externally. Keep 3000/4000 unreachable externally. The agent mTLS port (4443) terminates TLS itself and must not sit behind a TLS-terminating proxy; forward it as plain TCP if agents connect from outside, and set `AGENT_TLS_PUBLIC_URL=https://HOST:PORT` (or `AGENT_TLS_PUBLIC_PORT`) when the address agents use differs from the dashboard host and port 4443. Test HTTPS login, Secure cookies, logout, WebSocket updates, and agent pairing through the real proxy. Do not publish until these checks pass. Public `/api/health` is coarse liveness, not confirmation that every monitored host is reachable; authenticated `/api/diagnostics` provides provider detail.

### Certificates of your own CA

Nexora checks the certificates of the servers it talks to: the single sign-on provider, the mail server, a local AI, Proxmox. If yours come from a CA of your own, give Nexora its certificate in a `docker-compose.override.yml`:

```yaml
services:
  backend:
    environment:
      - NODE_EXTRA_CA_CERTS=/certs/ca.pem
    volumes:
      - ./ca.pem:/certs/ca.pem:ro
```

## Single sign-on

Nexora signs people in with a provider you run already, over OpenID Connect. Set it up under **Settings → Security** as a super administrator. It works with any provider that speaks OpenID Connect and signs with a key pair.

1. At the provider, create a confidential client (often called "web application"). As its redirect address, use the one Nexora shows: `https://YOUR_NEXORA/api/auth/sso/callback`.
2. In Nexora, enter the issuer, the client ID and the client secret.
3. Say who gets in: a group or an address becomes a role. Everybody else stays out, unless you choose otherwise.
4. Turn it on. Nexora first makes sure that the provider can be reached and answers as it should.

| Provider | Issuer | Good to know |
| --- | --- | --- |
| **authentik** | `https://auth.example.com/application/o/nexora/` | Choose a signing key in the provider there |
| **Authelia** | `https://auth.example.com` | Add `groups` to the scopes |
| **Keycloak** | `https://auth.example.com/realms/home` | For groups, add a Group Membership mapper with the claim name `groups` |
| **Google** | `https://accounts.google.com` | Tells no groups, so use addresses. Nexora needs an https address |

- **The provider's address must use https.** With a CA of your own, see [above](#certificates-of-your-own-ca).
- **Existing accounts** are not taken over by name. Sign in with the password once and connect the provider under **Settings → Account**.
- **Roles follow the rules at every sign-in.** Somebody who loses the group loses the role the next time they sign in.
- **Super administrators can always use their password.** Otherwise nobody could repair this while the provider is down.
- **Removing somebody at the provider** keeps them from signing in again. Sessions and API tokens they have already go on until they expire: switch the account off under **Settings → Users** to end them at once.

These steps follow the documentation of each provider. The automated tests run against a provider made for them, not against the products above.

## Copilot and AI agents

Nothing of this is on at first, and Nexora sends nothing to any AI until an administrator connects one. There are two ways, and you can use both.

### An AI inside Nexora

The copilot answers questions about the lab at the side of every page, sums up incidents and writes the opening of the daily digest. Connect one under **Settings → Copilot**. Nexora asks it a real question before you can use it, and shows what went wrong if that fails.

| | Where the text goes | What you need |
| --- | --- | --- |
| **Ollama, LM Studio, vLLM** or another server with an OpenAI-compatible API | It stays in your network | The address, and a model that can use tools |
| **Anthropic (Claude), OpenAI, Google Gemini, xAI (Grok), DeepSeek, Mistral, Groq, OpenRouter, NVIDIA** | To that company | An API key from its developer site |

- **A subscription is not an API key.** The free and paid plans of ChatGPT, Claude and other chat apps can't be used here. Some of the companies above have a free allowance for their API; their terms say how much, and what they do with the text.
- **It can only look.** It reads hosts, metrics, incidents and updates, with the rights of whoever is asking. Logs have a switch of their own. If you allow it, it may also *suggest* an action or a runbook. Somebody with the right to do so approves each one, and the host still has to allow it.
- **Secrets are taken out before anything is sent**, as far as Nexora recognizes them: passwords, tokens and keys in log lines and messages. No filter catches everything, so leave logs switched off for a cloud provider if your programs print private things.
- **Text from logs and containers can try to talk an AI into something.** That is why it can't act by itself. Read a suggestion before you approve it.
- **A limit per person and day** keeps the bill small. Set a limit at the provider as well.
- **Local servers** need their address in your network, such as `http://192.168.1.20:11434`. `localhost` means Nexora's own container. Ollama listens only on its own machine until you set `OLLAMA_HOST=0.0.0.0`; allow only Nexora to reach it, because it has no login.

### Your own AI agent

Agents such as Claude Code, Codex, Gemini CLI, OpenCode and Hermes Agent can look at your lab through Nexora's MCP server. They keep their own login and model. Create a token under **Settings → API & agents**; the page shows what to enter for each.

The agent sees what its token and its owner may see. It has 11 tools to look things up and two to suggest an action or a runbook, which somebody then approves in Nexora. Claude Code, Codex and OpenCode were connected and used with this version. The steps for Gemini CLI and Hermes Agent follow their documentation.

The address is `https://YOUR_NEXORA/api/mcp`. Without HTTPS the token travels unencrypted, so do that only in a network you trust.

### The daily digest

What the last 24 hours were like: incidents, outages, changes, storage and updates. Turn it on under **Settings → Copilot**, and choose the hour and the channels. It works without an AI.

## API and tokens

Everything on the pages that is worth automating has an address in the API. Your Nexora documents it under `/docs/api`, and `/api/openapi.json` is the machine-readable version. Create a token under **Settings → API & agents** and send it as `Authorization: Bearer nxr_…`.

| A token may | Which means |
| --- | --- |
| `read` | Look at hosts, metrics, incidents, updates and runbooks, also live over `/ws` |
| `logs` | Read log lines and the output of actions |
| `respond` | Take on and close incidents, write notes, silence |
| `act` | Run actions and runbooks |
| `agent` | Use the MCP server |

A token never does more than the person it belongs to, and stops working when their account is switched off. It is shown once. When you change your password you can choose to delete your tokens with it, and you should after a break-in. A password that an administrator resets always deletes them.

## Sites

If your hosts are in several places, make a site for each under **Fleet → Sites** and put the hosts in them. Containers, VMs and guests go with the machine they run on, unless you put them elsewhere. The overview then shows how each place is doing, the fleet can be narrowed to one of them, and the copilot and the API know them too. Alert rules, silences and dashboards go by host, not by site.

## On your phone

Nexora is a web app that can be installed from the browser. There is nothing to download from an app store. It needs HTTPS.

1. Open Nexora on the phone and choose **Install** or **Add to home screen** in the browser's menu. On an iPhone or iPad that is under Share in Safari, and it has to be done before notifications can be switched on.
2. Open it from the home screen and turn on **Settings → Account → Notifications on this device**.

Notifications go through the push service of the browser (Google, Mozilla or Apple). They are encrypted for your device, so that service can't read them. Nexora's server has to be able to reach it. Signing out ends them for that device.

This was tested in a desktop browser and against a stand-in for the push service, not on real phones yet. Press **Send a test** after turning it on.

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

## Copies on other machines

If the machine with Nexora dies, its disk may be gone too. So let Nexora keep copies somewhere else: under Settings → Backups, as many storages as you like, each with its own timing.

1. **Make a recovery code.** A super administrator does this once. Write it down or put it in a password manager that doesn't run on the same machine. Nexora shows it only once.
2. **Add a storage.** Nexora tries it out before it is saved, sends the first copy at once, and then fetches it back to see that it can be restored.

| Kind | What you need |
| --- | --- |
| **Folder or mounted NAS** | A folder that the backend container can see and user 1000 can write to, see below |
| **Cloud storage (S3)** | A bucket and an access key that may read, write, list and delete in it. By their documentation, Amazon S3, Google Cloud Storage with an HMAC key, Cloudflare R2 and Backblaze B2 accept the requests Nexora makes |
| **WebDAV** | The address of a folder, a user name and a password |
| **SFTP** | Any machine with SSH. Add the key that Nexora shows to `~/.ssh/authorized_keys` of a user there; the folder has to exist |

These were tested against stand-ins that check every request by the documentation, and SFTP against a real OpenSSH server. The cloud services themselves have not been tried yet.

Every storage says when its last copy arrived, how much space the copies take, and when restoring was last tested. If copies stop arriving, or one can't be restored, your [notification channels](#notification-channels) get a message.

| Setting | At first | |
| --- | --- | --- |
| **Make a copy every** | 10 minutes | From 30 seconds to 7 days. This is how much you can lose. The dialog says when it is too often for the size of your database |
| **Keep all of them for** | 1 day | Then one a day stays |
| **Then one a day, for** | 30 days | |
| **But never more than** | no limit | |
| **Test restoring every** | 7 days | Nexora fetches a copy and checks it |

Nexora deletes old copies by itself. One full copy a day is sent, and in between only what has changed. Copies hold the whole database and the key for stored passwords, and they are encrypted before they leave. Logs and terminal recordings are not part of them.

Keep at least one copy outside of the building. A NAS next to the server burns with it.

**Backblaze B2** keeps what is deleted as hidden older versions. Set the bucket to keep only the last version, or it grows forever.

### A NAS or a second disk

Mount the share on the machine first, and make sure it is mounted before Docker starts. Then pass it on with a `docker-compose.override.yml` next to `docker-compose.yml`:

```yaml
services:
  backend:
    volumes:
      - /mnt/nas/nexora:/copies
```

`docker compose up -d` applies it, and `/copies` is the folder to enter in Nexora. If the share is not mounted one day, Nexora says so instead of filling the disk of the machine. The live database stays on a local disk: SQLite, the way Nexora uses it, doesn't work over a network share.

### Going back to a copy

The clock next to a storage lists its copies. A super administrator can go back to one: Nexora fetches it, checks it, and restarts with it. The database of before stays in the volume as `homelab.db.pre-restore-*`.

### On a new machine

You need one of the storages, or the recovery kit if you downloaded it, and the recovery code. Nothing else from the old machine.

1. Make sure the old one is off, if it still exists. Two of them would both send messages and act.
2. Get the same release or a newer one, and create `.env` as for a [clean installation](#clean-installation), but leave `SECRET_ENCRYPTION_KEY=` **empty**. The key comes with the copy. Use the addresses of the new machine.
3. Bring it back. With a NAS or disk, give the folder:

```sh
docker compose build
docker compose run --rm --no-deps -v /mnt/nas/nexora:/copies:ro backend \
  node dist/cli/dashboardctl.js recover /copies
docker compose up -d --wait
```

With cloud storage, WebDAV or SFTP, give the kit. It is the file `recovery.json` next to the copies, or the one you downloaded, and it knows the storages and how to sign in to them:

```sh
docker compose run --rm --no-deps -v "$PWD/recovery.json:/recovery.json:ro" backend \
  node dist/cli/dashboardctl.js recover /recovery.json
```

It asks for the recovery code, and takes the newest copy it can find. `--list` shows all of them, `--at 2027-01-31T18:00` takes the last one before that time, and `--from "NAME"` only looks at one storage.

4. Sign in as before. Agents find Nexora again by themselves if the new machine has the address of the old one. Otherwise change the address in their configuration.

Try this once before you need it, on a spare machine that can't reach your hosts.

**Who has the recovery code and a copy can read everything in Nexora.** With a new code, kits are replaced with the next copy, but a kit that somebody saved before still opens with the old one. If the old code got into the wrong hands, also change the logins of your storages and what Nexora stores for other services.

## When Nexora itself is gone

Nexora can't report its own death, so let something outside of it watch. Under Settings → Backups, enter an address that Nexora calls once a minute. When the calls stop, the service behind it sends you a message.

- **[Healthchecks.io](https://healthchecks.io/)** (also to host yourself, on another machine): make a check with a period of 1 minute and a grace time of 5, set up how it reaches you, and copy its ping URL.
- **Uptime Kuma**, on another machine: add a monitor of the type Push, with a heartbeat interval of 60 seconds and a few retries, and copy its push URL.

Turn off your alert for planned work, or expect a message about it. Both were tested against stand-ins only.

## Backups

The backups here stay on the same machine. They are for going back after a mistake or an update; for the loss of the machine, use [copies on other machines](#copies-on-other-machines).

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

If using a generated encryption key, also copy `/data/secrets.key`. Backups contain password hashes, sessions, settings, and encrypted credentials: encrypt the export using your backup system and restrict access. The manifest is not a replacement for the encryption key. Copying a live `homelab.db` file alone is not a safe SQLite/WAL backup. Manual backups are retained indefinitely; automatic daily/weekly/monthly retention is configured in Settings. A scheduled backup that was missed because Nexora was off is made as soon as it runs again, and one that failed is tried again every hour. Check free space and backup delivery separately from container health.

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

The backend runs as user 1000 and has to be able to read the files in `backup-export`.

For total host loss without [copies on other machines](#on-a-new-machine), check out the same release or a newer one, restore `deployment.env` as `.env` with mode 600, build, and restore the database as above; the new data volume may be empty. Restore the exact `SECRET_ENCRYPTION_KEY`, or restore `secrets.key` to `/data/secrets.key` with owner 1000:1000 and mode 600 before starting. Restoring a newer schema into older code is not supported. The supplied backup must pass SQLite integrity and Nexora table checks before anything is replaced. The CLI retains the previous database in the volume as `homelab.db.pre-restore-*`, usually with a `-wal` file that belongs to it: keep the two together. To undo a restore, restore that file the same way. Verify administrator login, settings, integrations, agent keys, telemetry and backup creation after restoration. Restored sessions/keys may become valid again; revoke sessions and rotate agent keys if recovering from compromise.

## Kubernetes

For a single machine, stay with Docker Compose: Kubernetes makes it harder and no safer. With three or more machines and storage that they share, such as Longhorn or Ceph, it can start Nexora on another machine when one fails.

> **Not tried on a real cluster yet.** The setup in `deploy/kubernetes` follows the Kubernetes documentation, and its pod was started and checked with Podman. Try it with a cluster you can spare, and tell us how it went.

It runs **one** Nexora. SQLite can't be shared, so don't raise the replicas: a second Nexora on the same data refuses to start. Agents stay on the hosts as they are, one each.

1. In `deploy/kubernetes/nexora.yaml`, set the addresses in the ConfigMap, and the storage class and size if the default ones don't fit. In `kustomization.yaml`, set the release. Any other variable from `.env.example` can go into the ConfigMap as well.
2. Make the namespace and the key, and keep the key somewhere safe:

```sh
kubectl create namespace nexora
kubectl -n nexora create secret generic nexora --from-literal=SECRET_ENCRYPTION_KEY="$(openssl rand -hex 32)"
kubectl apply -k deploy/kubernetes
kubectl -n nexora exec nexora-0 -c backend -- cat /data/.admin-initial-password
```

3. Point your ingress at the service `nexora`, port 80, with WebSockets allowed, and let agents reach `nexora-agents`, port 4443, without anything in between that ends TLS.

**When a machine fails suddenly,** Kubernetes doesn't know whether it is dead or only cut off. It keeps the old pod and starts no new one until you delete that node or force the pod away, or your storage does that for you. Only do it when the machine is really off. Expect minutes without Nexora, not seconds, and still keep [copies](#copies-on-other-machines): shared storage doesn't protect from a mistake.

To bring a copy back on a cluster, scale to 0, run `dashboardctl recover` in a pod of its own that has the volume `data-nexora-0`, and scale to 1 again. The key in the secret has to be empty or the one of the copy.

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
- **"Another Nexora is using /data":** only one may. Stop the other one; after a crash on another machine, wait half a minute, and the new one takes over by itself. If it stays like that, look for a second stack or container with the same volume.
- **Copies don't arrive:** the storage says why under Settings → Backups. "Isn't there" means that the folder is not mounted, or not passed on to the container. "Can't be used" means that user 1000 may not write there.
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
- **Encryption key:** never just change it. [The encryption key](#the-encryption-key) says how to replace it. `rotate-secrets` makes a backup of the database first and keeps `secrets.key.previous` and `secrets.key.next`. If it was interrupted, go back to that backup together with the old key rather than guessing which key belongs to which database.

## Releases

A release has images for x86-64 and ARM64 in GitHub's container registry, a `docker-compose.yml` that names them by digest, a list of everything inside (SBOM) and checksums. All of it is signed by the workflow that built it, without a key that could be stolen. With [cosign](https://docs.sigstore.dev/cosign/system_config/installation/) you can check that:

```sh
cosign verify-blob --bundle SHA256SUMS.bundle \
  --certificate-identity-regexp '^https://github.com/johnvexcoder/nexora-lab/' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com SHA256SUMS
sha256sum --check --ignore-missing SHA256SUMS
```

`cosign verify` with the same two options checks an image.

To install a release instead of building it, download its `docker-compose.yml` and `env.example` from the [releases page](https://github.com/johnvexcoder/nexora-lab/releases) into a directory of their own:

```sh
mv env.example .env
chmod 600 .env
sed -i "s|^SECRET_ENCRYPTION_KEY=.*|SECRET_ENCRYPTION_KEY=$(openssl rand -hex 32)|" .env
docker compose up -d --wait
```

After that, go on as in [Clean installation](#clean-installation). To update, replace `docker-compose.yml` with the one of the new release and run the last command again, after a backup. A release with `-rc` in its version is a release candidate: for trying out, with a backup at hand.

## Security, and what to know about it

Nexora can restart services and open terminals on your machines, so it is worth knowing how that is kept in check, and where it ends.

**What protects you**

- Every host has its own list of what Nexora may do there. It is empty at first, and only root on that host can change it.
- Actions and terminals travel over a channel that is encrypted from Nexora to the part of the agent that carries them out. Each side knows the other's key, and a message that is changed or sent twice is refused. The part of the agent that reports runs without root.
- Hosts open no port. They connect to Nexora with a certificate of their own, which you can revoke.
- Passwords are stored as slow hashes. Keys, tokens for other services and authenticator secrets are encrypted, with the key kept outside of the database.
- Terminals, accounts, sign-in and mail settings ask for the password or a code again.
- Everything that somebody does is in the audit log here, and what was done on a host is in its own log too.

**What you should know**

- **Whoever controls Nexora controls what the hosts allow.** Allow only what you use. A terminal can do all that its user can do on that host, so don't give it root or somebody with `sudo` without need.
- **Plain HTTP can be read along** by anybody in the same network, passwords included. Use HTTPS, or a network you trust.
- **A forgotten password can be reset by email or security questions,** for accounts that set this up. Whoever reads that mailbox or knows the answers gets in, unless the account has two-factor sign-in too.
- **The page for a forgotten password shows whether an account has set up a way back in.** Somebody who can open Nexora could use that to find out names.
- **Visitors see what you tick, and no more.** Logs and incidents can name any host, so think twice about those two.
- **Backups hold everything** except the key. Keep the two apart, and both off the machine.
- **Copies on other machines hold everything, the key included,** but are encrypted. They are as safe as your recovery code.
- **It has been reviewed and tested by those who wrote it**, not by an independent firm. No one can promise you software without a hole, so keep Nexora up to date and off the open internet.

Found a problem? Open an issue that says only that you found one, without details, and you'll hear how to send them.

### The encryption key

Nexora encrypts what it stores for other services with one key. It comes from `SECRET_ENCRYPTION_KEY` in `.env` or, if that is empty, from `secrets.key` in the data directory, which Nexora makes itself. **Changing or deleting the value in `.env` makes everything stored with it unreadable.** To replace it, for example because it still is the one from an example file, do this:

```sh
docker compose stop backend
docker compose run --rm --no-deps backend node dist/cli/dashboardctl.js key-to-file
```

Now empty `SECRET_ENCRYPTION_KEY=` in `.env`, but keep the old value with your older backups, which still need it. Then:

```sh
docker compose run --rm --no-deps backend node dist/cli/dashboardctl.js rotate-secrets
docker compose up -d --wait
```

The key is now in `/data/secrets.key`, and a backup needs that file with it: `docker compose cp backend:/data/secrets.key backup-export/`. The old one stays next to it as `secrets.key.previous`. Delete that once you have made a backup with the new key and seen that everything works. If the key was known to others, also change what it protected: tokens, webhook addresses, the mail password and AI keys.

If you already use `secrets.key`, `rotate-secrets` alone is enough.

## Uninstall

`docker compose down` removes the application containers/network and preserves data. Archive the volume and keys before removing a deployment directory. Permanent deletion is a separate intentional operation: identify the exact volume using `docker volume inspect`, then remove only that volume after confirming your backups. Reinstall using the same volume/key to recover. Revoke agent keys or stop agents when retiring the dashboard.
