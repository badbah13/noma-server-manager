import { execFile } from 'node:child_process';
import type { FirewallStatus } from '@noma/shared';

/**
 * Windows Firewall inspection and a narrow rule creator.
 * - Detection reads the real firewall configuration; it never guesses.
 * - Rule creation only ever adds ONE inbound rule for the Minecraft TCP port on private and
 *   domain networks. It never disables the firewall and never creates broad allow-all rules.
 * - Other operating systems get instructions instead of automatic changes.
 */

export function firewallRuleName(port: number, protocol: 'TCP' | 'UDP' = 'TCP'): string {
  return `Noma Server Manager (${protocol} ${port})`;
}

function run(file: string, args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const message = (stderr || stdout || error.message || '').toString().trim();
        reject(new Error(message || error.message));
        return;
      }
      resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

function assertPort(port: number): void {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('The port is not valid.');
}

export interface FirewallOptions {
  platform?: NodeJS.Platform;
  protocol?: 'tcp' | 'udp';
  /** Injectable command runner for tests. */
  runCommand?: (file: string, args: string[], timeoutMs: number) => Promise<{ stdout: string; stderr: string }>;
}

const PS_SCRIPT = (port: number, protocol: string) => `
$ErrorActionPreference = 'Stop'
$port = '${port}'
$rules = @()
try {
  $rules = @(Get-NetFirewallPortFilter -Protocol ${protocol} | Where-Object { $_.LocalPort -eq $port } | ForEach-Object { Get-NetFirewallRule -AssociatedNetFirewallPortFilter $_ -ErrorAction SilentlyContinue } | Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Allow' -and $_.Enabled -eq 'True' } | Select-Object -ExpandProperty DisplayName -Unique)
} catch { $rules = @() }
$profiles = @()
try {
  $profiles = @(Get-NetFirewallProfile | Where-Object { $_.Enabled -eq $true } | ForEach-Object { $_.Name })
} catch { }
@{ rules = @($rules); enabledProfiles = @($profiles) } | ConvertTo-Json -Compress
`;

export async function detectFirewall(port: number, options: FirewallOptions = {}): Promise<FirewallStatus> {
  assertPort(port);
  const platform = options.platform ?? process.platform;
  const proto = (options.protocol ?? 'tcp').toUpperCase();
  if (platform !== 'win32') {
    const detail =
      platform === 'linux'
        ? `Automatic firewall detection is only available on Windows. On Linux, allow the port in your firewall, for example: sudo ufw allow ${port}/${proto.toLowerCase()}`
        : platform === 'darwin'
          ? `Automatic firewall detection is only available on Windows. On macOS, allow incoming connections in System Settings > Network > Firewall.`
          : `Automatic firewall detection is only available on Windows. Check your firewall for inbound ${proto} port ${port}.`;
    return {
      supported: false,
      platform,
      port,
      state: 'unsupported',
      ruleName: null,
      detail,
      canCreateRule: false,
    };
  }
  const runner = options.runCommand ?? run;
  try {
    const { stdout } = await runner(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_SCRIPT(port, proto)],
      25_000,
    );
    const line = stdout.trim().split(/\r?\n/).filter((l) => l.trim().startsWith('{')).pop();
    if (!line) throw new Error('Firewall query returned no data.');
    const parsed = JSON.parse(line) as { rules?: unknown; enabledProfiles?: unknown };
    const rules = (Array.isArray(parsed.rules) ? parsed.rules : parsed.rules ? [parsed.rules] : []).filter((r): r is string => typeof r === 'string' && r.length > 0);
    const profiles = (Array.isArray(parsed.enabledProfiles) ? parsed.enabledProfiles : parsed.enabledProfiles ? [parsed.enabledProfiles] : []).filter((p): p is string => typeof p === 'string');
    if (rules.length > 0) {
      return {
        supported: true,
        platform,
        port,
        state: 'allowed',
        ruleName: rules[0] ?? null,
        detail: `An enabled inbound allow rule covers ${proto} port ${port}: ${rules[0]}${rules.length > 1 ? ` (+${rules.length - 1} more)` : ''}.`,
        canCreateRule: true,
      };
    }
    if (profiles.length === 0) {
      return {
        supported: true,
        platform,
        port,
        state: 'allowed',
        ruleName: null,
        detail: 'Windows Firewall is turned off for all network profiles, so the port is not blocked by it.',
        canCreateRule: true,
      };
    }
    return {
      supported: true,
      platform,
      port,
      state: 'may_be_blocked',
      ruleName: firewallRuleName(port, proto as 'TCP' | 'UDP'),
      detail: `No enabled inbound allow rule for ${proto} port ${port} was found. Windows Firewall is on (${profiles.join(', ')}), so the port may be blocked.`,
      canCreateRule: true,
    };
  } catch (e) {
    return {
      supported: true,
      platform,
      port,
      state: 'not_detected',
      ruleName: firewallRuleName(port, proto as 'TCP' | 'UDP'),
      detail: `Windows Firewall could not be checked: ${e instanceof Error ? e.message.split(/\r?\n/)[0] : 'unknown error'}`,
      canCreateRule: true,
    };
  }
}

/**
 * Creates one narrow inbound rule: TCP, only this local port, private and domain profiles.
 * Needs administrator rights; the caller must have explicit user confirmation first.
 */
export async function createFirewallRule(port: number, options: FirewallOptions = {}): Promise<{ ruleName: string }> {
  assertPort(port);
  const platform = options.platform ?? process.platform;
  const proto = (options.protocol ?? 'tcp').toUpperCase();
  if (platform !== 'win32') throw new Error('Noma can only create firewall rules on Windows.');
  const runner = options.runCommand ?? run;
  const name = firewallRuleName(port, proto as 'TCP' | 'UDP');
  try {
    await runner(
      'netsh.exe',
      [
        'advfirewall',
        'firewall',
        'add',
        'rule',
        `name=${name}`,
        'dir=in',
        'action=allow',
        `protocol=${proto}`,
        `localport=${port}`,
        'profile=private,domain',
        'enable=yes',
      ],
      20_000,
    );
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    if (/elevat|admin|access is denied|requires elevation/i.test(text)) {
      throw new Error('Windows refused the change. Creating a firewall rule needs administrator rights. Start Noma as administrator and try again.');
    }
    throw new Error(`Windows Firewall did not accept the rule: ${text.split(/\r?\n/)[0]}`);
  }
  return { ruleName: name };
}
