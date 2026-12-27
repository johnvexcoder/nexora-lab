# Nexora Lab release acceptance checklist

This checklist applies to the reviewed Nexora Lab and Nexora Agent revisions together. The current release candidate is **not production certified** until every required check below has been performed on a clean supported host and its result recorded. Use disposable test data for upgrade, restore, and rollback exercises. Do not test destructive recovery against a production volume.

Record the Core and Agent commit IDs, image digests, host OS and architecture, Docker Engine and Compose versions, date, tester, and the location of private evidence. Keep credentials, keys, database exports, and full logs out of this document.

Local preflight on 2026-12-28: Core lint, typecheck, production build, 738 unit tests and 100 browser tests passed, and so did the Agent's Go tests and the 59 tests of the older Node agent. AI providers, single sign-on and push notifications were tested against stand-ins that follow the documentation of the real services. The release workflows have not run yet. Docker Engine and Compose are not available on the machine this was done on, so the Compose and clean-host gates remain open. These local results do not certify a production deployment.

| Gate | Acceptance evidence | Result |
| --- | --- | --- |
| Source and build | Reviewed Core and Agent commits are fixed; both working trees are clean; lint, typecheck, tests, and production builds pass; `docker compose config --quiet` and a fresh Compose build pass on the target architecture. | Not run |
| Clean Core install | A new dedicated data volume starts without permission errors; health and authenticated readiness endpoints respond; administrator setup, login, logout, and restart work; mock mode is off. | Not run |
| Browser and HTTPS | Dashboard and Network Map load through the intended HTTPS origin; WebSocket live updates reconnect after a brief outage; secure cookies, CORS, and restricted network exposure are verified. | Not run |
| Agent install and pairing | Install the Agent on a supported clean Linux host using a root-readable key file and reviewed release; registration, heartbeat, telemetry, and capability reporting appear in Core. | Not run |
| Agent failure recovery | Temporarily disconnect the test Agent from Core; verify bounded retry, event queue persistence across Agent restart, and delivery after reconnection; rotate its key and confirm the old key is rejected. | Not run |
| Optional collectors | On hosts where enabled, verify Proxmox, Docker, SMART, sensors, network data, and logs against the source. Confirm unavailable metrics are marked unavailable, not measured as zero. Check Agent CPU and I/O load under the chosen polling interval. | Not run |
| Alerts and messages | Stop a test host's agent and confirm one incident, one message per channel in use, and a message when it is over. Check that a silence and a weekly maintenance window keep quiet, and that messages held back by an outage arrive afterwards. | Not run |
| Actions, updates and terminals | On a disposable host, check that nothing is possible before `nexora-agent operator allow`, that each allowed kind works and a left-out name is refused, and that `deny all` and the emergency lock stop a running terminal. Install real package updates and restart the host from a runbook. | Not run |
| Dashboards, wallboards and status page | Open a wallboard link in a browser that isn't signed in; confirm that it shows its dashboards, that other API paths are refused, and that renewing the link cuts it off. Publish the status page, stop a listed container, and confirm that the page says so and names nothing that wasn't typed for it. | Not run |
| Single sign-on | Sign in with a real authentik, Authelia, Keycloak and Google; confirm that a group or address gets its role, that others stay out, and that a super administrator still gets in with a password while the provider is down. | Not run |
| Copilot and AI agents | With a real key for each listed provider and a model on Ollama, LM Studio and vLLM: the connection test passes, a question is answered with lookups, and a wrong key gives a clear message. Connect Gemini CLI and Hermes Agent. Remove from the list whatever doesn't work. | Not run |
| Phone | Install Nexora on a real Android phone and iPhone over HTTPS, and receive an incident while it is closed. | Not run |
| Release workflow | Tag a pre-release such as `v1.1.0-rc.1`, and check that the images start on x86-64 and ARM64, that the signatures verify as described in PRODUCTION.md, and that nothing became `latest`. | Not run |
| Backup and restore | Create and export a consistent database backup and matching encryption key; restore them to a separate disposable stack; verify login, settings, agent keys, telemetry, and a fresh backup. | Not run |
| Upgrade and rollback | Upgrade a disposable copy of a prior supported release, including its data; verify application behavior and schema. Restore the prior database **and matching key** when testing rollback; do not rely on image rollback alone. | Not run |
| Security and exposure | Confirm only intended frontend/proxy ports are reachable, backend port 4000 and Docker sockets are not exposed, secrets are absent from logs/artifacts, and administrator/Agent RBAC and key rejection work. | Not run |
| Final review | Record deviations and known issues, approve the exact Core and Agent commits/images, and retain the recovery procedure and backup evidence before tagging or deployment. | Not run |

Follow [Core production operations](PRODUCTION.md) and the reviewed Agent `PRODUCTION.md` for commands and expected configuration. A passing unit suite or a mock browser preview does not replace these host-level checks.
