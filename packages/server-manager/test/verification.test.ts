import dgram from 'node:dgram';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseConsoleLine } from '../src/console';
import { checkPortFree, ServerManager } from '../src/server-manager';
import { createFirewallRule, detectFirewall, firewallRuleName } from '../src/connectivity/firewall';
import { createTempDir, getFreePort, wasmPath } from './helpers';

describe('Bedrock verification fixes', () => {
  it('reads Bedrock console lines: readiness, levels and player events', () => {
    const ready = parseConsoleLine('[2026-12-23 01:15:40:410 INFO] Server started.', 'stdout');
    expect(ready.ready).toBe(true);
    expect(ready.message).toBe('Server started.');
    expect(ready.level).toBe('info');

    const warn = parseConsoleLine('[2026-12-23 01:15:40:410 WARN] Allow list is enabled but contains no entries.', 'stdout');
    expect(warn.ready).toBe(false);
    expect(warn.level).toBe('warn');
    expect(warn.message).toBe('Allow list is enabled but contains no entries.');

    expect(parseConsoleLine('[2026-12-23 01:15:40:410 INFO] Player Spawned: Alex with XUID 1', 'stdout').joined).toBe('Alex');
    expect(parseConsoleLine('[2026-12-23 01:15:40:410 INFO] Player disconnected: Alex, xuid: 1', 'stdout').left).toBe('Alex');
  });

  it('checks UDP ports separately from TCP ports', async () => {
    const port = await getFreePort();
    expect((await checkPortFree(port, 'udp')).free).toBe(true);
    const sock = dgram.createSocket('udp4');
    await new Promise<void>((resolve, reject) => {
      sock.once('error', reject);
      sock.bind({ port, address: '0.0.0.0', exclusive: true }, () => resolve());
    });
    try {
      const res = await checkPortFree(port, 'udp');
      expect(res.free).toBe(false);
      expect(res.message).toContain('UDP port');
    } finally {
      await new Promise<void>((resolve) => sock.close(() => resolve()));
    }
  });

  it('uses UDP in firewall detection, rule names and rule creation', async () => {
    expect(firewallRuleName(19132, 'UDP')).toBe('Noma Server Manager (UDP 19132)');
    let detectArgs: string[] = [];
    const detected = await detectFirewall(19132, {
      platform: 'win32',
      protocol: 'udp',
      runCommand: async (_file, args) => {
        detectArgs = args;
        return { stdout: '{"rules":[],"enabledProfiles":["Private"]}', stderr: '' };
      },
    });
    expect(detectArgs.join(' ')).toContain('Get-NetFirewallPortFilter -Protocol UDP');
    expect(detected.ruleName).toBe('Noma Server Manager (UDP 19132)');
    expect(detected.detail).toContain('UDP port 19132');

    let createArgs: string[] = [];
    const created = await createFirewallRule(19132, {
      platform: 'win32',
      protocol: 'udp',
      runCommand: async (_file, args) => {
        createArgs = args;
        return { stdout: 'Ok.', stderr: '' };
      },
    });
    expect(created.ruleName).toBe('Noma Server Manager (UDP 19132)');
    expect(createArgs).toContain('protocol=UDP');
    expect(createArgs).toContain('name=Noma Server Manager (UDP 19132)');
  });

  it('persists appearance settings and keeps Bedrock on UDP with no TCP-only tunnel', async () => {
    const dataDir = await createTempDir('noma-verify-data-');
    const serverDir = path.join(await createTempDir('noma-verify-server-'), 'bedrock');
    const manager = await ServerManager.create({ dataDir, wasmPath, skipScheduler: true, appVersion: 'test' });
    try {
      expect(manager.getSettings()).toMatchObject({ animationIntensity: 'full', reduceMotion: false });
      manager.updateSettings({ theme: 'midnight', accentColor: 'teal', animationIntensity: 'reduced', reduceMotion: true, followSystemTheme: false });
      expect(manager.getSettings()).toMatchObject({
        theme: 'midnight',
        accentColor: 'teal',
        animationIntensity: 'reduced',
        reduceMotion: true,
        followSystemTheme: false,
      });
      expect(() => manager.updateSettings({ accentColor: 'neon' })).toThrow();
      expect(() => manager.updateSettings({ animationIntensity: 'extreme' })).toThrow();
      manager.updateSettings({ animationIntensity: 'off' });
      expect(manager.getSettings().animationIntensity).toBe('off');

      const port = await getFreePort();
      const server = await manager.createServer({ name: 'Bedrock Verify', type: 'bedrock', mcVersion: '1.26.71.1', dir: serverDir, port, javaPath: '', memoryMb: 512, eulaAccepted: true });
      expect(server).toMatchObject({ type: 'bedrock', edition: 'bedrock', transport: 'udp', port });
      const view = await manager.externalAccess.getView(server.id);
      expect(view.portForwarding.protocol).toBe('UDP');
      expect(view.portForwarding.internalPort).toBe(port);
      const fw = await manager.externalAccess.getFirewall(port, true, 'udp');
      expect(fw.ruleName).toContain('UDP');
      await expect(manager.externalAccess.updateConfig(server.id, { method: 'tunnel' })).rejects.toThrow(/supports TCP only/);
      await expect(manager.externalAccess.updateConfig(server.id, { method: 'relay' })).rejects.toThrow(/supports TCP only/);
      const ok = await manager.externalAccess.updateConfig(server.id, { method: 'port_forwarding' });
      expect(ok.config.method).toBe('port_forwarding');
    } finally {
      await manager.shutdown();
      await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
      await fs.rm(path.dirname(serverDir), { recursive: true, force: true }).catch(() => undefined);
    }
  }, 60_000);

  it('keeps appearance settings and the Bedrock server after a restart', async () => {
    const dataDir = await createTempDir('noma-verify-restart-data-');
    const serverDir = path.join(await createTempDir('noma-verify-restart-server-'), 'bedrock');
    let manager = await ServerManager.create({ dataDir, wasmPath, skipScheduler: true, appVersion: 'test' });
    try {
      manager.updateSettings({ theme: 'light', accentColor: 'blue', animationIntensity: 'reduced', reduceMotion: true, followSystemTheme: false });
      const port = await getFreePort();
      const created = await manager.createServer({ name: 'Persisted Bedrock', type: 'bedrock', mcVersion: '1.26.71.1', dir: serverDir, port, javaPath: '', memoryMb: 512, eulaAccepted: true });
      await manager.shutdown();
      manager = await ServerManager.create({ dataDir, wasmPath, skipScheduler: true, appVersion: 'test' });
      expect(manager.getSettings()).toMatchObject({ theme: 'light', accentColor: 'blue', animationIntensity: 'reduced', reduceMotion: true, followSystemTheme: false });
      expect(manager.getServer(created.id)).toMatchObject({ type: 'bedrock', edition: 'bedrock', transport: 'udp', port });
    } finally {
      await manager.shutdown().catch(() => undefined);
      await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
      await fs.rm(path.dirname(serverDir), { recursive: true, force: true }).catch(() => undefined);
    }
  }, 30_000);
});
