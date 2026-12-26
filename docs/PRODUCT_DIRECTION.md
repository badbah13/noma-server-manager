# Noma — Complete Idea & Product Direction

Pasted by Badre, 2026-12-24.

## 1. Core idea
Noma is a lightweight desktop Minecraft server manager that makes creating and managing a Minecraft server easy.

Minecraft servers are free to create. So why make managing one complicated?

Noma handles the complicated parts while remaining lightweight and local.

## 2. Core promises
- Lightweight: "Everything you need to manage your Minecraft server. Nothing you don't."
- Privacy-first: no Noma cloud required, no mandatory account, no telemetry, no tracking, no ads, no analytics, no subscription, no unnecessary data collection. Server files, worlds, configurations and backups stay local unless the user picks another service. Open source.
  - "Your servers. Your data. Your machine."
- No claim that spying is literally impossible. Noma makes it technically unnecessary for Noma itself to receive user data.

## 3. Free forever
Core app is genuinely free forever. Not "3 servers free", not a trial, not "free until you need remote access".
Open source. Free forever. No ads. No subscriptions.

Competitors: MineServe (free GPL-3.0 local edition with Bore and Playit tunnels, optional paid cloud), PocketMC (free/open-source Windows, Java/Bedrock, Playit), Crafty Controller (web panel), MC Server Manager, PanelMC.

Differentiation: lightweight + local + privacy-first + free forever + simple desktop UX.

## 4. Native desktop experience
Download, install, open, create server, start. No Docker, database, Redis, reverse proxy, terminal install or web panel setup.

## 5. Java + Bedrock
Both first-class.

- Java: Vanilla, Paper, Purpur, Fabric, Forge, NeoForge, others. TCP, default port 25565.
- Bedrock: Official Bedrock Dedicated Server. UDP, default port 19132. Bedrock-specific config, health checks, player management, worlds, network diagnostics.
- Never show irrelevant Java controls on a Bedrock server.

## 6. Server management
- Creation wizard: Edition, Software, Version, Name, Location, Configuration, Install. Auto handles downloads, Java versions, EULA, initial config, directories, ports, startup config. Bedrock has its own simpler flow.
- Controls: start, stop, restart, delete, open folder, console, monitoring, health, players, worlds, backups, configuration, network, external access.

## 7. Console
Live: real-time logs, commands, timestamps, error highlighting, auto-scroll, pause scrolling, search, clear, copy, restart/crash detection. No fake console output.

## 8. Monitoring
Lightweight: CPU, RAM, process status, uptime, player count, network activity where available, health. Java-specific metrics for Java. No fake Java TPS/RAM semantics for Bedrock.

## 9. Players
Online players, UUID where available, OP, whitelist/allowlist, kick, ban, unban, player info, commands. Bedrock uses its own mechanisms.

## 10. Worlds and backups
- Worlds: list, folder access, active world, backup, restore, import, export.
- Backups: manual, scheduled, restore, delete, history, configurable retention. Local by default; cloud storage optional.

## 11. External Access page
"Make your server accessible to players outside your network."

## 12. Option 1: Port forwarding
Public IP detection, local IP detection, port selection, TCP/UDP detection, firewall rules, router guidance, connectivity testing, CGNAT detection, dynamic IP detection.

Java: your-public-ip:25565. Bedrock: your-public-ip:19132.

## 13. Option 2: Bore.pub (advertised zero-account tunnel)
Free public tunnel, no account, no signup, one-click. Bore is TCP only, so Java/TCP servers.

Noma auto: download/manage Bore client, start tunnel, detect public port, show public address, copy address, monitor, reconnect, stop with server if set.

## 14. Option 3: Playit.gg (secondary)
Free third-party tunnel, account required, supports more scenarios including Bedrock. Shown under "Other tunnel providers", explicit user choice.

## 15. Setup wizard
Promotes Bore.pub card; manual port forwarding as alternative; Playit.gg in a collapsed "Other tunnel providers" section.

## 16. Transparency rule
Distinguish Noma infrastructure (no user traffic) from third-party tunnels (traffic passes through the chosen provider). Do not hide it.

## 17. Noma Relay
Optional Noma-operated relay, never mandatory. TCP-based, so no Bedrock support claimed until a real UDP relay exists.

## 18. Themes and customization
Dark, Light, System, Midnight, AMOLED, High Contrast. Accents: Copper, Blue, Green, Purple, Red, Teal. Animations: Full, Reduced, Off, System. Persist settings.

## 19. UI philosophy
Simple first. Powerful when needed. Dashboard shows each server with status, software, players, port and protocol.

## 20. Strongest message
- "Minecraft servers are free to create. So why make managing them complicated?"
- "Noma makes it easy."
- "Open source. Free forever. No ads. No tracking. No subscriptions."
- "Your servers. Your data. Your machine."
- "Everything you need. Nothing you don't."

## 22. Final product identity
Noma Server Manager: a lightweight, open-source Minecraft server manager for people who just want to create a server and play.

Core principles: lightweight, open source, free forever, no ads, no tracking, no mandatory account, no mandatory cloud, local-first, native desktop, Java, Bedrock, easy external access, Bore.pub advertised as zero-account Java tunnel, Playit.gg optional secondary, real server management.

Architecture: keep Noma independent from third-party services. Bore, Playit, cloud storage and future integrations are optional adapters, never hidden dependencies.

## 22. Final product identity (duplicate entry, retained)
Noma Server Manager: a lightweight, open-source Minecraft server manager for people who just want to create a server and play.

Core principles: lightweight, open source, free forever, no ads, no tracking, no mandatory account, no mandatory cloud, local-first, native desktop, Java, Bedrock, easy external access, Bore.pub advertised as zero-account Java tunnel, Playit.gg optional secondary, real server management.

Architecture: keep Noma independent from third-party services. Bore, Playit, cloud storage and future integrations are optional adapters, never hidden dependencies.