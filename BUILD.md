# Building Noma Server Manager

## Requirements

- Node.js 20 or newer (tested with Node 26) and npm
- Windows for `dist:win` (Linux/macOS installers must be built on those systems)
- Java 21 or 25 for the real-process tests (Eclipse Temurin works)
- Internet access for dependency install, live version APIs and the live tests

## Install dependencies

```bash
npm install
```

Electron downloads its binary during install. If it did not, run:

```bash
node node_modules/electron/install.js
```

## Commands

| Command | What it does |
| --- | --- |
| `npm run typecheck` | `tsc --noEmit` for all packages, the CLI and the desktop app |
| `npm test` | Vitest suite (unit, integration, lifecycle with a real Java fake server, security) |
| `npm run build:cli` | Bundles `apps/cli/dist/noma.cjs` and copies `sql-wasm.wasm` |
| `npm run build:desktop` | Bundles desktop main, preload, daemon (`apps/desktop/dist/daemon`) and the Vite renderer |
| `npm run build:web` | Skips when `apps/web` sources are missing (web app is not implemented yet) |
| `npm run build` | CLI + daemon bundle |
| `npm run dist:win` | Builds everything and creates the Windows installer and portable build in `release/` |
| `npm run start:desktop` | Starts the built desktop app with Electron |
| `npm run noma -- <args>` | Runs the built CLI |

You can also run tools directly, which avoids `npx` problems in paths with spaces:

```bash
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
node node_modules/vitest/vitest.mjs run
node scripts/build.mjs cli
node scripts/build.mjs desktop
```

## Tests

- `NOMA_SKIP_NETWORK=1 npm test` skips live internet tests (Modrinth, Fabric install, NeoForge).
- The lifecycle tests compile `packages/server-manager/test/fixtures/FakeMinecraftServer.java` and run it with the detected Java.
- Security tests cover path traversal, command injection, malicious filenames, oversized uploads, invalid archives, unauthorized and rate-limited API calls and invalid server ids.

## Desktop installer (Windows)

`npm run dist:win` runs `scripts/dist.mjs win`, which uses electron-builder with `apps/desktop/electron-builder.yml`.

Output in `release/`:

- `Noma Server Manager Setup <version>.exe` — NSIS installer (lets the user choose the install folder, creates Start Menu and desktop shortcuts)
- `win-unpacked/` — unpacked portable folder that runs `Noma Server Manager.exe` without installation
- when building on Linux/macOS the same script produces AppImage/deb or dmg with the included targets

Install and uninstall never delete the Noma data folder (`%APPDATA%\NomaServerManager`) or server folders stored elsewhere. Server data is only removed if you delete it yourself.

## Data locations

- Default data folder: `%APPDATA%\NomaServerManager` (override with `NOMA_DATA_DIR`)
- Inside it: `noma.db` (SQLite), `daemon.json` (local API address and token), `servers/` (default server folders), `backups/`, `logs/application`, `logs/servers`, `logs/crashes`, `runtimes/` (downloaded Java), `secrets.key`
- `NOMA_SQL_WASM` can point to `sql-wasm.wasm` when the bundle cannot find it next to the binary

## UI smoke test hook

Set `NOMA_SMOKE_DIR=<folder>` and start the desktop app. It walks through every page, saves a PNG per page and a `report.json` with page titles, errors and request counts, then quits. This is a verification helper and is off by default.

## Notes

- The database engine is `sql.js` (SQLite compiled to WebAssembly); the wasm file is copied next to each bundle by `scripts/build.mjs`.
- The desktop main process starts the local daemon bundle (`apps/desktop/dist/daemon/daemon.cjs`) with `ELECTRON_RUN_AS_NODE=1` and the same data folder, so the CLI and desktop share one local service.
