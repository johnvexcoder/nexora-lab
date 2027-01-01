<div align="center">

<img src="frontend/public/branding/nexora-detailed-320.png" width="150" alt="Nexora Lab logo">

# Nexora Lab

**See, understand and run your whole homelab from one place.**

Live metrics, logs, alerts, runbooks, terminals, dashboards and an AI copilot for your servers, VMs and containers.<br>
Self-hosted and open source. Your data stays on your own server.

[![Version](https://img.shields.io/static/v1?style=for-the-badge&label=Version&message=1.1.0-rc.1&color=34D399)](https://github.com/johnvexcoder/nexora-lab/releases)
[![License](https://img.shields.io/static/v1?style=for-the-badge&label=License&message=GPLv3&color=3B82F6&logo=gnu&logoColor=white)](LICENSE)
[![Runs on](https://img.shields.io/static/v1?style=for-the-badge&label=Runs%20on&message=Docker%20Compose&color=2496ED&logo=docker&logoColor=white)](#installation)
[![Nexora Agent](https://img.shields.io/static/v1?style=for-the-badge&label=Pairs%20with&message=Nexora%20Agent&color=A78BFA)](https://github.com/johnvexcoder/nexora-agent)
[![Ko-fi](https://img.shields.io/static/v1?style=for-the-badge&label=Support&message=Ko-fi&color=FF5E5B&logo=kofi&logoColor=white)](https://ko-fi.com/johnvexcoder)

[**Try the demo**](#try-the-demo-first) ·
[**Install**](#installation) ·
[**Features**](#features) ·
[**Screenshots**](#screenshots) ·
[**Documentation**](#documentation) ·
[**Support**](#support-the-project)

<br>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="img/overview-light.webp">
  <img src="img/overview-dark.webp" alt="The Nexora Lab overview: hosts, workloads, incidents and fleet health on one page">
</picture>

</div>

<br>

## Overview

A homelab grows one machine at a time, and soon there is a tab for everything: one for Proxmox, one for containers, one for graphs, one for logs, and an SSH session for the rest. Nexora Lab brings them together.

- **See** every host, VM, LXC guest and container, live, on a desktop, a phone or a TV on the wall.
- **Understand** what happened: metrics, logs and alerts share one timeline, so a spike leads straight to the lines behind it.
- **Act** without leaving the page: restart a service, roll out updates, run a runbook or open a terminal, on the hosts that allow it.

It comes in two parts. **Nexora Lab** (this repository) is the dashboard you open in the browser. **[Nexora Agent](https://github.com/johnvexcoder/nexora-agent)** is a small program on each host that reports to it. If you run Proxmox VE, Nexora can also read its API directly.

## Contents

- [What's new](#whats-new)
- [Try the demo first](#try-the-demo-first)
- [Screenshots](#screenshots)
- [Features](#features)
- [Copilot and AI agents](#copilot-and-ai-agents)
- [How it works](#how-it-works)
- [Installation](#installation)
- [Add your hosts](#add-your-hosts)
- [Configuration](#configuration)
- [Everyday tasks](#everyday-tasks)
- [Security](#security)
- [Troubleshooting](#troubleshooting)
- [Documentation](#documentation)
- [Development](#development)
- [Support the project](#support-the-project)
- [Credits](#credits)
- [License](#license)

## What's new

This is the largest update so far. Nexora went from a dashboard to look at to a place to work in.

| | Before | Now |
| --- | --- | --- |
| **Design** | One dark dashboard | A redesigned interface, dark and light, that works on phones and by keyboard |
| **Dashboards** | One fixed overview | Your own dashboards from 14 widgets, plus wallboards for a TV and a public status page |
| **History** | Recent charts | 30 days built in, years with VictoriaMetrics, and a metrics page to compare hosts and periods |
| **Logs** | – | Journal and container logs of every host, searchable and live |
| **Alerts** | A feed of events | Rules you can shape, incidents that group what belongs together, and seven kinds of channels |
| **Operations** | – | Actions, runbooks, an updates center and a web terminal, allowed host by host |
| **AI** | – | A copilot that knows your lab, with the AI of your choice or one on your own hardware, and a server for your own AI agent |
| **Signing in** | Password and two-factor | Also single sign-on with authentik, Authelia, Keycloak, Google or another OpenID Connect provider |
| **On the phone** | A web page | An app installed from the browser, with notifications |
| **More than one place** | – | Sites, each with its own state |
| **Automation** | – | A documented API with tokens that can only do what you tick |
| **Agent** | Needs Node.js | A single binary with packages for Debian, Fedora, Alpine, Arch and more |
| **If its machine dies** | Nexora is gone | Encrypted copies on a NAS or in the cloud, and one code to bring it back |
| **Joining a host** | Copy an API key | A one-time token, then mutual TLS with certificates that renew themselves |

## Try the demo first

The demo runs a simulated lab with 17 hosts, so you can click through everything before you connect a real one. You need Docker with the Compose plugin, and a few minutes for the first build.

```bash
git clone https://github.com/johnvexcoder/nexora-lab.git
cd nexora-lab
MOCK_MODE=true NEXORA_DATA_VOLUME=nexora-demo docker compose up -d --build --wait
docker compose exec backend cat /data/.admin-initial-password
```

Open **http://localhost:3000** and sign in as `admin` with the password from the last command. Nothing in the demo touches your machines: actions, updates and terminals are simulated too.

<details>
<summary><b>Remove the demo again</b></summary>

<br>

```bash
docker compose down
docker volume rm nexora-demo
```

The demo has a data volume of its own, so an installation next to it is not affected.

</details>

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="img/dashboards.webp" alt="A dashboard with charts, incidents and a ranking"><br><b>Dashboards.</b> Put together what you want to see.</td>
    <td width="50%"><img src="img/host.webp" alt="The page of one host with its metrics and incidents"><br><b>Hosts.</b> Everything about one machine.</td>
  </tr>
  <tr>
    <td><img src="img/metrics.webp" alt="The metrics page comparing the CPU load of five hosts"><br><b>Metrics.</b> Compare hosts, periods, averages and peaks.</td>
    <td><img src="img/logs.webp" alt="The logs page with a histogram, filters and log lines"><br><b>Logs.</b> Search every host at once, or follow live.</td>
  </tr>
  <tr>
    <td><img src="img/updates.webp" alt="The updates page listing pending packages per host"><br><b>Updates.</b> What is pending where, and what is urgent.</td>
    <td><img src="img/runbook.webp" alt="A runbook that installs updates host by host"><br><b>Runbooks.</b> Routine work, step by step, host by host.</td>
  </tr>
  <tr>
    <td><img src="img/terminal.webp" alt="A terminal in the browser"><br><b>Terminal.</b> A shell without an open SSH port.</td>
    <td><img src="img/topology.webp" alt="A map of the infrastructure"><br><b>Topology.</b> How it all hangs together.</td>
  </tr>
  <tr>
    <td><img src="img/copilot.webp" alt="The copilot next to the overview, answering which disks fill up soonest"><br><b>Copilot.</b> Ask about your lab in your own words.</td>
    <td><img src="img/digest.webp" alt="The daily digest with incidents, changes, storage and updates"><br><b>Daily digest.</b> What the last 24 hours were like.</td>
  </tr>
  <tr>
    <td><img src="img/wallboard.webp" alt="A wallboard for a large screen"><br><b>Wallboards.</b> For the TV on the wall.</td>
    <td><img src="img/status-page.webp" alt="A public status page with 90 days of uptime"><br><b>Status page.</b> For the people who use your services.</td>
  </tr>
</table>

<div align="center">
<img src="img/phone.webp" width="720" alt="The overview, a dashboard and the status page on a phone">
<br><b>And on your phone.</b>
</div>

<sub>All screenshots show the demo. Its copilot answers by a few rules, without an AI.</sub>

## Features

### See

- **Overview and fleet.** Every host with its load, memory, storage, temperature and uptime, live and worst first.
- **Workloads.** VMs, LXC guests, containers and Compose stacks in one list, with filters.
- **Dashboards.** 14 widgets on a grid: numbers, gauges, charts, rankings, host tables, hosts, containers, uptime, incidents, logs, topology, links, notes and clocks. Start from a template, drag things into place, add a host picker, share with everyone, export to a file.
- **Wallboards.** Dashboards that take turns on a TV or tablet that nobody has to sign in to. A link opens one, and it can read only what is on it.
- **Status page.** A public page with the names you choose, up to 90 days of uptime, and notices about problems and maintenance.
- **Topology.** A live map from the internet connection down to each container.
- **Sites.** For a lab in more than one place: put hosts in sites and see how each is doing.
- **On your phone.** Install Nexora from the browser and get incidents as notifications. No app store involved; it needs HTTPS.

### Understand

- **Metrics.** Any metric for any window, against the period before, with averages, peaks and each host's usual range.
- **Long-term history.** 30 days built in. Years with the bundled [VictoriaMetrics](https://victoriametrics.com/) container. A `/metrics` endpoint for Prometheus and Grafana.
- **Logs.** The system journal and containers of every host. Filter by host, unit, container or level, save searches, follow live, and jump from a line to the metrics of that moment. Off until you turn it on per host.
- **Alerts.** Rules for values, missing hosts and containers, log lines, and anything unlike other days. A rule shows how often it would have spoken up last week *before* you save it.
- **Incidents.** Related alerts become one incident with a timeline, so a power cut is one message and not twenty. Silences and planned maintenance keep quiet when you want them to.
- **Messages** by ntfy, Gotify, Discord, Slack, Telegram, email or webhook.
- **Daily digest.** Incidents, changes, storage that fills up and pending updates, once a day.
- **Copilot.** Ask what is going on, and have an incident summed up. [More below](#copilot-and-ai-agents).

### Act

- **Actions.** Start, stop and restart containers, stacks, services, VMs and hosts. The dialog first says what goes down with it.
- **Runbooks.** Steps, checks, waits and approvals, started by hand, on a schedule or by an alert. Edit them as a form or as YAML.
- **Updates.** Pending packages from apt, dnf, zypper, pacman and apk. Roll them out in an order that updates guests before the host they run on, and stops at the first failure.
- **Terminal.** A shell on a host or in a container, right in the browser. Its output is recorded.

### Run it with peace of mind

- **Accounts and roles,** two-factor sign-in, recovery codes, session control, optional guest access and an audit log.
- **Single sign-on** over OpenID Connect, with rules that turn a group or an address into a role.
- **API.** Tokens with scopes, documentation inside Nexora and an OpenAPI file.
- **Copies on other machines.** Every few minutes an encrypted copy goes to a NAS, cloud storage, WebDAV or any machine with SSH, as many as you like. Nexora deletes old ones, and tests by itself that they can be restored.
- **Recovery.** If its machine dies, one code brings Nexora back on a new one, with users, settings, dashboards and history.
- **A watcher from outside.** Healthchecks.io or Uptime Kuma tells you when Nexora itself is gone.
- **Backups** on the machine itself, on a schedule, for going back after a mistake or an update.
- **Fast by keyboard.** <kbd>Ctrl</kbd> <kbd>K</kbd> finds any page, host, dashboard or action, and <kbd>?</kbd> lists the shortcuts.
- **Yours to style.** Dark and light, seven accent colors, comfortable or compact.

## Copilot and AI agents

Nothing of this is on at first, and nothing about your lab goes to an AI until you connect one. There are three ways.

| | How | What it costs |
| --- | --- | --- |
| **On your own hardware** | Ollama, LM Studio, vLLM, or another server with an OpenAI-compatible API. For models such as Hermes, Llama or Qwen that can use tools. | Nothing, and nothing leaves your network |
| **With an API key** | Claude, ChatGPT (OpenAI), Gemini, Grok, DeepSeek, Mistral, Groq, OpenRouter or NVIDIA | What the company charges. Gemini, Groq, OpenRouter and NVIDIA have free allowances with limits |
| **Your own AI agent** | Claude Code, Codex, OpenCode, Gemini CLI or Hermes Agent connects to Nexora over MCP | It keeps its own login, so what you have already |

- **It looks things up, and can't act.** It may suggest an action if you allow that. A person approves it, and the host has to allow it as well.
- **It sees what you may see,** and logs only if you switch them on. Passwords and tokens that Nexora recognizes are taken out first.
- **Nexora tries a connection before it can be used,** so you see at once whether your key and model work.

> [!NOTE]
> A ChatGPT or Claude *subscription* is not an API key and can't power the copilot. Connect Codex or Claude Code as your own agent instead.

<details>
<summary><b>What has been tried, and what has not</b></summary>

<br>

- **Claude Code, Codex and OpenCode** were connected to Nexora and have used its tools.
- **Gemini CLI and Hermes Agent** are described after their own documentation, and have not been tried yet.
- **The AI companies and local servers** are connected as their documentation says, and tested against stand-ins that answer the way it describes, not with a real key. That is why Nexora tests your connection first. If it fails although your key is right, please [open an issue](https://github.com/johnvexcoder/nexora-lab/issues).

</details>

How to set it up: [Copilot and AI agents](PRODUCTION.md#copilot-and-ai-agents) in the full guide.

## How it works

```mermaid
flowchart LR
  subgraph hosts["Your hosts"]
    A1["Nexora Agent<br/>Proxmox node"]
    A2["Nexora Agent<br/>Docker host"]
    A3["Nexora Agent<br/>any Linux machine"]
  end

  subgraph lab["Nexora Lab"]
    W["Web interface"]
    C["Core<br/>telemetry, alerts, runbooks"]
    D[("SQLite")]
  end

  A1 -- "mutual TLS, outbound only" --> C
  A2 --> C
  A3 --> C
  P["Proxmox VE API<br/>optional"] -.-> C
  C --- D
  C -. optional .-> V["VictoriaMetrics<br/>VictoriaLogs"]
  C --> N["ntfy, Discord, email…"]
  C -. optional .-> AI["An AI you choose"]
  C --- W
  W --> B["Browser, phone, TV"]
```

- **Agents connect to Nexora, never the other way round.** Monitored hosts open no port.
- **One database file.** SQLite holds the settings and recent history. The two Victoria containers are optional and add months or years.
- **Reading and acting are separate.** The part of the agent that reports runs without root. A second service carries out actions, and it stays off until root on that host allows something.

## Installation

> [!NOTE]
> Nexora Lab is a release candidate. It is well tested by its automated tests, but the full acceptance run on clean servers in [RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md) is still open. Single sign-on, phone notifications, cloud storage and the AI providers were tested against stand-ins that follow the documentation, not against the real services yet. Keep Nexora on a trusted network and keep backups.

| | You need |
| --- | --- |
| **System** | One Linux host, x86-64 or ARM64. Debian and Ubuntu are the main targets. |
| **Software** | Git, OpenSSL, and Docker Engine with the Compose plugin |
| **Resources** | About 2 GB of memory and 5 GB of free disk space to start with |

### 1. Get the code

```bash
git clone https://github.com/johnvexcoder/nexora-lab.git
cd nexora-lab
```

### 2. Create the configuration

This copies the example and fills in a random key that encrypts stored passwords and tokens.

```bash
cp .env.example .env
chmod 600 .env
sed -i "s|^SECRET_ENCRYPTION_KEY=.*|SECRET_ENCRYPTION_KEY=$(openssl rand -hex 32)|" .env
```

> [!IMPORTANT]
> Keep a copy of `.env` somewhere safe. Without that key, a backup can't be read in full. Once Nexora runs, [let it keep copies on another machine](PRODUCTION.md#copies-on-other-machines): those bring the key along.

### 3. Start it

```bash
docker compose up -d --build --wait
```

### 4. Sign in

```bash
docker compose exec backend cat /data/.admin-initial-password
```

Open **http://localhost:3000**, sign in as `admin` with that password, change it, and turn on two-factor sign-in. Then remove the file:

```bash
docker compose exec backend rm -f /data/.admin-initial-password
```

### 5. Open it to your network

At first only the machine itself can reach Nexora. For the rest of your network, set its address in `.env`:

```dotenv
DASHBOARD_BIND_ADDRESS=192.168.1.10
CORS_ORIGIN=http://192.168.1.10:3000
AGENT_TLS_BIND_ADDRESS=192.168.1.10
```

Apply it with `docker compose up -d`, and allow TCP 3000 and 4443 from your own network only. To use it from outside, take a VPN or [put it behind HTTPS](PRODUCTION.md#optional-https-and-internet-exposure). Never forward port 3000 on your router.

The full guide, with HTTPS, backups and recovery, is in **[PRODUCTION.md](PRODUCTION.md)**.

## Add your hosts

1. In Nexora, open **Settings → Agents → Enroll a host** and create a token.
2. Copy the install command it shows, run it on the host as root, and paste the token when it asks.
3. The host appears within seconds, with the badges **mTLS** and **Live**.

By default a host only reports. To let Nexora do things there, say so on the host itself:

```bash
sudo nexora-agent operator allow containers services updates
```

`nexora-agent operator help` lists all it can allow, and how to leave single containers or services out.

The install command downloads the newest [Nexora Agent release](https://github.com/johnvexcoder/nexora-agent/releases).

**Using Proxmox VE?** The agent on a node covers temperatures, disks and ZFS. For VMs and LXC guests, also create a read-only API token in Proxmox and set `PROXMOX_HOST`, `PROXMOX_TOKEN_ID` and `PROXMOX_TOKEN_SECRET` in `.env`.

## Configuration

Everyday settings are in the interface. The rest is in `.env`; run `docker compose up -d` after a change. These are the ones most people touch, and [.env.example](.env.example) explains them all.

| Setting | Default | What it does |
| --- | --- | --- |
| `DASHBOARD_BIND_ADDRESS` | `127.0.0.1` | Address Nexora listens on |
| `DASHBOARD_PORT` | `3000` | Port of the web interface |
| `CORS_ORIGIN` | `http://localhost:3000` | The exact address you type in the browser |
| `AGENT_TLS_BIND_ADDRESS` | `127.0.0.1` | Address agents connect to with mutual TLS |
| `AGENT_TLS_PORT` | `4443` | Port for agents |
| `SECRET_ENCRYPTION_KEY` | – | Encrypts stored secrets. Don't just change it, [replace it like this](PRODUCTION.md#the-encryption-key) |
| `DEPLOYMENT_PROFILE` | `lan` | `lan` for a trusted network, `hardened` behind HTTPS |
| `COOKIE_SECURE` | `false` | `true` when you open Nexora over HTTPS |
| `TRUST_PROXY` | `1` | `2` with a reverse proxy of your own in front |
| `MOCK_MODE` | `false` | `true` runs the demo |
| `HISTORY_ROLLUP_DAYS` | `30` | Days of metrics kept in the database |
| `LOG_HISTORY_DAYS` | `7` | Days of logs kept, up to `LOG_HISTORY_MAX_MB` |
| `METRICS_EXPORT_TOKEN` | – | Turns on `/metrics` for Prometheus and Grafana |

<details>
<summary><b>Keep metrics and logs for months or years</b></summary>

<br>

Nexora comes with optional containers for both. Add this to `.env` and run `docker compose up -d --wait`:

```dotenv
COMPOSE_PROFILES=metrics,logs
VICTORIAMETRICS_URL=http://victoriametrics:8428
METRICS_RETENTION_DAYS=365
VICTORIALOGS_URL=http://victorialogs:9428
LOGS_RETENTION_DAYS=90
```

What Nexora has collected so far is copied over. More in [Long-term metrics](PRODUCTION.md#long-term-metrics) and [Long-term logs](PRODUCTION.md#long-term-logs).

</details>

## Everyday tasks

| Task | How |
| --- | --- |
| **Update Nexora** | Make a backup, then `git pull` and `docker compose up -d --build --wait` |
| **Back up** | Settings → Backups, or `docker compose exec backend node dist/cli/dashboardctl.js backup` |
| **Survive a dead machine** | Settings → Backups → Recovery code, then Add storage. [How it works](PRODUCTION.md#copies-on-other-machines) |
| **Bring it back on a new machine** | `dashboardctl recover` with the recovery code, see [On a new machine](PRODUCTION.md#on-a-new-machine) |
| **Restore a backup** | Done with Nexora stopped, see [Restore and disaster recovery](PRODUCTION.md#restore-and-disaster-recovery) |
| **Reset the admin password** | Stop the backend, then `docker compose run --rm --no-deps backend node dist/cli/dashboardctl.js reset-admin` |
| **Look at its own logs** | `docker compose logs --tail=100 backend frontend` |
| **Check that it runs** | `curl http://localhost:3000/api/health` |
| **Remove it** | `docker compose down` keeps your data in its volume |

Coming from an earlier version? The database is upgraded at the first start and can't go back, so [read this first](PRODUCTION.md#upgrade-and-rollback).

## Security

- **You decide what Nexora may do.** Each host has its own list, only root on that host can change it, and it is empty at first.
- **Agents prove who they are** with a certificate that is renewed on its own and can be revoked in the interface. Actions are signed by Nexora and checked by the host.
- **Delicate things ask again.** Terminals, accounts and sign-in settings want your password or authenticator code, and drastic actions want the host's name.
- **Secrets are encrypted** where they are stored, and never shown again.
- **AI is kept on a short leash.** It is off at first, reads only, and can't approve its own suggestions.
- **Everything is on record.** Who did what, when and from where, in the audit log here and in the log of the host.
- **An emergency lock** stops actions, runbooks and terminals and closes wallboards and the status page.

| Role | Look | Restart things, run runbooks, take on incidents | Rules, runbooks, terminals, settings |
| --- | :---: | :---: | :---: |
| **Guest** (off at first) | what you allow | | |
| **Viewer** | Yes | | |
| **Operator** | Yes | Yes | |
| **Administrator** | Yes | Yes | Yes |

Both parts had a security review for this version, and what it found is fixed and covered by tests. That was done by those who build Nexora, not by an independent firm, and nobody can promise software without a hole. So keep Nexora up to date, on a trusted network or behind HTTPS, and allow only what you use. [Security, and what to know about it](PRODUCTION.md#security-and-what-to-know-about-it) says where the protection ends.

Found a security problem? Please don't post the details in public. [Open an issue](https://github.com/johnvexcoder/nexora-lab/issues) that only says you found one, and you'll hear how to send them.

## Troubleshooting

<details>
<summary><b>The page opens, but sign-in or live updates fail</b></summary>

<br>

`CORS_ORIGIN` must be exactly what is in the address bar, with `http://` or `https://` and the port. `COOKIE_SECURE=true` works only over HTTPS. Behind a proxy, `/ws` has to pass WebSocket upgrades.

</details>

<details>
<summary><b>A host doesn't show up</b></summary>

<br>

Run `sudo nexora-agent diagnose` on the host. It checks the address, the certificate and the key, and says what is wrong. Check that the host can reach TCP 3000 and 4443, and that its clock is right.

</details>

<details>
<summary><b>A button is grey, or a host "doesn't allow" something</b></summary>

<br>

That host hasn't allowed it. The message holds the command to run there.

</details>

<details>
<summary><b>The Logs page is empty</b></summary>

<br>

Logs are off until you turn them on for a host: run the installer there again with `--logs`, and `--docker` for container logs. The host list on the Logs page says what is missing.

</details>

<details>
<summary><b>No alert message arrives</b></summary>

<br>

Press **Test** on the channel; the answer says what went wrong. If the test arrives, look at the channel's lowest severity and at the incident's timeline.

</details>

More in [Troubleshooting and recovery](PRODUCTION.md#troubleshooting-and-recovery). Still stuck? [Open an issue](https://github.com/johnvexcoder/nexora-lab/issues).

## Documentation

| Document | What it covers |
| --- | --- |
| **[PRODUCTION.md](PRODUCTION.md)** | Installing, HTTPS, single sign-on, AI, API, metrics, logs, alerts, actions, dashboards, copies, backups, recovery, Kubernetes and security |
| **API** | In your own Nexora under `/docs/api` |
| **[SETUP.md](SETUP.md)** | Working on the code |
| **[PROTOCOL.md](PROTOCOL.md)** | How Nexora and its agents talk to each other |
| **[RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md)** | What has to be checked before a release |
| **[Nexora Agent](https://github.com/johnvexcoder/nexora-agent)** | Installing and configuring the agent |

## Development

You need Node.js 24 and npm.

```bash
npm ci
cp .env.example backend/.env
npm run dev
```

In `backend/.env`, set `DEPLOYMENT_PROFILE=development`, `MOCK_MODE=true`, `CORS_ORIGIN=http://localhost:5173` and `DATA_DIR=./data`. The interface is then on http://localhost:5173 and the first password in `backend/data/.admin-initial-password`.

```bash
npm test && npm run lint && npm run typecheck && npm run build
npm run e2e
```

The last one opens the built interface in Chrome or Chromium and clicks through it. If it doesn't find your browser, set `CHROME=/path/to/chrome`.

| Part | Built with |
| --- | --- |
| **Interface** | React 19, TypeScript, Vite, Tailwind CSS 4, TanStack, ECharts, xterm.js |
| **Core** | Node.js 24, TypeScript, Express, WebSocket, SQLite |
| **Agent** | Go, standard library only |
| **Optional storage** | VictoriaMetrics, VictoriaLogs |

Ideas, bug reports and pull requests are welcome. For something larger, please open an issue first so we can talk it through.

## Support the project

Nexora is free, and made in spare time. If it is useful to you, here is how to help:

- **[Buy me a coffee on Ko-fi](https://ko-fi.com/johnvexcoder)**. Every bit goes into more time for Nexora.
- **Star this repository**, so that others find it.
- **[Report what doesn't work](https://github.com/johnvexcoder/nexora-lab/issues)**, or say what you miss.

<div align="center">

[![Support me on Ko-fi](https://img.shields.io/static/v1?style=for-the-badge&label=Support%20me%20on&message=Ko-fi&color=FF5E5B&logo=kofi&logoColor=white)](https://ko-fi.com/johnvexcoder)

</div>

## Credits

Nexora stands on the work of many open source projects, among them [React](https://react.dev), [Vite](https://vite.dev), [Tailwind CSS](https://tailwindcss.com), [Radix](https://www.radix-ui.com), [TanStack](https://tanstack.com), [Apache ECharts](https://echarts.apache.org), [xterm.js](https://xtermjs.org), [Lucide](https://lucide.dev), [Simple Icons](https://simpleicons.org), [SQLite](https://sqlite.org) and [VictoriaMetrics](https://victoriametrics.com). Product names and logos belong to their owners.

## License

[GNU General Public License v3.0 or later](LICENSE). You may use, change and share Nexora. If you pass on a changed version, share its source under the same license.

---

<div align="center">

<img src="frontend/public/branding/nexora-core-160.png" width="48" alt="Nexora">

**Designed and built by [John Vex Coder](https://github.com/johnvexcoder)**

[GitHub](https://github.com/johnvexcoder) · [Ko-fi](https://ko-fi.com/johnvexcoder) · [Nexora Agent](https://github.com/johnvexcoder/nexora-agent)

<sub>Made for people who run their own servers.</sub>

</div>
