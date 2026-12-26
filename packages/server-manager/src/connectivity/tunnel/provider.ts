import { randomBytes } from 'node:crypto';
import type { TunnelState } from '@noma/shared';
import { TunnelAgent, parseRelayUrl, type TunnelAgentStatus } from './agent';

/**
 * Tunnel provider abstraction. A provider turns a local Minecraft port into a public address.
 * The built-in provider talks the Noma Relay protocol (encrypted raw TCP). Other providers can
 * be registered later without touching the rest of the app.
 */
export interface TunnelStatus {
  state: TunnelState;
  publicAddress: string | null;
  latencyMs: number | null;
  connectedAt: string | null;
  attempts: number;
  nextRetryAt: string | null;
  reason: string | null;
  lastError: string | null;
  revoked: boolean;
  activeStreams: number;
}

export interface TunnelConfig {
  /** Server this tunnel belongs to. One tunnel id per server. */
  serverId: string;
  tunnelId: string;
  /** Secret token of the tunnel. Never log it and never send it to any client. */
  token: string;
  /** Relay control URL, for example tls://relay.example.com:7444. */
  relayUrl: string;
  targetHost?: string;
  /** Local Minecraft TCP port. This is the ONLY local port the tunnel ever connects to. */
  targetPort: number;
  maxStreams?: number;
  pingIntervalMs?: number;
  reconnect?: { enabled?: boolean; baseDelayMs?: number; maxDelayMs?: number; factor?: number; jitter?: number };
  onStatus?: (status: TunnelStatus) => void;
  log?: (message: string) => void;
}

export interface Tunnel {
  id: string;
  publicAddress: string | null;
}

export interface TunnelProvider {
  id: string;
  name: string;
  authenticate(): Promise<void>;
  createTunnel(config: TunnelConfig): Promise<Tunnel>;
  stopTunnel(id: string): Promise<void>;
  getStatus(id: string): Promise<TunnelStatus>;
  getPublicAddress(id: string): Promise<string | null>;
}

export function generateTunnelCredentials(): { tunnelId: string; token: string } {
  return {
    tunnelId: `noma-${randomBytes(8).toString('hex')}`,
    token: randomBytes(32).toString('base64url'),
  };
}

export function emptyTunnelStatus(reason: string | null = null): TunnelStatus {
  return {
    state: 'disconnected',
    publicAddress: null,
    latencyMs: null,
    connectedAt: null,
    attempts: 0,
    nextRetryAt: null,
    reason,
    lastError: null,
    revoked: false,
    activeStreams: 0,
  };
}

function toProviderStatus(status: TunnelAgentStatus): TunnelStatus {
  return {
    state: status.state,
    publicAddress: status.publicAddress,
    latencyMs: status.latencyMs,
    connectedAt: status.connectedAt,
    attempts: status.attempts,
    nextRetryAt: status.nextRetryAt,
    reason: status.reason,
    lastError: status.lastError,
    revoked: status.revoked,
    activeStreams: status.activeStreams,
  };
}

interface RunningTunnel {
  agent: TunnelAgent;
  config: TunnelConfig;
}

/** Built-in provider: the Noma Relay protocol. Needs a relay that the user (or Noma) operates. */
export class NomaRelayTunnelProvider implements TunnelProvider {
  readonly id = 'noma-relay';
  readonly name = 'Noma Relay';
  private readonly running = new Map<string, RunningTunnel>();

  async authenticate(): Promise<void> {
    // The relay authenticates every tunnel connection with the per-tunnel token.
  }

  async createTunnel(config: TunnelConfig): Promise<Tunnel> {
    parseRelayUrl(config.relayUrl);
    if (!Number.isInteger(config.targetPort) || config.targetPort < 1 || config.targetPort > 65535) {
      throw new Error('The tunnel needs a valid target port.');
    }
    if (this.running.has(config.tunnelId)) {
      throw new Error('This tunnel is already running.');
    }
    let resolveReady: ((status: TunnelStatus) => void) | null = null;
    const firstSettled = new Promise<TunnelStatus>((resolve) => {
      resolveReady = resolve;
    });
    const agent = new TunnelAgent({
      relayUrl: config.relayUrl,
      tunnelId: config.tunnelId,
      token: config.token,
      targetHost: config.targetHost ?? '127.0.0.1',
      targetPort: config.targetPort,
      maxStreams: config.maxStreams,
      pingIntervalMs: config.pingIntervalMs,
      reconnect: config.reconnect,
      onStatus: (status) => {
        const mapped = toProviderStatus(status);
        try {
          config.onStatus?.(mapped);
        } catch {
          // ignore listener failures
        }
        if (resolveReady && (status.state === 'connected' || status.state === 'error')) {
          const done = resolveReady;
          resolveReady = null;
          done(mapped);
        }
      },
      log: config.log,
    });
    this.running.set(config.tunnelId, { agent, config });
    agent.start();
    const waitMs = 12_000;
    let timer: NodeJS.Timeout | null = null;
    const timeout = new Promise<TunnelStatus>((resolve) => {
      timer = setTimeout(() => {
        const current = this.running.get(config.tunnelId);
        resolve(current ? toProviderStatus(current.agent.status) : emptyTunnelStatus('The relay did not answer in time.'));
      }, waitMs);
      timer.unref?.();
    });
    const settled = await Promise.race([firstSettled, timeout]);
    if (timer) clearTimeout(timer);
    if (settled.state !== 'connected') {
      await agent.stop();
      this.running.delete(config.tunnelId);
      throw new Error(settled.lastError ?? settled.reason ?? 'The tunnel could not be started.');
    }
    return { id: config.tunnelId, publicAddress: settled.publicAddress };
  }

  async stopTunnel(id: string): Promise<void> {
    const entry = this.running.get(id);
    if (!entry) return;
    this.running.delete(id);
    await entry.agent.stop();
  }

  async getStatus(id: string): Promise<TunnelStatus> {
    const entry = this.running.get(id);
    if (!entry) return emptyTunnelStatus();
    return toProviderStatus(entry.agent.status);
  }

  async getPublicAddress(id: string): Promise<string | null> {
    const entry = this.running.get(id);
    if (!entry) return null;
    const status = entry.agent.status;
    return status.state === 'connected' ? status.publicAddress : null;
  }

  /** Stops every running tunnel (manager shutdown). */
  async stopAll(): Promise<void> {
    const ids = Array.from(this.running.keys());
    await Promise.all(ids.map((id) => this.stopTunnel(id).catch(() => undefined)));
  }

  get runningCount(): number {
    return this.running.size;
  }
}

export class TunnelProviderRegistry {
  private readonly providers = new Map<string, TunnelProvider>();

  constructor(...providers: TunnelProvider[]) {
    for (const p of providers) this.register(p);
  }

  register(provider: TunnelProvider): void {
    if (!provider || typeof provider.id !== 'string' || provider.id.length === 0) throw new Error('A tunnel provider needs an id.');
    if (this.providers.has(provider.id)) throw new Error(`Tunnel provider "${provider.id}" is already registered.`);
    this.providers.set(provider.id, provider);
  }

  get(id: string): TunnelProvider | null {
    return this.providers.get(id) ?? null;
  }

  list(): Array<{ id: string; name: string }> {
    return Array.from(this.providers.values()).map((p) => ({ id: p.id, name: p.name }));
  }

  ids(): string[] {
    return Array.from(this.providers.keys());
  }
}
