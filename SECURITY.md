# Security model

Noma runs on your computer, controls real processes, and manages files in server folders. This document lists what it protects and how. All items below are covered by automated tests in `packages/shared/test/security.test.ts`, `packages/server-manager/test/security-api.test.ts`, `packages/backups/test/backups.test.ts` and `packages/desktop` (UI CSP / sandbox).

## Local API

- Listens on `127.0.0.1` only, on a random port, with a random 256-bit bearer token stored in `<dataDir>/daemon.json`. Every `/api/*` route except `/api/health` requires `Authorization: Bearer <token>`; comparisons use constant-time equality on SHA-256 hashes.
- The `Host` header is checked (only loopback names are accepted) to block DNS rebinding.
- Rate limits per client IP: 1200 requests per minute, and 20 failed authentication attempts per minute (returns 429 with `Retry-After`).
- Request bodies are JSON limited to 2 MB, except raw upload endpoints which are streamed to disk with a size limit (`maxUploadBytes`, default 256 MB, configurable).
- No CORS headers are sent. The desktop renderer cannot open network connections at all (`connect-src 'none'`; it talks to the main process over IPC only). The renderer runs with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`; navigation is blocked and external links open in the system browser (https only).
- Remote agent: token authentication is mandatory, non-loopback binding requires TLS unless `--insecure` is given explicitly. The agent exposes only controlled API routes, never a shell.

## External access and tunnels

- Tunnel credentials are generated per server (random tunnel id and 256-bit token), stored encrypted (`enc:v1:` with AES-256-GCM) and never returned by the API, shown in the UI, written to logs or included in the server summary. The relay state file stores only tunnel ids and SHA-256 token hashes.
- The agent opens only an outbound connection to the relay configured for it. The relay control protocol starts with a JSON handshake authenticated by the tunnel token (constant-time hash comparison), has a 10-second handshake timeout, a 4 KB handshake limit, per-IP failed-auth rate limiting (15/min), per-IP connection rate limiting (120/min), per-tunnel (32) and total (200) connection limits, 10-second target-connect deadlines, ping/pong health checks and registration expiry (24 h default, refreshed on connect). Registrations can be revoked on the relay and stay revoked across restarts.
- Transport on the Internet is TLS (`tls://`; plain `tcp://` only on loopback). On top of that, every frame is encrypted and authenticated with AES-256-GCM using a per-session key derived with HKDF-SHA256 from the tunnel token and tunnel id. Frames from one stream cannot be replayed into another stream or tunnel (tested).
- The tunnel forwards exactly one fixed TCP target (the server port) and nothing else. Raw Minecraft TCP traffic never passes through the HTTP API; the management API and the Minecraft channel are separate.
- Rotation replaces the tunnel id and token and stops the old tunnel. Revocation on the relay drops the agent and refuses reconnects until unrevoked.
- Connectivity probe: only answers `/probe` and `/health`, rate limited to 30 requests/min per IP, refuses private, loopback, link-local, multicast and CGNAT targets, has a 5-second connect timeout and a size limit on query input. `--allow-private-targets` exists only for local tests and prints a warning.
- Windows Firewall: Noma only reads rule state. A rule is created only after an explicit confirmation dialog on this computer and is always a single inbound rule for the one Minecraft TCP port on private and domain profiles. Noma never disables the firewall or adds broad rules. Other platforms are told what to check and get no automatic changes.
- Noma never changes router settings and never asks for router credentials. Public IP lookups go only to the services the user configures.
- The external access API routes live under the same local bearer-token authentication as every other `/api/*` route; responses never include tunnel secrets.

## Commands

- The Minecraft console accepts only Minecraft server commands. Input is validated by `validateMinecraftCommand` (no shell metacharacters, length limits, single line, no control characters). OS commands (`cmd`, `powershell`, `bash`, `sh`, `rm`, ...) are rejected.
- Processes are started with `spawn`/`execFile` argument arrays, never through a shell with user input. Java is invoked directly with validated arguments; JVM and startup arguments are validated (no `-Xmx` duplicates, no obviously invalid tokens).
- Player names, item/teleport arguments, reason text and announcements are validated before they are turned into console commands.

## Files and paths

- Server files, config lists, worlds, backups, imports and the file manager resolve every path inside the server folder and reject traversal: `..`, absolute paths, Windows drive paths, UNC paths and `.noma` reserved files return 403 (`PATH_TRAVERSAL` / `FORBIDDEN_PATH`).
- Symlinks are resolved in the real path and refused when they point outside the server folder.
- Uploaded file names are sanitized; malicious names (path separators, control characters, reserved Windows device names such as `CON`, `NUL`, trailing dots/spaces, overlong names) are rejected.
- Deleting files, folders, worlds, backups, servers and restoring backups requires explicit confirmation. Directories and worlds must be confirmed by typing their name. Deleting a server keeps the server folder unless "delete files" is chosen explicitly.
- Destructive operations on running servers (restore, world replace, update) stop the server gracefully and create a safety backup first.

## Archives (backups and world replacement)

- Zip extraction checks every entry name (zip-slip), rejects absolute/drive paths and symlink entries, enforces entry count and uncompressed size limits, and verifies CRC-32 of every entry. Backups additionally store and check a SHA-256 of the archive; restore verifies the archive before touching any server file.

## Downloads

- All downloads use HTTPS from official or trusted services (Mojang, PaperMC, Purpur, Fabric, Forge, NeoForge, Modrinth, Adoptium). Checksums published by the source (SHA-1/SHA-256/SHA-512) are verified; downloads go to temporary files and are moved into place atomically, so a failed download never corrupts an existing installation. Forge/NeoForge installer jars are run with a Java `installer` process, not a shell.
- Mod/plugin installs from Modrinth require an explicit version choice and are verified by SHA-512 before being placed in the server folder; existing files are replaced only after verification.

## Secrets and logging

- Discord webhook URLs, agent tokens and tunnel secrets are encrypted at rest with AES-256-GCM (key in `secrets.key` in the data folder). Webhook URLs are shown masked after saving and are never returned in full; tunnel secrets are never returned at all.
- The logger redacts `Authorization` headers, bearer tokens, Discord webhook URLs (keeping only a masked form) and URL credentials (`user:pass@`). Application, server and crash logs are separate files.
- The daemon token is never sent to the renderer. The renderer only calls `window.noma.request`, which forwards to the daemon in the main process.

## EULA and downloads policy

- Noma never writes `eula=true` without an explicit user action (checkbox in the wizard or an "Accept EULA" button). A server without accepted EULA refuses to start.
- No proprietary Minecraft assets are redistributed. Server jars, libraries and runtimes are downloaded directly from their official sources.

## Known limitations

- The local API token is stored in `daemon.json` protected by file system permissions; anyone who can read your user profile can read it. This is the same trust boundary as your Minecraft server folder.
- `secrets.key` sits next to the database. Encryption protects against casual reading of the database or backups of it, not against an attacker who controls your Windows account.
- The web SaaS layer (accounts, CSRF, password hashing with scrypt) is not built in this version.
- Noma does not scan downloaded jars (mods, plugins, server software) for malware; it only verifies hashes from the source where available.
