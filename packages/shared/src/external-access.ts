/**
 * External access types: how players outside the local network reach a Minecraft server.
 * Nothing here is simulated - every status is derived from a real check or a real connection.
 */

/** Methods the user can choose on the External access page. */
export type ExternalAccessMethod = 'port_forwarding' | 'tunnel' | 'relay';

export const EXTERNAL_ACCESS_METHODS: readonly ExternalAccessMethod[] = ['port_forwarding', 'tunnel', 'relay'];

export const EXTERNAL_ACCESS_METHOD_LABELS: Record<ExternalAccessMethod, string> = {
  port_forwarding: 'Port forwarding',
  tunnel: 'Tunnel',
  relay: 'Noma Relay',
};

/** Per-server configuration. Tunnel secrets are never part of this (they are stored encrypted and write-only). */
export interface ExternalAccessConfig {
  /** null = external access is off for this server. */
  method: ExternalAccessMethod | null;
  /** Start the tunnel (or verify port forwarding) automatically when the server comes online. */
  autoStart: boolean;
  /** Optional player-facing domain, for example play.example.com. DNS is the user's job. */
  customDomain: string | null;
  /** External port that players connect to. null = same as the Minecraft server port. */
  publicPort: number | null;
  /** Tunnel provider id. Only 'noma-relay' ships built in. */
  tunnelProvider: string;
  /** Relay control URL for the Noma Relay provider, for example tls://relay.example.com:7444. null = use the app setting. */
  relayUrl: string | null;
}

export interface ExternalAccessConfigView extends ExternalAccessConfig {
  tunnelId: string | null;
  hasTunnelCredentials: boolean;
  /** Effective relay URL (per-server override or the app setting). */
  effectiveRelayUrl: string | null;
}

export interface PublicServerAddress {
  /** How players reach the server. */
  kind: 'lan' | 'port_forwarding' | 'custom_domain' | 'tunnel' | 'relay';
  host: string;
  port: number;
  /** host:port as players type it. */
  display: string;
  /** true only when the address can work from the internet (not a LAN address). */
  isPublic: boolean;
  /** Short label for the kind of address. */
  source: string;
}

export interface PublicIpHistoryEntry {
  ip: string;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface PublicIpStatus {
  ipv4: string | null;
  ipv6: string | null;
  /** Service that returned the current IPv4 (host name only, never credentials). */
  provider: string | null;
  checkedAt: string | null;
  error: string | null;
  /** The public IPv4 that was seen before the latest change. */
  previousIpv4: string | null;
  changedAt: string | null;
  history: PublicIpHistoryEntry[];
}

export interface Ipv6Status {
  available: boolean;
  addresses: string[];
}

export type FirewallState = 'allowed' | 'may_be_blocked' | 'not_detected' | 'unsupported';

export interface FirewallStatus {
  supported: boolean;
  platform: string;
  port: number;
  state: FirewallState;
  ruleName: string | null;
  detail: string;
  canCreateRule: boolean;
}

export type ConnectivityTestStatus = 'reachable' | 'not_reachable' | 'unverified';

export interface ConnectivityTestResult {
  status: ConnectivityTestStatus;
  checkedAt: string;
  /** host:port the probe tried to reach from the internet. */
  target: string | null;
  probeUrl: string | null;
  /** Round-trip time of the probe's TCP connect, when reachable. */
  latencyMs: number | null;
  detail: string;
  /** Troubleshooting hints (empty when reachable). */
  causes: string[];
}

export type TunnelState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'error';

export interface TunnelStatusView {
  state: TunnelState;
  provider: string | null;
  tunnelId: string | null;
  publicAddress: string | null;
  latencyMs: number | null;
  connectedAt: string | null;
  connectedSeconds: number | null;
  /** Connection attempts since the tunnel was started. */
  attempts: number;
  nextRetryAt: string | null;
  /** Human readable reason for the current state (for example "Tunnel connection lost"). */
  reason: string | null;
  lastError: string | null;
  revoked: boolean;
  /** Connected Minecraft players routed through the relay (reported by the relay agent). */
  activeStreams: number;
}

export interface ExternalAccessRecommendation {
  recommended: ExternalAccessMethod;
  headline: string;
  detail: string;
  /** True when there is at least one indicator that the network may use CGNAT. Never a certainty. */
  cgnatPossible: boolean;
  indicators: string[];
}

export interface PortForwardingView {
  externalPort: number;
  internalIp: string | null;
  internalPort: number;
  protocol: 'TCP' | 'UDP';
  /** True only when the Minecraft port answers on localhost. Local listening is not proof of internet reachability. */
  listening: boolean;
  interfaceName: string | null;
  localAddress: string | null;
}

export interface ExternalAccessAddresses {
  lan: string | null;
  portForwarding: string | null;
  tunnel: string | null;
  relay: string | null;
  customDomain: string | null;
}

export interface ExternalAccessView {
  serverId: string;
  serverPort: number;
  config: ExternalAccessConfigView;
  portForwarding: PortForwardingView;
  publicIp: PublicIpStatus;
  ipv6: Ipv6Status;
  /** Primary player-facing address. null when no public address exists yet. LAN is never used here when external access is on. */
  address: PublicServerAddress | null;
  /** LAN address for players on the same network. Never marked public. */
  lanAddress: string | null;
  addresses: ExternalAccessAddresses;
  tunnel: TunnelStatusView;
  connectivity: ConnectivityTestResult | null;
  firewall: FirewallStatus;
  recommendation: ExternalAccessRecommendation;
  /** Connected = a real tunnel is connected or a port-forwarding test succeeded. */
  connected: boolean;
  /** One line status for the page header, for example "Not connected" or "Connected". */
  statusLine: string;
}

/** Cheap summary attached to ServerSummary for the dashboard (no network calls). */
export interface ExternalAccessSummary {
  method: ExternalAccessMethod | null;
  connected: boolean;
  address: string | null;
  isPublic: boolean;
  source: string | null;
  protocol?: 'TCP' | 'UDP';
}

/** Global connectivity service settings (stored in AppSettings). */
export interface ConnectivitySettings {
  /** URLs that return the caller's public IPv4 (plain text or JSON). Tried in order. */
  publicIpProviders: string[];
  /** URL of a Noma connectivity probe, for example https://probe.example.com. null = no probe configured. */
  connectivityProbeUrl: string | null;
  /** Default relay control URL for the Noma Relay method. null = not configured. */
  tunnelRelayUrl: string | null;
  /** Minutes between public IP checks (dynamic IP protection). */
  ipCheckIntervalMinutes: number;
}

export const DEFAULT_PUBLIC_IP_PROVIDERS: readonly string[] = [
  'https://api.ipify.org',
  'https://ipv4.icanhazip.com',
];
