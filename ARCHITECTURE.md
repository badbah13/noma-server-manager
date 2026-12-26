# Architecture

## Overview

```text
Desktop app (Electron + React)      CLI (noma)            Remote client / web (future)
            │                            │                              │
            └──────────────┬─────────────┴──────────────┬───────────────┘
                           ▼                            ▼
              Local daemon HTTP API (loopback)   Noma agent (token + TLS)
                           │
                           ▼
                 ServerManager (packages/server-manager)
                           │
     ┌───────────┬─────────┼──────────┬─────────────┬──────────────┐
     ▼           ▼         ▼          ▼             ▼              ▼
 packages/   packages/  packages/  packages/   packages/       real Minecraft
 minecraft     java     backups    database     shared          processes,
 (providers) (Adoptium) (zip)     (sql.js)     (types,         files, Modrinth
                                               security)
```

All server-management logic lives in `packages/server-manager`. React components, the Electron main process and the CLI only call the local daemon API through `NomaClient`. Business logic is not duplicated in the UI.

## Packages

- `packages/shared` — domain types (`ServerRecord`, `RuntimeSnapshot`, `NomaEvent`, ...), error type, path and input validation, version parsing, JVM argument validation, formatting. Uses Node APIs in `paths.ts`; the renderer only imports pure helpers (formatting, labels, type-only imports), which Vite tree-shakes.
- `packages/java` — Java detection (PATH, JAVA_HOME, common install folders, downloaded runtimes), version parsing, Minecraft→Java compatibility rules, Adoptium Temurin download with SHA-256 check.
- `packages/minecraft` — version resolvers per server type (Mojang manifest, PaperMC Fill v3, Purpur, Fabric Meta, Forge promotions, NeoForge Maven), downloader with checksum verification and atomic install, `server.properties` parsing/writing, player file parsing, mod/plugin scanning, Modrinth search/installation.
- `packages/backups` — zip create/extract with own CRC-32 verification, zip-slip and symlink protection, size limits, backup/restore/prune logic.
- `packages/database` — SQLite via `sql.js` WASM with migrations (schema version table, v1→v2 migration, rollback on failure, corruption detection) and repositories for servers, profiles, players, backups, mods, plugins, tasks, notifications, activity, metrics, settings, agents.
- `packages/server-manager` — `ServerManager` (lifecycle, console, players, config, backups, schedules, health, diagnostics, worlds, files, updates, profiles, import), process/console/metrics/logger/secrets modules, scheduler (croner), health checks, the HTTP API (`api/server.ts`), typed client (`api/client.ts`), daemon (`daemon.ts`).

## Local daemon

- `runDaemon()` starts `ServerManager` and the API server on `127.0.0.1` with a random port and a random bearer token written to `<dataDir>/daemon.json`.
- `ensureDaemon()` reuses a running daemon (ping) or spawns one; the desktop main process spawns the bundled daemon with Electron's Node mode, the CLI spawns its own entry.
- The API requires `Authorization: Bearer <token>` for every `/api/*` route except `/api/health`. It checks the `Host` header (DNS rebinding protection) and applies per-IP rate limits (1200 requests/min, 20 failed auth/min).
- Events (status, console lines, install progress, backups, schedules, notifications, ...) are streamed to clients over Server-Sent Events (`/api/events`). The Electron main process forwards them to the renderer via IPC and shows desktop notifications.

## Desktop app

- `apps/desktop/src/main.ts` — single-instance lock, window creation with `contextIsolation` and `sandbox`, navigation to external URLs blocked, IPC handlers: `noma:request` (all API calls), dialogs for files/folders, open path, copy, notify, upload file, upload world archive, download to file.
- `apps/desktop/src/preload.ts` — exposes `window.noma` through `contextBridge` only. The renderer has no Node access and a strict Content-Security-Policy (`connect-src 'none'`).
- `apps/desktop/renderer/src` — React UI. `App.tsx` holds servers, settings, selected server, page state and event subscriptions. Pages under `src/pages/` use `useLoad` (loading/error/reload and optional polling) and `useNomaEvent`. Reusable UI primitives are in `ui.tsx`.
- Page list: Dashboard, Servers, Setup wizard (onboarding/create/import), Overview, Console, Players, Configuration, Content (Mods/Plugins), Backups, Schedules, Monitoring, Health, Files, Worlds, Network & sharing, External access, Settings.

## Data storage and logs

- SQLite database `<dataDir>/noma.db`. Server folders contain `.noma/server.json` (install metadata); it is rebuilt from the database after a restore.
- Backups are zips in `<dataDir>/backups/<serverId>/` (or the configured folder) and exclude `logs/`, `cache/`, `.noma/`, `backups/`, `session.lock` and temporary files.
- Application logs in `<dataDir>/logs/application`, per-server logs in `logs/servers`, crash logs in `logs/crashes`. Secrets (Discord webhook, agent tokens) are encrypted with AES-256-GCM using `<dataDir>/secrets.key`; logger redaction removes tokens, webhook URLs and `user:pass@` URL credentials.

## Scheduler and crash recovery

- Tasks are stored in SQLite and armed with `croner` at startup and after each change; next run is computed from the cron expression. A periodic restart setting (every N hours) warns players at 5 and 1 minute.
- When a process exits unexpectedly the manager classifies the crash (out of memory, Java crash, mod crash, server crash, unknown), saves crash info and the log tail, emits events/notifications, and restarts after a delay when auto-restart is enabled. Restarts are limited to `maxRestarts` in `restartWindowMinutes` (default 3 in 10 minutes) to stop crash loops.

## Import

`inspectImport()` reads a server folder or jar without modifying it and detects software, Minecraft version, loader, mods, plugins, world, port, EULA and required Java. `importServer()` registers the folder with Noma and stores a `.noma/server.json` when possible.

## Remote agent

`noma agent serve --port 7443 --host 0.0.0.0 --token <token> [--tls-cert <pem> --tls-key <pem>]` runs the same API and manager with `isAgent: true` (no daemon.json written). It exposes only the controlled API operations (status, lifecycle, console, players, backups, files, configuration, worlds, monitoring, health, updates), never a generic shell. Non-loopback hosts are refused unless TLS is configured or `--insecure` is given explicitly. The web SaaS layer described in the product plan is not implemented in this version.

## External access

All external access logic lives in `packages/server-manager/src/connectivity/`:

- `external-access.ts` — `ExternalAccessService`: per-server config (`external_access` table, migration 3), public address selection, recommendations, connectivity tests, firewall check/rule, tunnel lifecycle and auto start/stop hooks from `ServerManager`.
- `public-ip.ts` — configurable public IPv4/IPv6 services, CGNAT and public-range checks; `local-net.ts` — LAN interfaces, IPv6 availability, TCP listen check; `firewall.ts` — Windows Firewall detection (`Get-NetFirewallPortFilter`/`Get-NetFirewallRule`) and one-port rule creation (`netsh advfirewall`).
- `probe.ts` — connectivity probe (`/probe?host=&port=`, `/health`, rate limits, SSRF guard that refuses private/loopback/CGNAT targets unless explicitly allowed for local tests).
- `tunnel/` — tunnel provider interface and registry (`provider.ts`), `NomaRelayTunnelProvider`, agent (`agent.ts`), relay (`relay.ts`), frame crypto (`protocol.ts`) and stream channels (`channel.ts`).

```text
Minecraft player TCP client ──► relay public port (raw TCP)
                                      │  TLS + AES-256-GCM frames
                                      │  (agent makes the outbound connection)
                                      ▼
                         Tunnel agent on the Minecraft host ──► 127.0.0.1:<server port>
```

- The tunnel carries raw TCP only. It is never routed through the daemon HTTP API and cannot reach the management API, a shell or server files: the agent dials only the server's configured TCP port.
- Probe test path: app → probe HTTP → public host:port (→ relay → agent → server). Without a probe, an unreachable probe, or no public target, the result is `unverified`; success is only shown for a confirming probe answer.
- Relay URL scheme: `tls://` on the Internet; `tcp://` is accepted for loopback only. Default relay and probe addresses are empty, so tunnel connection needs a configured relay.
- CLI services: `noma relay serve` (control port, public host and advertised host, port range, state file) and `noma probe serve` (host, port, timeout; `--allow-private-targets` for local tests only).

## Installed files layout

```text
apps/desktop/dist/main/{main.cjs,preload.cjs}   Electron main + preload
apps/desktop/dist/daemon/{daemon.cjs,sql-wasm.wasm}
apps/desktop/dist/renderer/                     Vite build of the UI
apps/cli/dist/{noma.cjs,sql-wasm.wasm}
release/                                        electron-builder output
```
