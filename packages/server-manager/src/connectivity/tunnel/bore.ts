import { spawn, type ChildProcess } from 'node:child_process';
import fsSync from 'node:fs';
import type { Tunnel, TunnelConfig, TunnelProvider, TunnelStatus } from './provider';
import { emptyTunnelStatus } from './provider';

/** How long a new bore process may take to print its public address. */
const BORE_START_TIMEOUT_MS = 15_000;

function boreBinaryError(binary: string, error: NodeJS.ErrnoException): string {
  if (error.code === 'ENOENT') {
    return `The Bore client is not installed (${binary}). Download the Bore client again, then try again.`;
  }
  if (error.code === 'EACCES' || error.code === 'EPERM' || error.code === 'UNKNOWN') {
    return `The Bore client could not be read or run (${error.code}). Windows Security or antivirus may have blocked bore.exe. Allow bore.exe in Windows Security, then try again.`;
  }
  return `The Bore client could not be started: ${error.message}`;
}

export interface BoreAddress {
  host: string;
  port: number;
  display: string;
}

/**
 * Bore prints a line like "listening at bore.pub:12345" (or similar) once the public
 * listener is ready. This parses that line into a host and port. Returns null when no
 * real address is present, so callers never invent one.
 */
export function parseBorePublicAddress(output: string): BoreAddress | null {
  if (typeof output !== 'string' || output.length === 0) return null;
  const patterns = [
    /listening at\s+([a-z0-9.-]+):(\d{2,5})/i,
    /bore\.pub:(\d{2,5})/i,
    /([a-z0-9.-]+):(\d{2,5})/i,
  ];
  for (const pattern of patterns) {
    const match = output.match(pattern);
    if (match) {
      const host = match.length === 3 ? match[1]! : 'bore.pub';
      const port = Number(match[match.length - 1]);
      if (host && Number.isInteger(port) && port > 0 && port <= 65535) {
        return { host, port, display: `${host}:${port}` };
      }
    }
  }
  return null;
}

export interface BoreClientOptions {
  /** Local port to expose. */
  localPort: number;
  /** Host to forward to. Defaults to 127.0.0.1. */
  localHost?: string;
  /** Public bore server. Defaults to bore.pub. */
  to?: string;
  /** Path to the bore binary. Defaults to checking app data first, then PATH. */
  binary?: string;
  /** Called with status updates. */
  onStatus?: (status: TunnelStatus) => void;
  log?: (message: string) => void;
}

export class BoreClient {
  private child: ChildProcess | null = null;
  private status: TunnelStatus = emptyTunnelStatus('Not started');
  private readonly options: Required<Pick<BoreClientOptions, 'localPort' | 'localHost' | 'to' | 'binary'>> & BoreClientOptions;
  private restarts = 0;
  private stopped = false;
  private stdoutBuffer = '';
  private stderrBuffer = '';

  constructor(options: BoreClientOptions) {
    this.options = {
      localPort: options.localPort,
      localHost: options.localHost ?? '127.0.0.1',
      to: options.to ?? 'bore.pub',
      binary: options.binary ?? this.defaultBinary(),
      onStatus: options.onStatus,
      log: options.log,
    };
  }

  private defaultBinary(): string {
    // Check per-user app data first; fall back to PATH as last resort.
    try {
      const fs = require('node:fs');
      const path = require('node:path');
      const os = require('node:os');
      const dataDir = process.env.NOMA_DATA_DIR
        ? path.resolve(process.env.NOMA_DATA_DIR)
        : (os.homedir() && process.platform === 'win32'
          ? path.join(os.homedir(), 'AppData', 'Roaming', 'NomaServerManager')
          : undefined);
      if (dataDir && fs.existsSync(path.join(dataDir, 'bore.exe'))) {
        return path.join(dataDir, 'bore.exe');
      }
    } catch {
      // ignore
    }
    // Fall back to bore on PATH.
    return 'bore';
  }


  get currentStatus(): TunnelStatus {
    return this.status;
  }

  async start(): Promise<BoreAddress | null> {
    this.stopped = false;
    if (this.child) return parseBorePublicAddress(this.stdoutBuffer);
    this.stdoutBuffer = '';
    this.stderrBuffer = '';
    this.setStatus({ ...emptyTunnelStatus('Starting bore...'), state: 'connecting', attempts: this.restarts + 1 });
    const binary = this.options.binary;
    if (binary !== 'bore') {
      try {
        fsSync.accessSync(binary, fsSync.constants.R_OK);
      } catch (e) {
        const err = e as NodeJS.ErrnoException;
        const message = err.code === 'ENOENT'
          ? `The Bore client file is missing (${binary}). Download the Bore client again, then try again.`
          : boreBinaryError(binary, err);
        this.options.log?.(`bore binary check failed: ${message}`);
        this.setStatus({ ...emptyTunnelStatus('Bore client not available'), state: 'error', reason: message, lastError: message });
        return null;
      }
    }
    const args = ['local', String(this.options.localPort), '--to', this.options.to];
    if (this.options.localHost && this.options.localHost !== '127.0.0.1') {
      args.push('--local-host', this.options.localHost);
    }
    try {
      this.child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      const message = boreBinaryError(binary, e as NodeJS.ErrnoException);
      this.setStatus({ ...emptyTunnelStatus('bore could not be started'), state: 'error', reason: message, lastError: message });
      return null;
    }
    const child = this.child;
    const result = await new Promise<BoreAddress | null>((resolve) => {
      let settled = false;
      let timer: NodeJS.Timeout | null = null;
      const finish = (address: BoreAddress | null): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(address);
      };
      const stderrTail = (): string => this.stderrBuffer.trim().split(/\r?\n/).slice(-2).join(' ').slice(0, 300);
      timer = setTimeout(() => {
        if (settled) return;
        const tail = stderrTail();
        const message = `Bore did not answer in time. bore.pub may be blocked on this network or not reachable.${tail ? ` (${tail})` : ''}`;
        this.options.log?.(`bore start timed out: ${message}`);
        this.setStatus({ ...emptyTunnelStatus('Bore timed out'), state: 'error', reason: message, lastError: message, attempts: this.status.attempts });
        try {
          child.kill();
        } catch {
          // ignore
        }
        this.child = null;
        finish(null);
      }, BORE_START_TIMEOUT_MS);
      timer.unref?.();
      child.stdout?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        this.stdoutBuffer += text;
        this.options.log?.(`bore stdout: ${text.trim()}`);
        const address = parseBorePublicAddress(this.stdoutBuffer);
        if (address && this.status.state !== 'connected') {
          this.setStatus({
            ...this.status,
            state: 'connected',
            publicAddress: address.display,
            reason: null,
            lastError: null,
            connectedAt: new Date().toISOString(),
          });
          finish(address);
        }
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        this.stderrBuffer += text;
        this.options.log?.(`bore stderr: ${text.trim()}`);
        if (this.status.state !== 'connected' && this.status.state !== 'error') {
          const tail = stderrTail();
          this.setStatus({ ...this.status, reason: tail || this.status.reason, lastError: tail || this.status.lastError });
        }
      });
      child.on('error', (err: NodeJS.ErrnoException) => {
        this.options.log?.(`bore error: ${err.message}`);
        this.child = null;
        if (!this.stopped && this.status.state !== 'connected') {
          const message = boreBinaryError(binary, err);
          this.setStatus({ ...emptyTunnelStatus('bore failed to start'), state: 'error', reason: message, lastError: message, attempts: this.status.attempts });
        }
        finish(null);
      });
      child.on('exit', (code, signal) => {
        this.options.log?.(`bore exited: code=${code} signal=${signal}`);
        this.child = null;
        if (this.stopped) {
          this.setStatus({ ...emptyTunnelStatus('Stopped'), state: 'disconnected', reason: null });
          finish(null);
          return;
        }
        const tail = stderrTail();
        const message = `bore exited (code ${code ?? signal ?? 'unknown'})${tail ? `: ${tail}` : ''}`;
        this.restarts += 1;
        this.setStatus({
          ...emptyTunnelStatus('bore stopped unexpectedly'),
          state: 'error',
          reason: message,
          lastError: message,
          attempts: this.restarts,
        });
        finish(null);
      });
    });
    return result;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    const child = this.child;
    this.child = null;
    if (child && !child.killed) {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
    this.setStatus({ ...emptyTunnelStatus('Stopped'), state: 'disconnected', reason: null, publicAddress: null });
  }

  private setStatus(next: TunnelStatus): void {
    this.status = next;
    try {
      this.options.onStatus?.(next);
    } catch {
      // listeners must never break bore
    }
  }
}

export class BoreTunnelProvider implements TunnelProvider {
  readonly id = 'bore';
  readonly name = 'Bore.pub';
  private readonly clients = new Map<string, BoreClient>();

  async authenticate(): Promise<void> {
    // Bore needs no account or token.
  }

  async createTunnel(config: TunnelConfig): Promise<Tunnel> {
    if (!Number.isInteger(config.targetPort) || config.targetPort < 1 || config.targetPort > 65535) {
      throw new Error('The tunnel needs a valid target port.');
    }
    const client = new BoreClient({
      localPort: config.targetPort,
      localHost: config.targetHost ?? '127.0.0.1',
      to: 'bore.pub',
      onStatus: config.onStatus,
      log: config.log,
    });
    this.clients.set(config.tunnelId, client);
    const address = await client.start();
    const status = client.currentStatus;
    if (status.state !== 'connected' || !address) {
      const reason = status.lastError ?? status.reason ?? 'The Bore client could not be started. Download the Bore client, then try again.';
      await client.stop().catch(() => undefined);
      this.clients.delete(config.tunnelId);
      throw new Error(reason);
    }
    return { id: config.tunnelId, publicAddress: address.display };
  }

  async stopTunnel(id: string): Promise<void> {
    const client = this.clients.get(id);
    if (!client) return;
    this.clients.delete(id);
    await client.stop();
  }

  async getStatus(id: string): Promise<TunnelStatus> {
    const client = this.clients.get(id);
    if (!client) return emptyTunnelStatus();
    return client.currentStatus;
  }

  async getPublicAddress(id: string): Promise<string | null> {
    const client = this.clients.get(id);
    if (!client) return null;
    const status = client.currentStatus;
    return status.state === 'connected' ? status.publicAddress : null;
  }
}
