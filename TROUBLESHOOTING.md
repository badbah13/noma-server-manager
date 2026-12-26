# Troubleshooting

## The server does not start

Open **Health & diagnostics** (or run `noma server diagnostics <id>`). It checks Java, Java architecture, RAM, disk space, port, server files, world, EULA, mods, plugins and backups, with a hint for each problem.

Common causes:

- **Java not found / wrong version** — the server status shows the required Java. Go to **Settings → Java** or **Overview → Server settings** and pick a compatible runtime, or download one with the "Download Java N" buttons (Eclipse Temurin from Adoptium). Example: Minecraft 1.21.x needs Java 21, newer versions need Java 25, old versions need Java 8/16/17.
- **EULA not accepted** — the Minecraft EULA must be accepted explicitly. Press **Accept EULA** on the Overview page. In the CLI, accept it with `--accept-eula` when you create a server, or write `noma server raw <id> eula.txt --set eula=true`.
- **Port 25565 is already in use** — stop the other program, or change the port on **Network & sharing** (or `noma server config <id> server-port=25566`). Restart the server after a port change.
- **Memory too high** — Noma limits memory to a safe share of this computer's RAM. Lower the value in **Overview → Server settings**.
- **Server files missing** — press **Install server software** on the Overview page or `noma server install <id>`.

## The installer or download failed

- Check the internet connection and try again. Version lists come from live APIs (Mojang, PaperMC, Purpur, Fabric, Forge, NeoForge). If an API is down, Noma shows the error on the version step with a retry button.
- The download goes to a temporary file and is checked before it is used. A failed download never replaces working server files. Press Install again.
- Check disk space for `%TEMP%` and the server folder.

## The server stops unexpectedly

The Overview page shows a crash card with the exit code, possible causes, **View Crash Report**, **View Latest Log**, **Restart Server** and **Disable Auto-Restart**. Crash details are also in the `logs/crashes` folder of the data directory.

- Automatic restart is on by default with crash-loop protection: at most 3 restarts in 10 minutes (these limits can be changed through the local API). When the limit is reached, the server stays stopped so it does not loop forever.
- Out-of-memory crashes appear in the crash details and log tail. Reduce mods or increase memory if the computer has enough RAM.

## A configuration change did not apply

Minecraft reads `server.properties` at startup. Settings marked **restart** need a server restart. If you change `server.properties` while the server is running, Minecraft can write its own (old) values back when it stops — stop the server first, change the value, then start it again. Changes marked **edited** are written to the file immediately when you press Save.

## Restore did not bring back the newest configuration

A backup contains the files as they were **when the backup was created**. Restore also creates a safety backup of the current state first (shown in the backup list), so you can restore that safety backup to undo a restore.

## A player cannot join from outside the network

Open **External access** for the selected server. It shows every address separately and never shows a LAN address as a public one.

- **The LAN address (`192.168.x.x:25565`) only works on the same network.** For the internet choose Port forwarding, Tunnel or Noma Relay.
- **Port forwarding**: the router needs a TCP rule for the Minecraft port to this computer's LAN address (the page shows the exact values). Then press **Test external access**. Local listening alone does not prove reachability.
- **Test says "could not be verified"**: no probe service is configured or the probe cannot be reached. Set a probe address under **External access → Connectivity services**. Noma never shows a false success without a probe answer.
- **Test says "not reachable"**: the page lists possible causes (missing port forwarding, firewall, CGNAT, wrong IP, server not running). Check the firewall card on the same page; **Create firewall rule** adds one inbound rule for the TCP port only after you confirm.
- **Port forwarding may not work because your network appears to be behind CGNAT**: use **Tunnel** or **Noma Relay** instead. The tunnel needs only an outbound connection and no router changes.
- **Tunnel will not connect**: set a relay address under **External access** (per server or app default). The relay must be reachable on its control port over TLS (`tls://relay.example.com:7444`); `tcp://` is only for local tests on this computer. You can run your own relay with `noma relay serve --public-advertise-host <host>` on a machine with a public address.
- **Players can connect with an old address**: the public IP changed. The page shows the previous and current IP and updates the Minecraft address automatically. Update the DNS record of a custom domain at your domain provider.
- **Custom domain does not work**: Noma adds the port to the domain but does not manage DNS. Point the domain (A/AAAA or a CNAME for a tunnel address) at the public address.
- **Relay state**: registrations are kept in the relay state file (`--state-file`, default `<dataDir>/relay-state.json`). Remove a tunnel by deleting its servers or replacing its credentials in Noma; old registrations stop working after they expire or are revoked on the relay.
- Check that online mode and the whitelist are set as you want in **Configuration → Basic**.

## The page shows "Too many requests"

The local API allows 1200 requests per minute per client address and 20 failed sign-in attempts per minute. Wait up to a minute. If you see this while Noma is idle, check for another program or browser tab using the token from `daemon.json`; the desktop app makes one request per page load and does not poll faster than every 10 seconds.

## Desktop app opens with a blank page or "interface is not built"

Run `npm run build:desktop` (or `node scripts/build.mjs desktop`) and start again with `npm run start:desktop`. If the local service cannot start, run `noma daemon status` in a terminal to see more details.

## The CLI cannot find the daemon

The CLI and desktop share `<dataDir>/daemon.json`. If the daemon is not running, most commands start it automatically. Use the same `--data-dir` (or `NOMA_DATA_DIR`) for both. To see the local service state:

```bash
noma daemon status
noma daemon stop
```

## Where are logs and data?

Default data folder: `%APPDATA%\NomaServerManager` (open with **Settings → Application & security → Open data folder**).

```text
noma.db                 SQLite database (servers, backups, tasks, settings, ...)
daemon.json             local API address + access token (keep private)
secrets.key             key for encrypted secrets
relay-state.json        relay registrations (tunnel ids + token hashes only), when running a relay
logs/application/       Noma application log
logs/servers/<id>/      Minecraft session logs
logs/crashes/           crash details
backups/<serverId>/     backup archives
servers/                default server folders
runtimes/               Java runtimes downloaded by Noma
```

## Mods or plugins are flagged "Check compatibility"

The file's own metadata (for example `fabric.mod.json`, `mods.toml`, `plugin.yml`/`paper-plugin.yml`) says it does not list this Minecraft version or loader. It may still work; check the mod/plugin page. Details are shown in the Info dialog.

## How to get help

Press **Run Diagnostics** on **Health & diagnostics**, then **Copy diagnostic information**. The report contains Java, paths, port, disk and config checks; it does not contain tokens or the Discord webhook.
