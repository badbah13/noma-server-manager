#!/usr/bin/env node
/**
 * Bundles every entry point with esbuild.
 *   node scripts/build.mjs            -> CLI + daemon bundle + wasm copy
 *   node scripts/build.mjs desktop    -> also desktop main, preload and renderer
 *   node scripts/build.mjs web        -> also web server and web renderer
 *   node scripts/build.mjs all        -> everything that is possible on this machine
 */
import { build } from 'esbuild';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mode = process.argv[2] ?? 'cli';
const exists = (p) => fs.existsSync(p);

const sharedNodeBundle = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  sourcemap: false,
  minify: false,
  logLevel: 'warning',
  define: { 'process.env.NOMA_BUNDLED': '"1"' },
};

async function copyWasmTo(dir) {
  await fsp.mkdir(dir, { recursive: true });
  await fsp.copyFile(path.join(root, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), path.join(dir, 'sql-wasm.wasm'));
}

async function buildCli() {
  const outDir = path.join(root, 'apps', 'cli', 'dist');
  await fsp.mkdir(outDir, { recursive: true });
  await build({
    ...sharedNodeBundle,
    entryPoints: [path.join(root, 'apps', 'cli', 'src', 'noma.ts')],
    outfile: path.join(outDir, 'noma.cjs'),
  });
  await copyWasmTo(outDir);
  console.log('Built CLI: apps/cli/dist/noma.cjs');
}

async function buildDesktop() {
  const appDir = path.join(root, 'apps', 'desktop');
  if (!exists(path.join(appDir, 'src', 'main.ts'))) {
    console.log('Desktop app sources are missing; skipping.');
    return;
  }
  const dist = path.join(appDir, 'dist');
  // Start from a clean dist so no stale renderer/main bundles survive into the installer.
  await fsp.rm(dist, { recursive: true, force: true });
  await fsp.mkdir(path.join(dist, 'main'), { recursive: true });
  await build({
    ...sharedNodeBundle,
    entryPoints: [path.join(appDir, 'src', 'main.ts')],
    outfile: path.join(dist, 'main', 'main.cjs'),
    external: ['electron'],
  });
  await build({
    ...sharedNodeBundle,
    entryPoints: [path.join(appDir, 'src', 'preload.ts')],
    outfile: path.join(dist, 'main', 'preload.cjs'),
    external: ['electron'],
  });
  // Daemon bundle used by the desktop app (runs as plain Node via ELECTRON_RUN_AS_NODE)
  await build({
    ...sharedNodeBundle,
    entryPoints: [path.join(appDir, 'src', 'daemon.ts')],
    outfile: path.join(dist, 'daemon', 'daemon.cjs'),
  });
  await copyWasmTo(path.join(dist, 'daemon'));
  console.log('Built desktop main, preload and daemon bundles.');

  const rendererConfig = path.join(appDir, 'vite.config.ts');
  if (exists(rendererConfig) && exists(path.join(appDir, 'node_modules', 'vite')) || exists(path.join(root, 'node_modules', 'vite'))) {
    const { build: viteBuild } = await import('vite');
    await viteBuild({ root: path.join(appDir, 'renderer'), configFile: rendererConfig, logLevel: 'warn' });
    console.log('Built desktop renderer (Vite).');
  } else {
    console.log('Vite is missing; skipping the renderer build.');
  }
}

async function buildWeb() {
  const appDir = path.join(root, 'apps', 'web');
  if (!exists(path.join(appDir, 'src', 'server.ts'))) {
    console.log('Web app sources are missing; skipping.');
    return;
  }
  const dist = path.join(appDir, 'dist');
  await fsp.mkdir(dist, { recursive: true });
  await build({
    ...sharedNodeBundle,
    entryPoints: [path.join(appDir, 'src', 'server.ts')],
    outfile: path.join(dist, 'server.cjs'),
  });
  await copyWasmTo(dist);
  await build({
    ...sharedNodeBundle,
    entryPoints: [path.join(appDir, 'src', 'agent.ts')],
    outfile: path.join(dist, 'agent.cjs'),
  });
  await copyWasmTo(path.join(dist, 'agent'));
  console.log('Built web server: apps/web/dist/server.cjs');
  const rendererConfig = path.join(appDir, 'vite.config.ts');
  if (exists(rendererConfig)) {
    const { build: viteBuild } = await import('vite');
    await viteBuild({ root: path.join(appDir, 'renderer'), configFile: rendererConfig, logLevel: 'warn' });
    console.log('Built web renderer (Vite).');
  }
}

await buildCli();
if (mode === 'desktop' || mode === 'web' || mode === 'all') {
  await buildDesktop();
  await buildWeb();
}
