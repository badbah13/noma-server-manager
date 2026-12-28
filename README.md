# Noma Server Manager

## Download (Beta)

**Beta release v1.0.3-beta.1:** https://github.com/badbah13/noma-server-manager/releases/tag/v1.0.3-beta.1

- Windows installer: `Noma.Server.Manager.Setup.1.0.3.exe`
- Portable exe: `Noma-Server-Manager-1.0.3-portable.exe`
- Android remote app (same Wi-Fi only): `Noma-Remote-Android-1.0.3-debug.apk`

> This is a beta. It may have bugs.

Noma is a lightweight desktop Minecraft server manager that makes creating and managing a Minecraft server easy.

Minecraft servers are free to create. So why make managing one complicated?

Noma handles the complicated parts while remaining lightweight and local.

## Core promises

- **Lightweight**: "Everything you need to manage your Minecraft server. Nothing you don't."
- **Privacy-first**: no Noma cloud required, no mandatory account, no telemetry, no tracking, no ads, no analytics, no subscription, no unnecessary data collection. Server files, worlds, configurations and backups stay local unless the user picks another service. Open source.
  - "Your servers. Your data. Your machine."
- **Free forever**: Core app is genuinely free forever. Not "3 servers free", not a trial, not "free until you need remote access". Open source. Free forever. No ads. No subscriptions.

**Competitors**: MineServe (free GPL-3.0 local edition with Bore and Playit tunnels, optional paid cloud), PocketMC (free/open-source Windows, Java/Bedrock, Playit), Crafty Controller (web panel), MC Server Manager, PanelMC.

**Differentiation**: lightweight + local + privacy-first + free forever + simple desktop UX.

## Native desktop experience

Download, install, open, create server, start. No Docker, database, Redis, reverse proxy, terminal install or web panel setup.

## Java + Bedrock

Both first-class.

- **Java**: Vanilla, Paper, Purpur, Fabric, Forge, NeoForge, others. TCP, default port 25565.
- **Bedrock**: Official Bedrock Dedicated Server. UDP, default port 19132. Bedrock-specific config, health checks, player management, worlds, network diagnostics.
- Never show irrelevant Java controls on a Bedrock server.

## Server management

- **Creation wizard**: Edition, Software, Version, Name, Location, Configuration, Install. Auto handles downloads, Java versions, EULA, initial config, directories, ports, startup config. Bedrock has its own simpler flow.
- **Controls**: start, stop, restart, delete, open folder, console, monitoring, health, players, worlds, backups, configuration, network, external access.

## Console

Live: real-time logs, commands, timestamps, error highlighting, auto-scroll, pause scrolling, search, clear, copy, restart/crash detection. No fake console output.

## Monitoring

Lightweight: CPU, RAM, process status, uptime, player count, network activity where available, health. Java-specific metrics for Java. No fake Java TPS/RAM semantics for Bedrock.

## Players

Online players, UUID where available, OP, whitelist/allowlist, kick, ban, unban, player info, commands. Bedrock uses its own mechanisms.

## Worlds and backups

- **Worlds**: list, folder access, active world, backup, restore, import, export.
- **Backups**: manual, scheduled, restore, delete, history, configurable retention. Local by default; cloud storage optional.

## External access page

"Make your server accessible to players outside your network."

### Option 1: Port forwarding

Public IP detection, local IP detection, port selection, TCP/UDP detection, firewall rules, router guidance, connectivity testing, CGNAT detection, dynamic IP detection.

Java: your-public-ip:25565. Bedrock: your-public-ip:19132.

### Option 2: Bore.pub (advertised zero-account tunnel)

Free public tunnel, no account, no signup, one-click. Bore is TCP only, so Java/TCP servers.

Noma auto: download/manage Bore client, start tunnel, detect public port, show public address, copy address, monitor, reconnect, stop with server if set.

### Option 3: Playit.gg (secondary)

Free third-party tunnel, account required, supports more scenarios including Bedrock. Shown under "Other tunnel providers", explicit user choice.

### Setup wizard

Promotes Bore.pub card; manual port forwarding as alternative; Playit.gg in a collapsed "Other tunnel providers" section.

## Transparency rule

Distinguish Noma infrastructure (no user traffic) from third-party tunnels (traffic passes through the chosen provider). Do not hide it.

## Noma Relay

Optional Noma-operated relay, never mandatory. TCP-based, so no Bedrock support claimed until a real UDP relay exists.

## Themes and customization

Dark, Light, System, Midnight, AMOLED, High Contrast. Accents: Copper, Blue, Green, Purple, Red, Teal. Animations: Full, Reduced, Off, System. Persist settings.

## UI philosophy

Simple first. Powerful when needed. Dashboard shows each server with status, software, players, port and protocol.

## Strongest message

- "Minecraft servers are free to create. So why make managing them complicated?"
- "Noma makes it easy."
- "Open source. Free forever. No ads. No tracking. No subscriptions."
- "Your servers. Your data. Your machine."
- "Everything you need. Nothing you don't."

## Final product identity

Noma Server Manager: a lightweight, open-source Minecraft server manager for people who just want to create a server and play.

**Core principles**: lightweight, open source, free forever, no ads, no tracking, no mandatory account, no mandatory cloud, local-first, native desktop, Java, Bedrock, easy external access, Bore.pub advertised as zero-account Java tunnel, Playit.gg optional secondary, real server management.

**Architecture**: keep Noma independent from third-party services. Bore, Playit, cloud storage and future integrations are optional adapters, never hidden dependencies.

## What works (verified)

- **Desktop app** (Electron + React + Vite): dashboard, servers, overview, console, players, configuration, mods, plugins, backups, schedules, monitoring, health & diagnostics, files, worlds, network & sharing, external access, settings. Dark mode by default, light mode available.
- **External access** for players on the internet: Port forwarding (guided values, Windows Firewall check and narrow rule creation, real public reachability test through a self-hosted probe), Tunnel and Noma Relay (outbound raw TCP tunnel: relay, encrypted agent, tunnel provider interface, per-server config, auto start/stop with the server), configurable public IP services, dynamic IP change detection, custom domain, CGNAT hints and a recommended method. Real Internet verification from a second network is still pending (see below).
- **Server software**: Vanilla, Paper, Purpur, Fabric, Forge, NeoForge. Versions come from live official APIs (Mojang, PaperMC Fill, Purpur, Fabric Meta, Forge promotions, NeoForge Maven). No versions are hardcoded.
- **Java**: detects installed Java runtimes, checks compatibility with the Minecraft version (Java 8/16/17/21/25 rules), and can download Eclipse Temurin from the official Adoptium API with SHA-256 verification.
- **Lifecycle**: start, stop (graceful `stop` with configurable timeout), force stop, restart, crash detection, automatic restart with crash-loop protection, real console streaming over Server-Sent Events.
- **EULA**: never accepted silently. You must accept explicitly.
- **Configuration**: friendly `server.properties` editor with restart badges and warnings, raw editor that keeps unknown properties, JSON list editor for whitelist/ops/bans.
- **Players**: real whitelist/op/ban data from the server files, online state from the server process, actions sent as real Minecraft commands (`whitelist add`, `op`, `ban`, `kick`, `tp`, ...).
- **Backups**: zip backups with SHA-256 metadata and CRC verification, automatic backups, retention, restore with a safety backup first, download and delete.
- **Schedules**: cron tasks (backup, restart, stop, start, command, announce), run-now, enable/disable, persisted in SQLite, survive restarts.
- **Mods and plugins**: scan real files, enable/disable (`.disabled`), remove, inspect metadata, search and install from Modrinth with hash verification, update check.
- **Monitoring, health checks, diagnostics report, world detection, file manager** with path-traversal protection, network info and port checks.
- **Discord webhook** notifications (optional, stored encrypted).
- **CLI** (`noma`) that uses the same local daemon API as the desktop app.
- **Remote agent** foundation: `noma agent serve` exposes the same controlled API (status, start, stop, console, players, backups, configuration, files) with token authentication and optional TLS. There is no shell endpoint.

## What is not built yet

- **Web SaaS** (`apps/web`): not implemented in this version. The local desktop app and CLI work independently and do not need it.
- **Linux and macOS installers**: the electron-builder configuration is included, but only the Windows installer is built and tested here.
- **External access from the real Internet**: everything is implemented and tested locally with separate relay, probe, target and client processes (including a Minecraft status handshake over the relay). A test from a second network (for example a phone on mobile data) is still pending. Noma never opens router ports by itself and never reports reachability without a real probe answer.
- **Bundled cloud relay/probe**: Noma Relay and the connectivity probe are self-hosted (`noma relay serve`, `noma probe serve`). No Noma-hosted relay or probe is included, and no third-party free tunnel (for example playit.gg) is integrated yet.
- **Player playtime** is shown only when the vanilla statistics files contain it.
- **TPS** is only available on Paper and Purpur (other server types show "—").

## Requirements

- Windows 10/11 (x64) for the built installer.
- A Java runtime that matches the Minecraft version you want to run. Noma can download one for you.
- Node.js 20+ only for development and building.

## Install and run

1. Run `Noma Server Manager Setup.exe` (built by `npm run dist:win`) and follow the installer. Existing server folders are not touched by install, update or uninstall.
2. Start Noma Server Manager. On first start the setup wizard detects Java, downloads versions from the official services, and lets you create your first server or import an existing one.
3. Accept the Minecraft EULA in the wizard (required by Mojang before a server can start).
4. Press **Start** on the Overview page. Copy the LAN address from **Network & sharing** for friends on the same network, or open **External access** to let players join from the internet (port forwarding, tunnel or Noma Relay).

For development and building from source, see [BUILD.md](BUILD.md).

## CLI examples

```bash
noma server list
noma server create --name "My SMP" --type paper --version 1.21.11 --memory 2048 --accept-eula
noma server start <id>
noma server status <id>
noma server console <id> --lines 50
noma server command <id> say Hello players
noma server players <id>
noma server config <id> motd="My SMP" difficulty=normal
noma server backup <id> --name "Before update"
noma server backups <id>
noma server restore <id> <backupId> --confirm
noma server stop <id>
noma --help
```

Optional external access services (run on a machine with a public address):

```bash
noma relay serve --public-advertise-host relay.example.com --control-port 7444
noma probe serve --host 0.0.0.0 --port 7435
```

Global options: `--data-dir <folder>`, `--json`, `--quiet`.

## Documentation

- [BUILD.md](BUILD.md) — development, build and installer steps
- [ARCHITECTURE.md](ARCHITECTURE.md) — packages, data flow, remote agent design
- [SECURITY.md](SECURITY.md) — security model and tested protections
- [TROUBLESHOOTING.md](TROUBLESHOOTING.md) — common problems and fixes

## License and downloads

Noma only downloads server software, mods and plugins from official or trusted public sources (Mojang, PaperMC, Purpur, FabricMC, Forge, NeoForge, Modrinth, Adoptium) and checks their published checksums where available. It does not bypass authentication, DRM or licenses, and it does not redistribute proprietary Minecraft assets.