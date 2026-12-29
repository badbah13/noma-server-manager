import net from 'node:net';
import {
  EXTERNAL_ACCESS_METHODS,
  NomaError,
  errorMessage,
  type AppSettings,
  type ConnectivityTestResult,
  type ExternalAccessAddresses,
  type ExternalAccessConfig,
  type ExternalAccessConfigView,
  type ExternalAccessMethod,
  type ExternalAccessRecommendation,
  type ExternalAccessSummary,
  type ExternalAccessView,
  type FirewallStatus,
  type Ipv6Status,
  type PortForwardingView,
  type PublicIpStatus,
  type PublicServerAddress,
  type RuntimeSnapshot,
  type ServerRecord,
  type TunnelState,
  type TunnelStatusView,
} from '@noma/shared';
import type { AppLogger } from '../logger';
import { SecretBox } from '../secrets';
import type { ExternalAccessRow, Store } from '../store';
import { createFirewallRule, detectFirewall } from './firewall';
import { isPortListening, listLanInterfaces, pickLanAddress, readIpv6Status } from './local-net';
import { testExternalConnectivity } from './probe';
import { isCgnatIpv4, isPublicIpv4, validateProviderUrl, fetchPublicIp, type PublicIpLookup } from './public-ip';
import { parseRelayUrl } from './tunnel/agent';
import {
  NomaRelayTunnelProvider,
  TunnelProviderRegistry,
  emptyTunnelStatus,
  generateTunnelCredentials,
  type TunnelProvider,
  type TunnelStatus,
} from './tunnel/provider';
import { BoreTunnelProvider } from './tunnel/bore';

export interface ExternalAccessDeps {
  logger: AppLogger;
  store: Store;
  secretBox: SecretBox;
  getServer: (serverId: string) => ServerRecord;
  getSettings: () => AppSettings;
  getRuntime: (serverId: string) => RuntimeSnapshot;
  listServerIds: () => string[];
  activity: (type: string, message: string, serverId?: string | null, meta?: Record<string, unknown>) => unknown;
  emitExternal: (serverId: string, reason: string) => void;
  /** Automatic public IP checks on a timer. Tests turn this off and call refreshPublicIp() directly. */
  autoRefreshPublicIp?: boolean;
  /** Test hooks. */
  fetchImpl?: typeof fetch;
  firewallDetect?: (port: number) => Promise<FirewallStatus>;
  firewallCreate?: (port: number) => Promise<{ ruleName: string }>;
  listenCheck?: (port: number) => Promise<boolean>;
}

const DEFAULT_CONFIG: ExternalAccessConfig = {
  method: null,
  autoStart: false,
  customDomain: null,
  publicPort: null,
  tunnelProvider: 'noma-relay',
  relayUrl: null,
};

const FIREWALL_CACHE_MS = 30_000;

interface CachedFirewall {
  status: FirewallStatus;
  at: number;
}

function emptyView(provider: string | null = null, tunnelId: string | null = null, reason: string | null = null): TunnelStatusView {
  return { ...emptyTunnelStatus(reason), provider, tunnelId, connectedSeconds: null };
}

interface PublicIpState {
  ipv4: string | null;
  ipv6: string | null;
  provider: string | null;
  checkedAt: string | null;
  error: string | null;
  previousIpv4: string | null;
  changedAt: string | null;
}

function parseTunnelAddress(address: string): { host: string; port: number } | null {
  const idx = address.lastIndexOf(':');
  if (idx <= 0) return null;
  const host = address.slice(0, idx).replace(/^\[|\]$/g, '');
  const port = Number(address.slice(idx + 1));
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

export function validateCustomDomain(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') throw new NomaError('INVALID_INPUT', 'The domain is not valid.');
  const domain = value.trim().toLowerCase().replace(/\.$/, '');
  if (domain.length === 0) return null;
  if (domain.length > 253) throw new NomaError('INVALID_INPUT', 'The domain is too long.');
  if (domain.includes('://') || /[/\\:@?#\s]/.test(domain)) {
    throw new NomaError('INVALID_INPUT', 'Enter only the domain name, for example play.example.com. Do not include a protocol, port, path or spaces.');
  }
  const labels = domain.split('.');
  if (labels.length < 2) throw new NomaError('INVALID_INPUT', 'Enter a full domain name, for example play.example.com.');
  for (const label of labels) {
    if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) {
      throw new NomaError('INVALID_INPUT', 'The domain contains characters that are not allowed.');
    }
  }
  if (/^\d+$/.test(labels[labels.length - 1] ?? '')) {
    throw new NomaError('INVALID_INPUT', 'Enter a domain name, not an IP address. Public IP addresses are detected automatically.');
  }
  return domain;
}

/**
 * External access for Minecraft servers: port forwarding guidance and tests, dynamic public IP
 * tracking, custom domains and real outbound tunnels (Noma Relay protocol).
 * Everything shown to the user comes from a real check or a real connection.
 */
export class ExternalAccessService {
  private readonly deps: ExternalAccessDeps;
  private readonly providers: TunnelProviderRegistry;
  private readonly relayProvider: NomaRelayTunnelProvider;
  private readonly tunnelStatus = new Map<string, TunnelStatusView>();
  private readonly tunnelTargets = new Map<string, { tunnelId: string; port: number; relayUrl: string; providerId: string }>();
  private readonly firewallCache = new Map<number, CachedFirewall>();
  private publicIp: PublicIpState = { ipv4: null, ipv6: null, provider: null, checkedAt: null, error: null, previousIpv4: null, changedAt: null };
  private ipRefresh: Promise<PublicIpStatus> | null = null;
  private ipTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(deps: ExternalAccessDeps, providers?: TunnelProvider[]) {
    this.deps = deps;
    this.relayProvider = new NomaRelayTunnelProvider();
    this.providers = new TunnelProviderRegistry(this.relayProvider, new BoreTunnelProvider(), ...(providers ?? []));
  }

  // ------------------------------------------------------------------ lifecycle

  /** Loads cached public IP state and starts the periodic dynamic IP check. */
  start(): void {
    this.stopped = false;
    const history = this.deps.store.listPublicIpHistory('ipv4', 5);
    const latest = history[0];
    if (latest) {
      this.publicIp.ipv4 = latest.ip;
      this.publicIp.checkedAt = latest.lastSeenAt;
      this.publicIp.previousIpv4 = history[1]?.ip ?? null;
      this.publicIp.changedAt = history.length > 1 ? latest.firstSeenAt : null;
    }
    const history6 = this.deps.store.listPublicIpHistory('ipv6', 1);
    if (history6[0]) this.publicIp.ipv6 = history6[0].ip;
    if (this.ipTimer) clearInterval(this.ipTimer);
    this.ipTimer = setInterval(() => void this.tickPublicIp(), 60_000);
    this.ipTimer.unref?.();
    // A first check in the background so the page shows real data soon after start.
    if (this.deps.autoRefreshPublicIp !== false) setTimeout(() => void this.tickPublicIp(), 800).unref?.();
  }

  async shutdown(): Promise<void> {
    this.stopped = true;
    if (this.ipTimer) clearInterval(this.ipTimer);
    this.ipTimer = null;
    await this.relayProvider.stopAll();
    for (const [serverId, status] of this.tunnelStatus) {
      if (status.state !== 'disconnected') {
        this.tunnelStatus.set(serverId, { ...status, state: 'disconnected', publicAddress: null, latencyMs: null, connectedAt: null, connectedSeconds: null, reason: null, nextRetryAt: null, activeStreams: 0 });
        this.emit(serverId, 'shutdown');
      }
    }
    this.tunnelTargets.clear();
  }

  private emit(serverId: string, reason: string): void {
    try {
      this.deps.emitExternal(serverId, reason);
    } catch {
      // listeners must never break the tunnel
    }
  }

  private async tickPublicIp(): Promise<void> {
    if (this.stopped) return;
    const settings = this.deps.getSettings();
    const intervalMs = Math.max(1, settings.ipCheckIntervalMinutes || 15) * 60_000;
    const due = !this.publicIp.checkedAt || Date.now() - Date.parse(this.publicIp.checkedAt) >= intervalMs;
    if (!due) return;
    if (!this.ipRefresh) {
      try {
        await this.refreshPublicIp();
      } catch {
        // refreshPublicIp stores the error itself
      }
    }
  }

  // ------------------------------------------------------------------ public IP (dynamic IP protection)

  getPublicIpStatus(): PublicIpStatus {
    return {
      ipv4: this.publicIp.ipv4,
      ipv6: this.publicIp.ipv6,
      provider: this.publicIp.provider,
      checkedAt: this.publicIp.checkedAt,
      error: this.publicIp.error,
      previousIpv4: this.publicIp.previousIpv4,
      changedAt: this.publicIp.changedAt,
      history: this.deps.store.listPublicIpHistory('ipv4', 5),
    };
  }

  /** Asks the configured services for the current public IPv4 and IPv6. Real network calls. */
  async refreshPublicIp(): Promise<PublicIpStatus> {
    if (this.ipRefresh) return this.ipRefresh;
    const run = (async (): Promise<PublicIpStatus> => {
      const settings = this.deps.getSettings();
      const now = new Date().toISOString();
      let lookup: PublicIpLookup | null = null;
      let error: string | null = null;
      try {
        lookup = await fetchPublicIp(settings.publicIpProviders, 'ipv4', { fetchImpl: this.deps.fetchImpl });
      } catch (e) {
        error = errorMessage(e);
      }
      if (lookup) {
        const previous = this.publicIp.ipv4;
        const changed = previous !== null && previous !== lookup.ip;
        this.publicIp.ipv4 = lookup.ip;
        this.publicIp.provider = lookup.provider;
        this.publicIp.checkedAt = now;
        this.publicIp.error = null;
        if (changed) {
          this.publicIp.previousIpv4 = previous;
          this.publicIp.changedAt = now;
          this.deps.store.recordPublicIp(lookup.ip, 'ipv4', now);
          this.deps.logger.info('external', `Public IPv4 changed to ${lookup.ip}`);
          this.deps.activity('public_ip_changed', `Public IP changed from ${previous} to ${lookup.ip}`, null, { previous, current: lookup.ip });
          this.emit('', 'public_ip');
        } else if (previous === null) {
          // First detection after upgrade: remember it without claiming a change.
          this.publicIp.changedAt = null;
          this.deps.store.recordPublicIp(lookup.ip, 'ipv4', now);
        } else {
          this.deps.store.recordPublicIp(lookup.ip, 'ipv4', now);
        }
      } else {
        this.publicIp.error = error;
      }
      try {
        const v6 = await fetchPublicIp(settings.publicIpProviders, 'ipv6', { fetchImpl: this.deps.fetchImpl, timeoutMs: 5000 });
        this.publicIp.ipv6 = v6.ip;
        this.deps.store.recordPublicIp(v6.ip, 'ipv6', now);
      } catch {
        // No public IPv6 address (or no service that returns one). Reported as unavailable, not as an error.
        this.publicIp.ipv6 = null;
      }
      return this.getPublicIpStatus();
    })();
    this.ipRefresh = run;
    try {
      return await run;
    } finally {
      if (this.ipRefresh === run) this.ipRefresh = null;
    }
  }

  // ------------------------------------------------------------------ config

  private loadConfig(serverId: string): { config: ExternalAccessConfig; row: ExternalAccessRow | null } {
    const row = this.deps.store.getExternalAccessRow(serverId);
    const config: ExternalAccessConfig = { ...DEFAULT_CONFIG };
    if (row) {
      const c = row.config;
      if (c.method === null || (typeof c.method === 'string' && (EXTERNAL_ACCESS_METHODS as readonly string[]).includes(c.method))) config.method = c.method as ExternalAccessMethod | null;
      if (typeof c.autoStart === 'boolean') config.autoStart = c.autoStart;
      if (typeof c.customDomain === 'string' && c.customDomain.length > 0) config.customDomain = c.customDomain;
      if (typeof c.publicPort === 'number' && Number.isInteger(c.publicPort)) config.publicPort = c.publicPort;
      if (typeof c.tunnelProvider === 'string' && c.tunnelProvider.length > 0 && this.providers.get(c.tunnelProvider)) config.tunnelProvider = c.tunnelProvider;
      if (typeof c.relayUrl === 'string' && c.relayUrl.length > 0) config.relayUrl = c.relayUrl;
    }
    // Older versions saved the Bore.pub method (tunnel) with the default Noma Relay provider and
    // no relay address. That combination can never use Noma Relay, so use the Bore.pub provider.
    if (config.method === 'tunnel' && config.tunnelProvider === 'noma-relay' && !config.relayUrl && !this.deps.getSettings().tunnelRelayUrl) {
      config.tunnelProvider = 'bore';
    }
    return { config, row };
  }

  private saveRow(serverId: string, patch: Partial<ExternalAccessRow>, base?: ExternalAccessRow | null): ExternalAccessRow {
    const row: ExternalAccessRow = {
      serverId,
      config: base?.config ?? {},
      tunnelId: base?.tunnelId ?? null,
      tunnelSecretEnc: base?.tunnelSecretEnc ?? null,
      lastTest: base?.lastTest ?? null,
      updatedAt: new Date().toISOString(),
      ...patch,
    };
    this.deps.store.saveExternalAccessRow(row);
    return row;
  }

  private configView(serverId: string, config: ExternalAccessConfig, row: ExternalAccessRow | null): ExternalAccessConfigView {
    const settings = this.deps.getSettings();
    return {
      ...config,
      tunnelId: row?.tunnelId ?? null,
      hasTunnelCredentials: Boolean(row?.tunnelId && row.tunnelSecretEnc),
      effectiveRelayUrl: config.relayUrl ?? settings.tunnelRelayUrl,
    };
  }

  async updateConfig(serverId: string, patch: Record<string, unknown>): Promise<ExternalAccessView> {
    const server = this.deps.getServer(serverId);
    const { config: current, row } = this.loadConfig(serverId);
    const next: ExternalAccessConfig = { ...current };
    let tunnelIdentityChanged = false;
    if ('method' in patch) {
      if (patch.method !== null && patch.method !== undefined) {
        if (typeof patch.method !== 'string' || !(EXTERNAL_ACCESS_METHODS as readonly string[]).includes(patch.method)) {
          throw new NomaError('INVALID_INPUT', 'Choose Port forwarding, Tunnel or Noma Relay.');
        }
        next.method = patch.method as ExternalAccessMethod;
      } else {
        next.method = null;
      }
      if (next.method !== current.method) tunnelIdentityChanged = true;
    }
    if ((next.method === 'tunnel' || next.method === 'relay') && server.type === 'bedrock') {
      throw new NomaError('INVALID_INPUT', 'Bedrock uses UDP. The current Noma Relay supports TCP only.', {
        hint: 'Use Port forwarding with UDP for Bedrock servers.',
      });
    }
    if ('autoStart' in patch) {
      if (typeof patch.autoStart !== 'boolean') throw new NomaError('INVALID_INPUT', 'autoStart must be true or false.');
      next.autoStart = patch.autoStart;
    }
    if ('customDomain' in patch) {
      next.customDomain = validateCustomDomain(patch.customDomain);
    }
    if ('publicPort' in patch) {
      if (patch.publicPort === null || patch.publicPort === undefined || patch.publicPort === '') {
        next.publicPort = null;
      } else {
        const p = Number(patch.publicPort);
        if (!Number.isInteger(p) || p < 1 || p > 65535) throw new NomaError('INVALID_INPUT', 'The external port must be a number between 1 and 65535.');
        next.publicPort = p;
      }
    }
    if ('tunnelProvider' in patch) {
      if (typeof patch.tunnelProvider !== 'string' || !this.providers.get(patch.tunnelProvider)) {
        throw new NomaError('INVALID_INPUT', 'That tunnel provider is not available.');
      }
      if (patch.tunnelProvider !== current.tunnelProvider) tunnelIdentityChanged = true;
      next.tunnelProvider = patch.tunnelProvider;
    } else if (patch.method === 'relay') {
      next.tunnelProvider = 'noma-relay';
    }
    if ('relayUrl' in patch) {
      if (patch.relayUrl === null || patch.relayUrl === undefined || patch.relayUrl === '') {
        next.relayUrl = null;
      } else {
        if (typeof patch.relayUrl !== 'string') throw new NomaError('INVALID_INPUT', 'The relay address is not valid.');
        try {
          parseRelayUrl(patch.relayUrl.trim());
        } catch (e) {
          throw new NomaError('INVALID_INPUT', errorMessage(e));
        }
        next.relayUrl = patch.relayUrl.trim();
      }
      tunnelIdentityChanged = true;
    }
    const changed = JSON.stringify(current) !== JSON.stringify(next);
    if (changed) {
      // Stop a running tunnel when the method or its destination changes.
      const stopTunnel = tunnelIdentityChanged || next.publicPort !== current.publicPort;
      if (stopTunnel) await this.stopTunnelFor(serverId, 'Configuration changed');
      const configForRow: Record<string, unknown> = { ...next };
      this.saveRow(serverId, { config: configForRow, lastTest: null }, row);
      if (next.method !== 'port_forwarding' && next.method !== null) {
        // nothing else to do; tunnel starts on connect / auto start
      }
      this.deps.activity('external_updated', `External access settings changed for "${server.name}"`, serverId);
      this.emit(serverId, 'config');
    }
    return this.getView(serverId);
  }

  // ------------------------------------------------------------------ firewall

  async getFirewall(port: number, bypassCache = false, protocol: 'tcp' | 'udp' = 'tcp'): Promise<FirewallStatus> {
    const cached = this.firewallCache.get(port);
    if (!bypassCache && cached && Date.now() - cached.at < FIREWALL_CACHE_MS) return cached.status;
    let status: FirewallStatus;
    try {
      status = await (this.deps.firewallDetect ?? detectFirewall)(port, { protocol });
    } catch (e) {
      status = {
        supported: process.platform === 'win32',
        platform: process.platform,
        port,
        state: 'not_detected',
        ruleName: null,
        detail: `Windows Firewall could not be checked: ${errorMessage(e)}`,
        canCreateRule: process.platform === 'win32',
      };
    }
    this.firewallCache.set(port, { status, at: Date.now() });
    return status;
  }

  async createFirewallRule(serverId: string, confirm: boolean): Promise<ExternalAccessView> {
    const server = this.deps.getServer(serverId);
    if (confirm !== true) {
      throw new NomaError('CONFIRMATION_REQUIRED', 'Creating a firewall rule needs your confirmation.', {
        hint: `Noma will add one inbound rule for ${server.type === 'bedrock' ? 'UDP' : 'TCP'} port ${server.port} on private and domain networks only.`,
      });
    }
    try {
      const result = await (this.deps.firewallCreate ?? createFirewallRule)(server.port, { protocol: server.type === 'bedrock' ? 'udp' : 'tcp' });
      this.deps.activity('firewall_rule_created', `Firewall rule created: ${result.ruleName}`, serverId);
    } catch (e) {
      throw new NomaError('FIREWALL_RULE_FAILED', errorMessage(e));
    }
    this.firewallCache.delete(server.port);
    await this.getFirewall(server.port, true, server.type === 'bedrock' ? 'udp' : 'tcp');
    this.emit(serverId, 'firewall');
    return this.getView(serverId);
  }

  // ------------------------------------------------------------------ tunnel

  private tunnelView(serverId: string, config: ExternalAccessConfig): TunnelStatusView {
    const status = this.tunnelStatus.get(serverId) ?? emptyView();
    let connectedSeconds: number | null = null;
    if (status.state === 'connected' && status.connectedAt) {
      connectedSeconds = Math.max(0, Math.floor((Date.now() - Date.parse(status.connectedAt)) / 1000));
    }
    return {
      ...status,
      provider: config.method === 'tunnel' || config.method === 'relay' ? config.tunnelProvider : status.provider ?? null,
      connectedSeconds,
      tunnelId: status.tunnelId ?? this.deps.store.getExternalAccessRow(serverId)?.tunnelId ?? null,
    };
  }

  private async ensureCredentials(serverId: string): Promise<{ tunnelId: string; token: string }> {
    const row = this.deps.store.getExternalAccessRow(serverId);
    if (row?.tunnelId && row.tunnelSecretEnc) {
      try {
        return { tunnelId: row.tunnelId, token: this.deps.secretBox.decrypt(row.tunnelSecretEnc) };
      } catch {
        // Key changed or secret damaged: make new credentials.
      }
    }
    const creds = generateTunnelCredentials();
    this.saveRow(serverId, { tunnelId: creds.tunnelId, tunnelSecretEnc: this.deps.secretBox.encrypt(creds.token) }, row);
    return creds;
  }

  /**
   * Starts the tunnel for a server. Makes a real outbound connection to the relay and resolves
   * once the relay confirmed the tunnel (or rejects with the real reason).
   */
  async connectTunnel(serverId: string): Promise<ExternalAccessView> {
    const server = this.deps.getServer(serverId);
    const settings = this.deps.getSettings();
    const { config, row } = this.loadConfig(serverId);
    if (config.method !== 'tunnel' && config.method !== 'relay') {
      throw new NomaError('INVALID_INPUT', 'Choose Tunnel or Noma Relay before you connect.', { hint: 'Port forwarding uses your router; Noma does not open tunnels for it.' });
    }
    if (server.type === 'bedrock') {
      throw new NomaError('TUNNEL_UNSUPPORTED', 'Tunnels are not available for Bedrock servers yet.', {
        hint: 'Bedrock uses UDP. Use port forwarding for UDP port 19132, or run a UDP-capable relay.',
      });
    }
    const relayUrl = config.relayUrl ?? settings.tunnelRelayUrl;
    const needsRelay = config.tunnelProvider === 'noma-relay';
    if (needsRelay && !relayUrl) {
      throw new NomaError('RELAY_NOT_CONFIGURED', 'No relay address is configured.', {
        hint: 'Enter a relay address, for example tls://relay.example.com:7444, or run your own relay with "noma relay serve".',
      });
    }
    const provider = this.providers.get(config.tunnelProvider);
    if (!provider) throw new NomaError('PROVIDER_MISSING', 'The selected tunnel provider is not available.');
    const existing = this.tunnelTargets.get(serverId);
    if (existing) {
      const running = this.tunnelStatus.get(serverId);
      if (existing.tunnelId === row?.tunnelId && existing.port === server.port && existing.relayUrl === (relayUrl ?? '') && existing.providerId === config.tunnelProvider && running?.state === 'connected') {
        return this.getView(serverId);
      }
      await this.stopTunnelFor(serverId, 'Tunnel restarted');
    }
    const creds = await this.ensureCredentials(serverId);
    const tunnelId = creds.tunnelId;
    let failure: TunnelStatusView | null = null;
    const apply = (status: TunnelStatus): void => {
      const view: TunnelStatusView = {
        state: status.state,
        provider: config.tunnelProvider,
        tunnelId,
        publicAddress: status.publicAddress,
        latencyMs: status.latencyMs,
        connectedAt: status.connectedAt,
        connectedSeconds: null,
        attempts: status.attempts,
        nextRetryAt: status.nextRetryAt,
        reason: status.reason,
        lastError: status.lastError,
        revoked: status.revoked,
        activeStreams: status.activeStreams,
      };
      this.tunnelStatus.set(serverId, view);
      if (status.state === 'error') failure = view;
      this.emit(serverId, 'tunnel');
    };
    try {
      await provider.authenticate();
      this.tunnelStatus.set(serverId, { ...emptyView(config.tunnelProvider, tunnelId, 'Connecting to the relay...'), state: 'connecting' });
      this.emit(serverId, 'tunnel');
      const tunnel = await provider.createTunnel({
        serverId,
        tunnelId,
        token: creds.token,
        relayUrl: relayUrl ?? '',
        targetHost: '127.0.0.1',
        targetPort: server.port,
        onStatus: apply,
        log: (message) => this.deps.logger.info('tunnel', `${serverId}: ${message}`),
      });
      this.tunnelTargets.set(serverId, { tunnelId, port: server.port, relayUrl: relayUrl ?? '', providerId: config.tunnelProvider });
      const current = this.tunnelStatus.get(serverId);
      if (current) this.tunnelStatus.set(serverId, { ...current, state: 'connected', publicAddress: tunnel.publicAddress, reason: null, lastError: null });
      this.deps.activity('external_connected', `External access connected for "${server.name}"${tunnel.publicAddress ? ` at ${tunnel.publicAddress}` : ''}`, serverId);
      this.emit(serverId, 'tunnel');
      return this.getView(serverId);
    } catch (e) {
      const message = errorMessage(e);
      const failed: TunnelStatusView = failure ?? { ...emptyView(config.tunnelProvider, tunnelId, 'Disconnected'), state: 'error', reason: message, lastError: message };
      // Keep an error status unless the agent already moved on to reconnecting.
      const now = this.tunnelStatus.get(serverId);
      if (!now || now.state === 'disconnected' || now.state === 'connecting') this.tunnelStatus.set(serverId, failed);
      this.deps.logger.warn('tunnel', `${serverId}: tunnel connection failed: ${message}`);
      this.emit(serverId, 'tunnel');
      throw new NomaError('TUNNEL_FAILED', `The tunnel could not connect: ${message}`, {
        hint: 'Check your internet connection, the tunnel provider status, and try again.',
      });
    }
  }

  private async stopTunnelFor(serverId: string, reason: string | null): Promise<boolean> {
    const row = this.deps.store.getExternalAccessRow(serverId);
    const { config } = this.loadConfig(serverId);
    const provider = this.providers.get(config.tunnelProvider);
    const target = this.tunnelTargets.get(serverId);
    const tunnelId = target?.tunnelId ?? row?.tunnelId;
    // Read the state before stopping: the agent reports "disconnected" while it stops.
    const had = this.tunnelStatus.get(serverId);
    if (provider && tunnelId) {
      try {
        await provider.stopTunnel(tunnelId);
      } catch (e) {
        this.deps.logger.warn('tunnel', `${serverId}: could not stop tunnel cleanly: ${errorMessage(e)}`);
      }
    }
    this.tunnelTargets.delete(serverId);
    const wasActive = Boolean(had && had.state !== 'disconnected' && had.state !== 'error');
    if (had && had.state !== 'disconnected') {
      this.tunnelStatus.set(serverId, emptyView(config.tunnelProvider, row?.tunnelId ?? null, reason ?? 'Disconnected'));
      this.emit(serverId, 'tunnel');
    }
    return wasActive;
  }

  async disconnectTunnel(serverId: string): Promise<ExternalAccessView> {
    const server = this.deps.getServer(serverId);
    const before = this.tunnelStatus.get(serverId);
    await this.stopTunnelFor(serverId, 'Disconnected');
    if (before && before.state !== 'disconnected') {
      this.deps.activity('external_disconnected', `External access disconnected for "${server.name}"`, serverId);
    }
    this.emit(serverId, 'tunnel');
    return this.getView(serverId);
  }

  /** Reconnects a tunnel that stopped (or failed). */
  async reconnectTunnel(serverId: string): Promise<ExternalAccessView> {
    await this.stopTunnelFor(serverId, 'Disconnected');
    return this.connectTunnel(serverId);
  }

  /** Replaces the tunnel id and token. The old credentials stop working for this host immediately. */
  async rotateTunnelCredentials(serverId: string): Promise<ExternalAccessView> {
    const server = this.deps.getServer(serverId);
    await this.stopTunnelFor(serverId, 'Credentials rotated');
    const creds = generateTunnelCredentials();
    const row = this.deps.store.getExternalAccessRow(serverId);
    this.saveRow(serverId, { tunnelId: creds.tunnelId, tunnelSecretEnc: this.deps.secretBox.encrypt(creds.token) }, row);
    this.tunnelStatus.set(serverId, emptyView(null, creds.tunnelId, 'Credentials rotated'));
    this.deps.activity('external_credentials_rotated', `Tunnel credentials replaced for "${server.name}"`, serverId);
    this.emit(serverId, 'credentials');
    return this.getView(serverId);
  }

  // ------------------------------------------------------------------ server lifecycle hooks

  async onServerOnline(serverId: string): Promise<void> {
    if (this.stopped) return;
    const { config } = this.loadConfig(serverId);
    if (!config.method || !config.autoStart) return;
    if (config.method === 'tunnel' || config.method === 'relay') {
      try {
        await this.connectTunnel(serverId);
      } catch (e) {
        this.deps.logger.warn('external', `${serverId}: automatic external access failed: ${errorMessage(e)}`);
        this.emit(serverId, 'tunnel');
      }
    } else if (config.method === 'port_forwarding') {
      // Verify the public port with the probe, when one is configured. No tunnel is started.
      try {
        await this.testExternalAccess(serverId);
      } catch (e) {
        this.deps.logger.warn('external', `${serverId}: automatic external access test failed: ${errorMessage(e)}`);
      }
    }
  }

  async onServerStopped(serverId: string): Promise<void> {
    const wasActive = await this.stopTunnelFor(serverId, 'Server stopped');
    if (wasActive) {
      try {
        const server = this.deps.getServer(serverId);
        this.deps.activity('external_disconnected', `External access disconnected for "${server.name}" (server stopped)`, serverId);
      } catch {
        // The server record may already be gone.
      }
    }
    const row = this.deps.store.getExternalAccessRow(serverId);
    if (row?.lastTest) {
      // A reachability result is only valid while the server is running.
      const { config } = this.loadConfig(serverId);
      this.saveRow(serverId, { lastTest: null }, { ...row, config: { ...config } });
      this.emit(serverId, 'tunnel');
    }
  }

  async onServerDeleted(serverId: string): Promise<void> {
    await this.stopTunnelFor(serverId, 'Server deleted');
    this.tunnelStatus.delete(serverId);
    this.tunnelTargets.delete(serverId);
    this.deps.store.deleteExternalAccessRow(serverId);
  }

  onSettingsChanged(): void {
    // Public IP timers read the settings on every tick; nothing else to update here.
    this.emit('', 'settings');
  }

  // ------------------------------------------------------------------ connectivity test

  async testExternalAccess(serverId: string): Promise<ConnectivityTestResult> {
    const server = this.deps.getServer(serverId);
    const settings = this.deps.getSettings();
    const { config, row } = this.loadConfig(serverId);
    const externalPort = config.publicPort ?? server.port;
    const listening = await (this.deps.listenCheck ?? isPortListening)(server.port, '127.0.0.1', 1200, server.type === 'bedrock' ? 'udp' : 'tcp');
    const tunnel = this.tunnelStatus.get(serverId);
    let host: string | null = null;
    let port: number | null = null;
    if ((config.method === 'tunnel' || config.method === 'relay') && tunnel?.state === 'connected' && tunnel.publicAddress) {
      const parsed = parseTunnelAddress(tunnel.publicAddress);
      if (parsed) {
        host = parsed.host;
        port = parsed.port;
      }
    }
    if (!host) {
      if (config.method === null && !config.customDomain) {
        // No method chosen: there is no public target to test.
        const result: ConnectivityTestResult = {
          status: 'unverified',
          checkedAt: new Date().toISOString(),
          target: null,
          probeUrl: settings.connectivityProbeUrl,
          latencyMs: null,
          detail: 'External connectivity could not be verified, because no external access method is set up yet.',
          causes: [],
        };
        this.saveRow(serverId, { lastTest: result as unknown as Record<string, unknown> }, row);
        this.emit(serverId, 'test');
        return result;
      }
      if (config.customDomain) {
        host = config.customDomain;
        port = externalPort;
      } else if (config.method === 'port_forwarding' && this.publicIp.ipv4 && isPublicIpv4(this.publicIp.ipv4)) {
        host = this.publicIp.ipv4;
        port = externalPort;
      } else if (config.method === 'port_forwarding') {
        // Try once to get the public IP before giving up.
        const status = await this.refreshPublicIp().catch(() => null);
        if (status?.ipv4 && isPublicIpv4(status.ipv4)) {
          host = status.ipv4;
          port = externalPort;
        }
      }
    }
    const result = await testExternalConnectivity({
      probeUrl: settings.connectivityProbeUrl,
      targetHost: host,
      targetPort: port,
      serverListening: listening,
      fetchImpl: this.deps.fetchImpl,
    });
    this.saveRow(serverId, { lastTest: result as unknown as Record<string, unknown> }, row);
    this.deps.logger.info('external', `Connectivity test for ${serverId}: ${result.status}${result.target ? ` (${result.target})` : ''}`);
    this.deps.activity(
      'external_test',
      result.status === 'reachable'
        ? `External access verified: ${result.target} is reachable from the internet`
        : result.status === 'not_reachable'
          ? `External access test failed: ${result.detail}`
          : 'External access could not be verified',
      serverId,
    );
    this.emit(serverId, 'test');
    return result;
  }

  // ------------------------------------------------------------------ view

  private recommendation(ip: PublicIpStatus, ipv6: Ipv6Status, serverPort: number, serverType: ServerRecord['type']): ExternalAccessRecommendation {
    const isBedrock = serverType === 'bedrock';
    const indicators: string[] = [];
    let cgnatPossible = false;
    if (ip.ipv4 && isCgnatIpv4(ip.ipv4)) {
      cgnatPossible = true;
      indicators.push(`Your public IPv4 (${ip.ipv4}) is in the carrier-grade NAT range 100.64.0.0/10.`);
    }
    if (!ip.ipv4) {
      indicators.push('A public IPv4 address could not be detected. Many mobile and shared connections do not have one.');
    }
    if (ip.ipv4 && !isPublicIpv4(ip.ipv4)) {
      indicators.push('The detected IPv4 address is not a routable internet address.');
      cgnatPossible = true;
    }
    if (cgnatPossible) {
      return {
        recommended: isBedrock ? 'port_forwarding' : 'tunnel',
        headline: 'Port forwarding may not work because your network appears to use CGNAT.',
        detail: isBedrock
          ? 'Bedrock uses UDP. The current Noma Relay supports TCP only, so Tunnel and Noma Relay are not available for this server. Your network may be behind CGNAT, so port forwarding may not work. CGNAT detection is not certain - a router behind another router or an ISP block can look the same.'
          : `Your network may be behind CGNAT. Try Tunnel: it only needs an outbound connection and no router changes. CGNAT detection is not certain - a router behind another router or an ISP block can look the same.`,
        cgnatPossible,
        indicators,
      };
    }
    if (!ip.ipv4) {
      return {
        recommended: isBedrock ? 'port_forwarding' : 'tunnel',
        headline: isBedrock ? 'Port forwarding may not work without a public IPv4 address' : 'Tunnel recommended',
        detail: isBedrock
          ? 'Bedrock uses UDP. The current Noma Relay supports TCP only, so Tunnel and Noma Relay are not available for this server. A public IPv4 address could not be detected; port forwarding needs one. CGNAT detection is not certain.'
          : 'Without a public IPv4 address, port forwarding cannot work. A tunnel only needs an outbound connection. CGNAT detection is not certain.',
        cgnatPossible,
        indicators,
      };
    }
    return {
      recommended: 'port_forwarding',
      headline: 'Port forwarding recommended',
      detail: isBedrock
        ? `Your public IPv4 is ${ip.ipv4}. Forward UDP port ${serverPort} on your router to this computer, then run Test external access. Your network may still be behind CGNAT or an ISP restriction; a normal public IP does not guarantee that port forwarding works.${ipv6.available ? ' This computer also has a public IPv6 address.' : ''}`
        : `Your public IPv4 is ${ip.ipv4}. Forward the required ${serverPort} port on your router to this computer (TCP for Java, UDP for Bedrock), then run Test external access. Your network may still be behind CGNAT or an ISP restriction; a normal public IP does not guarantee that port forwarding works.${ipv6.available ? ' This computer also has a public IPv6 address.' : ''}`,
      cgnatPossible,
      indicators: [...indicators, 'Your network may still be behind CGNAT or use an ISP restriction. This detection is not 100% certain.'],
    };
  }

  private buildAddresses(config: ExternalAccessConfig, serverPort: number, ip: PublicIpStatus, tunnel: TunnelStatusView, lanAddress: string | null): ExternalAccessAddresses {
    const extPort = config.publicPort ?? serverPort;
    const tunnelAddr = tunnel.state === 'connected' && tunnel.publicAddress ? tunnel.publicAddress : null;
    return {
      lan: lanAddress,
      portForwarding: ip.ipv4 && isPublicIpv4(ip.ipv4) ? `${ip.ipv4}:${extPort}` : null,
      tunnel: config.method === 'tunnel' ? tunnelAddr : null,
      relay: config.method === 'relay' ? tunnelAddr : null,
      customDomain: config.customDomain ? `${config.customDomain}:${extPort}` : null,
    };
  }

  private primaryAddress(config: ExternalAccessConfig, serverPort: number, ip: PublicIpStatus, tunnel: TunnelStatusView): PublicServerAddress | null {
    const extPort = config.publicPort ?? serverPort;
    const tunnelAddr = tunnel.state === 'connected' && tunnel.publicAddress ? tunnel.publicAddress : null;
    if ((config.method === 'tunnel' || config.method === 'relay') && tunnelAddr) {
      const parsed = parseTunnelAddress(tunnelAddr);
      if (parsed) {
        return {
          kind: config.method === 'relay' ? 'relay' : 'tunnel',
          host: parsed.host,
          port: parsed.port,
          display: tunnelAddr,
          isPublic: true,
          source: config.method === 'relay' ? 'Noma Relay' : 'Tunnel',
        };
      }
    }
    if (config.customDomain) {
      return {
        kind: 'custom_domain',
        host: config.customDomain,
        port: extPort,
        display: `${config.customDomain}:${extPort}`,
        isPublic: true,
        source: 'Custom domain',
      };
    }
    if (config.method === 'port_forwarding' && ip.ipv4 && isPublicIpv4(ip.ipv4)) {
      return {
        kind: 'port_forwarding',
        host: ip.ipv4,
        port: extPort,
        display: `${ip.ipv4}:${extPort}`,
        isPublic: true,
        source: 'Port forwarding',
      };
    }
    return null;
  }

  async getView(serverId: string): Promise<ExternalAccessView> {
    const server = this.deps.getServer(serverId);
    const settings = this.deps.getSettings();
    const { config, row } = this.loadConfig(serverId);
    const lan = listLanInterfaces(server.port);
    const selected = pickLanAddress(lan, settings.lanInterface);
    const lanAddress = selected ? selected.addressWithPort : null;
    const listening = await (this.deps.listenCheck ?? isPortListening)(server.port, '127.0.0.1', 1200, server.type === 'bedrock' ? 'udp' : 'tcp');
    const ip = this.getPublicIpStatus();
    const ipv6 = readIpv6Status();
    const tunnel = this.tunnelView(serverId, config);
    const firewall = await this.getFirewall(server.port, false, server.type === 'bedrock' ? 'udp' : 'tcp');
    const extPort = config.publicPort ?? server.port;
    const addresses = this.buildAddresses(config, server.port, ip, tunnel, lanAddress);
    const address = this.primaryAddress(config, server.port, ip, tunnel);
    let lastTest = (row?.lastTest ?? null) as unknown as ConnectivityTestResult | null;
    if (!listening && lastTest && lastTest.status === 'reachable') {
      lastTest = {
        ...lastTest,
        status: 'not_reachable',
        latencyMs: null,
        detail: 'The last test passed while the server was running. The server is not running now, so the address does not work at the moment.',
        causes: ['The Minecraft server is not running or not listening on that port'],
      };
    }
    const tunnelConnected = (config.method === 'tunnel' || config.method === 'relay') && tunnel.state === 'connected';
    const portForwardVerified = config.method === 'port_forwarding' && Boolean(lastTest && lastTest.status === 'reachable' && listening);
    const connected = tunnelConnected || portForwardVerified;
    let statusLine: string;
    if (!config.method) statusLine = 'Not connected';
    else if (config.method === 'port_forwarding') {
      if (!listening) statusLine = 'Not connected';
      else if (lastTest?.status === 'reachable') statusLine = 'Connected';
      else if (lastTest?.status === 'not_reachable') statusLine = 'Not reachable from the internet';
      else statusLine = 'Not connected';
    } else if (tunnelConnected) statusLine = 'Connected';
    else if (tunnel.state === 'connecting' || tunnel.state === 'reconnecting') statusLine = 'Connecting...';
    else if (tunnel.state === 'error') statusLine = tunnel.revoked ? 'Tunnel revoked' : 'Connection failed';
    else statusLine = 'Not connected';

    const portForwarding: PortForwardingView = {
      externalPort: extPort,
      internalIp: selected?.address ?? null,
      internalPort: server.port,
      protocol: server.type === 'bedrock' ? 'UDP' : 'TCP',
      listening,
      interfaceName: selected?.interfaceName ?? null,
      localAddress: lanAddress,
    };

    return {
      serverId,
      serverPort: server.port,
      config: this.configView(serverId, config, row),
      portForwarding,
      publicIp: ip,
      ipv6,
      address,
      lanAddress,
      addresses,
      tunnel,
      connectivity: lastTest,
      firewall,
      recommendation: this.recommendation(ip, ipv6, server.port, server.type),
      connected,
      statusLine,
    };
  }

  /** Synchronous summary for the server list. Uses only cached public IP and tunnel state; no network calls. */
  getSummary(server: ServerRecord): ExternalAccessSummary {
    const { config } = this.loadConfig(server.id);
    const lan = listLanInterfaces(server.port);
    const selected = pickLanAddress(lan, this.deps.getSettings().lanInterface);
    const lanAddress = selected ? selected.addressWithPort : null;
    const ip = this.getPublicIpStatus();
    const tunnel = this.tunnelStatus.get(server.id) ?? emptyView();
    if (!config.method) {
      return { method: null, connected: false, address: lanAddress, isPublic: false, source: lanAddress ? 'LAN only' : null, protocol: server.type === 'bedrock' ? 'UDP' : 'TCP' };
    }
    const address = this.primaryAddress(config, server.port, ip, tunnel);
    const tunnelConnected = (config.method === 'tunnel' || config.method === 'relay') && tunnel.state === 'connected';
    return {
      method: config.method,
      connected: tunnelConnected,
      address: address?.display ?? (config.method === 'port_forwarding' ? lanAddress : null),
      isPublic: address?.isPublic === true,
      source: address?.source ?? (config.method === 'port_forwarding' ? 'LAN only' : null),
    };
  }

  /** Lists the currently running tunnels (admin/diagnostics). No secrets. */
  runningTunnels(): Array<{ serverId: string; tunnelId: string; state: TunnelState; publicAddress: string | null }> {
    const out: Array<{ serverId: string; tunnelId: string; state: TunnelState; publicAddress: string | null }> = [];
    for (const [serverId, target] of this.tunnelTargets) {
      const status = this.tunnelStatus.get(serverId);
      out.push({ serverId, tunnelId: target.tunnelId, state: status?.state ?? 'disconnected', publicAddress: status?.publicAddress ?? null });
    }
    return out;
  }

  providerList(): Array<{ id: string; name: string }> {
    return this.providers.list();
  }

  /** Restores nothing on boot: tunnels are only started by the user or by auto start when a server comes online. */
  static isTunnelAddress(address: string): boolean {
    return net.isIP(address.split(':')[0] ?? '') === 0;
  }
}
