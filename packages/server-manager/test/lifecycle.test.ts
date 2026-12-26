import { afterEach, describe, expect, it } from 'vitest';
import { createFakeServerContext, waitFor, type FakeServerContext } from './helpers';

describe('server lifecycle with a real Java process (fake Minecraft server fixture)', () => {
  let ctx: FakeServerContext | null = null;

  afterEach(async () => {
    if (ctx) await ctx.cleanup();
    ctx = null;
  });

  it('starts, shows real console output, accepts commands, tracks players and stops gracefully', async () => {
    ctx = await createFakeServerContext();
    if (!ctx) {
      console.warn('Skipping: no JDK found');
      return;
    }
    const { manager, server, dir } = ctx;
    const events: string[] = [];
    manager.on('event', (e: { type: string }) => events.push(e.type));

    const runtime = await manager.startServer(server.id);
    expect(runtime.status).toBe('starting');
    expect(runtime.pid).toBeGreaterThan(0);

    await waitFor(() => manager.getRuntime(server.id).status === 'online', 15_000);
    const online = manager.getRuntime(server.id);
    expect(online.ready).toBe(true);
    expect(online.playersMax).toBe(20);

    // Real console output from the Java process
    const consoleData = manager.getConsole(server.id);
    expect(consoleData.lines.some((l) => /Done \(0\.412s\)!/.test(l.text))).toBe(true);
    expect(consoleData.lines.some((l) => /Starting minecraft server version/.test(l.text))).toBe(true);

    // Commands go to stdin and the response appears in the console
    await manager.sendCommand(server.id, 'say Server restarting in 30 seconds');
    await manager.sendCommand(server.id, 'tps');
    await waitFor(() => manager.getRuntime(server.id).tps === 20, 5000);

    // Player join is detected from real console output
    await manager.sendCommand(server.id, 'simjoin Alex');
    await waitFor(() => manager.getRuntime(server.id).playersOnline.includes('Alex'), 5000);
    await manager.sendCommand(server.id, 'simjoin Steve');
    await waitFor(() => manager.getRuntime(server.id).playersOnline.length === 2, 5000);
    await manager.sendCommand(server.id, 'simleave Steve');
    await waitFor(() => manager.getRuntime(server.id).playersOnline.length === 1, 5000);
    const players = await manager.listPlayers(server.id);
    const alex = players.find((p) => p.name === 'Alex');
    expect(alex).toBeTruthy();
    expect(alex!.online).toBe(true);
    expect(alex!.playtimeSeconds).toBe(3600);

    // Chat lines are parsed and classified
    await manager.sendCommand(server.id, 'simwhisper');
    await waitFor(() => manager.getConsole(server.id).lines.some((l) => l.level === 'chat' && l.text.includes('<Notch> hello there')), 5000);

    // Graceful stop sends the Minecraft "stop" command
    await manager.stopServer(server.id);
    const stopped = manager.getRuntime(server.id);
    expect(stopped.status).toBe('stopped');
    expect(manager.getConsole(server.id).lines.some((l) => /Stopping the server/.test(l.text))).toBe(true);
    expect(events).toContain('server:status');
    expect(events).toContain('server:console');

    // The console log file exists on disk
    const fs = await import('node:fs/promises');
    const logFile = await fs.readFile(`${ctx.dataDir}/logs/servers/${server.id}.log`, 'utf8');
    expect(logFile).toContain('Done (0.412s)!');
    expect(events.filter((e) => e === 'server:console').length).toBeGreaterThan(5);
    void dir;
  });

  it('force-stops a server that ignores the stop command', async () => {
    ctx = await createFakeServerContext({ shutdownTimeoutSeconds: 5 });
    if (!ctx) return;
    const { manager, server } = ctx;
    await manager.startServer(server.id);
    await waitFor(() => manager.getRuntime(server.id).status === 'online', 15_000);
    await manager.sendCommand(server.id, 'simhang');
    const started = Date.now();
    const runtime = await manager.stopServer(server.id);
    expect(runtime.status).toBe('stopped');
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(manager.getConsole(server.id).lines.some((l) => /Force stopping|did not stop/.test(l.text))).toBe(true);
  }, 30_000);

  it('detects a crash, records the crash report and restarts automatically', async () => {
    ctx = await createFakeServerContext({ autoRestart: true });
    if (!ctx) return;
    const { manager, server, dataDir } = ctx;
    manager.store.updateServer(server.id, { restartDelaySeconds: 1, maxRestarts: 3, restartWindowMinutes: 1 });
    await manager.startServer(server.id);
    await waitFor(() => manager.getRuntime(server.id).status === 'online', 15_000);
    const pids: number[] = [manager.getRuntime(server.id).pid!];

    // First crash -> automatic restart
    await manager.sendCommand(server.id, 'simcrash');
    await waitFor(() => manager.getRuntime(server.id).crash !== null, 8000);
    const crashed = manager.getRuntime(server.id);
    expect(crashed.crash!.reason).toBe('out_of_memory');
    expect(crashed.crash!.summary).toMatch(/out of memory/i);
    expect(crashed.crash!.logFile).toContain('logs');
    // The crash log is written just after the crash is detected; retry briefly on slow machines.
    let report = await manager.getCrashReport(server.id);
    for (let i = 0; report === null && i < 30; i++) {
      await new Promise((r) => setTimeout(r, 100));
      report = await manager.getCrashReport(server.id);
    }
    expect(report).not.toBeNull();
    expect(report!.content).toMatch(/OutOfMemoryError|Server stopped unexpectedly/);

    // Auto restart brings it back online with a new process
    await waitFor(() => manager.getRuntime(server.id).status === 'online' && manager.getRuntime(server.id).pid !== pids[0], 15_000);
    const restarted = manager.getRuntime(server.id);
    expect(restarted.pid).not.toBe(pids[0]);
    expect(restarted.crash).toBeNull();
    const record = manager.getServer(server.id);
    expect(record.crashCount).toBe(1);
    expect(record.restartCount).toBe(1);

    // Crash loop protection: crash repeatedly until restarts stop
    manager.store.updateServer(server.id, { maxRestarts: 1, restartDelaySeconds: 0, restartWindowMinutes: 5 });
    // restart history already has 1 entry -> next crash must immediately hit the limit
    await manager.sendCommand(server.id, 'simcrash');
    await waitFor(() => manager.getRuntime(server.id).status === 'crashed' && /crash loop|Stopped automatically/i.test(manager.getRuntime(server.id).lastError ?? ''), 10_000);
    const loop = manager.getRuntime(server.id);
    expect(loop.restartAt).toBeNull();
    expect(loop.lastError).toMatch(/crashed 2 times within 5 minutes/);

    // No restart happens after the protection triggered
    await new Promise((r) => setTimeout(r, 2500));
    expect(manager.getRuntime(server.id).status).toBe('crashed');

    // A manual start still works and clears the crash state
    await manager.startServer(server.id);
    await waitFor(() => manager.getRuntime(server.id).status === 'online', 15_000);
    await manager.stopServer(server.id);
    expect(manager.getRuntime(server.id).status).toBe('stopped');
    expect(dataDir).toBeTruthy();
  }, 60_000);

  it('refuses to start when the EULA is not accepted', async () => {
    ctx = await createFakeServerContext();
    if (!ctx) return;
    const { manager, server, dir } = ctx;
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    await fs.writeFile(path.join(dir, 'eula.txt'), 'eula=false\n');
    await expect(manager.startServer(server.id)).rejects.toMatchObject({ code: 'EULA_NOT_ACCEPTED' });
    expect(manager.getRuntime(server.id).status).toBe('stopped');
    // Explicit accept writes the file, then the server starts
    await manager.setEula(server.id, true);
    const content = await fs.readFile(path.join(dir, 'eula.txt'), 'utf8');
    expect(content).toContain('eula=true');
    await manager.startServer(server.id);
    await waitFor(() => manager.getRuntime(server.id).status === 'online', 15_000);
    await manager.stopServer(server.id);
  }, 40_000);

  it('restarts through the API-facing manager method', async () => {
    ctx = await createFakeServerContext();
    if (!ctx) return;
    const { manager, server } = ctx;
    await manager.startServer(server.id);
    await waitFor(() => manager.getRuntime(server.id).status === 'online', 15_000);
    const firstPid = manager.getRuntime(server.id).pid;
    await manager.restartServer(server.id);
    await waitFor(() => manager.getRuntime(server.id).status === 'online' && manager.getRuntime(server.id).pid !== firstPid, 15_000);
    expect(manager.getRuntime(server.id).status).toBe('online');
    await manager.stopServer(server.id);
  }, 40_000);
});
