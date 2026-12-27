/**
 * Daemon entry for the desktop app. It is started by the Electron main process with
 * ELECTRON_RUN_AS_NODE=1 so it runs as plain Node.js. It serves the same local HTTP API
 * that the CLI uses (and writes daemon.json so both tools share one daemon).
 */
import { runDaemon } from '@noma/server-manager';

const dataDir = process.env.NOMA_DATA_DIR;
const wasmPath = process.env.NOMA_SQL_WASM;

runDaemon({
  dataDir,
  wasmPath,
  appVersion: process.env.NOMA_APP_VERSION ?? '1.0.2',
  writeDaemonInfo: true,
  onReady: (info) => {
    if (process.env.NOMA_DAEMON_VERBOSE === '1') {
      process.stderr.write(`Noma daemon listening on ${info.url} (PID ${info.pid})\n`);
    }
  },
}).catch((error: unknown) => {
  process.stderr.write(`Noma daemon failed to start: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
