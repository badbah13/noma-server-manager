#!/usr/bin/env node
/**
 * Builds installers with electron-builder from the already bundled desktop app.
 *   node scripts/dist.mjs win   -> NSIS installer + portable exe (Windows only)
 *   node scripts/dist.mjs linux -> AppImage + deb (Linux only)
 *   node scripts/dist.mjs mac   -> dmg (macOS only)
 * Run `node scripts/build.mjs desktop` first (npm run dist:win does that for you).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = (process.argv[2] ?? hostTarget()).toLowerCase();
const platform = process.platform;

function hostTarget() {
  if (platform === 'win32') return 'win';
  if (platform === 'darwin') return 'mac';
  return 'linux';
}

if (!['win', 'linux', 'mac'].includes(target)) {
  console.error('Usage: node scripts/dist.mjs <win|linux|mac>');
  process.exit(1);
}
const need = { win: 'win32', linux: 'linux', mac: 'darwin' }[target];
if (platform !== need) {
  console.error(`Cannot build a ${target} installer on ${platform}. Build it on that system.`);
  process.exit(1);
}

const appDir = path.join(root, 'apps', 'desktop');
const dist = path.join(appDir, 'dist');
// Remove stale packaged output so an old renderer/main bundle cannot leak into the new installer.
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const releaseDir = path.join(root, 'release', version);
if (fs.existsSync(releaseDir)) {
  for (const entry of fs.readdirSync(releaseDir)) {
    if (entry === 'win-unpacked' || /\.(exe|msi|AppImage|deb|dmg|zip|blockmap|yml)$/i.test(entry)) {
      fs.rmSync(path.join(releaseDir, entry), { recursive: true, force: true });
    }
  }
}
fs.mkdirSync(releaseDir, { recursive: true });
for (const required of ['main/main.cjs', 'main/preload.cjs', 'daemon/daemon.cjs', 'daemon/sql-wasm.wasm', 'renderer/index.html']) {
  if (!fs.existsSync(path.join(dist, required))) {
    console.error(`Desktop build is incomplete (missing apps/desktop/dist/${required}). Run: node scripts/build.mjs desktop`);
    process.exit(1);
  }
}

const electronPkg = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', 'electron', 'package.json'), 'utf8'));
const builderCli = path.join(root, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js');
if (!fs.existsSync(builderCli)) {
  console.error('electron-builder is not installed. Run: npm install');
  process.exit(1);
}

const args = [
  builderCli,
  '--projectDir',
  appDir,
  '--config',
  path.join(appDir, 'electron-builder.yml'),
  '--config.electronVersion=' + electronPkg.version,
  '--' + target,
  '--x64',
  '--publish',
  'never',
];

console.log(`Building ${target} installer with electron-builder (Electron ${electronPkg.version})...`);
const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' } });
if (result.status !== 0) {
  console.error(`electron-builder exited with code ${result.status}.`);
  process.exit(result.status ?? 1);
}

const outDir = path.join(root, 'release', version);
const produced = fs.existsSync(outDir) ? fs.readdirSync(outDir).filter((f) => /\.(exe|msi|AppImage|deb|dmg|zip)$/i.test(f)) : [];
console.log('Release folder: ' + outDir);
for (const f of produced) {
  const size = fs.statSync(path.join(outDir, f)).size;
  console.log(`  ${f} (${(size / (1024 * 1024)).toFixed(1)} MB)`);
}
console.log('Done.');
