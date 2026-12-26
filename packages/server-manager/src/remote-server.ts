import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { NomaError, isModdedType, isPluginType } from '@noma/shared';
import type { ServerManager } from './server-manager';
import { REMOTE_API_PORT } from './remote-access';
import { listDirectory } from './files';
import { listLanInterfaces, pickLanAddress } from './connectivity/local-net';
import { computeAppearance, getSystemDark } from './appearance';

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 5 * 60_000;
const PASSCODE_PATTERN = /^[0-9]{6}$/;

export interface RemoteServerOptions {
  host?: string;
  port?: number;
}

export interface RemoteServerHandle {
  server: http.Server;
  host: string;
  port: number;
  url: string;
  close: () => Promise<void>;
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function sendError(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: { code, message } });
}

function ah(fn: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return (req, res, next) => {
    fn(req, res).catch(next);
  };
}

/** Rich list of servers used by the phone: dashboard cards, server picker and the top bar. */
function remoteServerList(manager: ServerManager) {
  return manager.listServerSummaries().map(({ server, runtime, latestBackupAt, externalAccess, updateAvailable }) => ({
    id: server.id,
    name: server.name,
    type: server.type,
    version: server.mcVersion,
    loaderVersion: server.loaderVersion,
    port: server.port,
    status: runtime.status,
    installed: server.installed,
    eulaAccepted: server.eulaAccepted,
    playersOnline: runtime.playersOnline,
    playersMax: runtime.playersMax,
    tps: runtime.tps,
    ramMb: runtime.ramMb,
    cpuPercent: runtime.cpuPercent,
    uptimeSeconds: runtime.uptimeSeconds,
    memoryMb: server.memoryMb,
    javaMajor: server.javaMajor,
    latestBackupAt,
    updateAvailable,
    externalAccess,
    lastError: runtime.lastError,
    crash: runtime.crash?.summary ?? null,
  }));
}

function serverInfo(manager: ServerManager, serverId: string) {
  const server = manager.getServer(serverId);
  const runtime = manager.getRuntime(server.id);
  return {
    id: server.id,
    name: server.name,
    type: server.type,
    version: server.mcVersion,
    loaderVersion: server.loaderVersion,
    port: server.port,
    installed: server.installed,
    eulaAccepted: server.eulaAccepted,
    memoryMb: server.memoryMb,
    javaPath: server.javaPath,
    javaMajor: server.javaMajor,
    restartEveryHours: server.restartEveryHours,
    restartCount: server.restartCount,
    crashCount: server.crashCount,
    autoRestart: server.autoRestart,
    createdAt: server.createdAt,
    lastStartedAt: server.lastStartedAt,
  };
}

const CONFIG_KEYS = [
  'motd', 'difficulty', 'gamemode', 'pvp', 'hardcore', 'max-players', 'online-mode', 'white-list',
  'enforce-whitelist', 'view-distance', 'simulation-distance', 'level-name', 'server-port', 'server-ip',
  'allow-nether', 'spawn-protection', 'enable-command-block', 'allow-flight', 'enable-status', 'hide-online-players',
];

/**
 * LAN-only HTTP API for the Noma Remote phone app. It needs no bearer token: every call is
 * checked against the 6-digit passcode from the desktop Remote control settings, or against
 * the session token that /remote/verify gives to the phone after a correct passcode. The
 * passcode and token are never logged. Five wrong passcodes lock remote sign-in for 5 minutes.
 */
export async function startRemoteServer(manager: ServerManager, options: RemoteServerOptions = {}): Promise<RemoteServerHandle> {
  const host = options.host ?? '0.0.0.0';
  const app = express();
  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '16kb' }));

  let failedAttempts = 0;
  // Session tokens change when the daemon restarts or the passcode changes, so a stored phone
  // token is not a stored passcode and cannot be used after the passcode is changed.
  const sessionSecret = randomBytes(32).toString('hex');

  function sessionTokenFor(passcode: string): string {
    return createHash('sha256').update(`noma-remote-session:${passcode}:${sessionSecret}`).digest('hex');
  }

  function isSessionToken(token: string, passcode: string): boolean {
    if (!/^[0-9a-f]{64}$/.test(token)) return false;
    return timingSafeEqual(sha256(token), sha256(sessionTokenFor(passcode)));
  }

  /** Checks enabled, lockout, session token or passcode in the JSON body. Sends the error response when access is denied. */
  function guard(req: Request, res: Response): boolean {
    const settings = manager.getSettings();
    if (!settings.remoteEnabled) {
      sendError(res, 403, 'REMOTE_DISABLED', 'Remote access is turned off on the desktop.');
      return false;
    }
    const now = Date.now();
    if (settings.remoteLockedUntil > now) {
      const seconds = Math.ceil((settings.remoteLockedUntil - now) / 1000);
      sendError(res, 423, 'LOCKED', `Too many wrong passcodes. Try again in ${seconds} seconds.`);
      return false;
    }
    if (!PASSCODE_PATTERN.test(settings.remotePasscode)) {
      sendError(res, 409, 'NO_PASSCODE', 'The desktop Remote control settings do not have a 6-digit passcode yet.');
      return false;
    }
    const body = (req.body ?? {}) as { passcode?: unknown; token?: unknown };
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    if (token) {
      if (isSessionToken(token, settings.remotePasscode)) {
        failedAttempts = 0;
        return true;
      }
      sendError(res, 401, 'SESSION_EXPIRED', 'The saved connection expired. Enter the passcode again.');
      return false;
    }
    const given = typeof body.passcode === 'string' ? body.passcode.trim() : '';
    const ok = PASSCODE_PATTERN.test(given) && timingSafeEqual(sha256(given), sha256(settings.remotePasscode));
    if (!ok) {
      failedAttempts += 1;
      if (failedAttempts >= MAX_FAILED_ATTEMPTS) {
        failedAttempts = 0;
        manager.updateSettings({ remoteLockedUntil: Date.now() + LOCKOUT_DURATION_MS });
        manager.logger.warn('remote', 'Remote sign-in locked for 5 minutes after 5 wrong passcodes.');
        sendError(res, 423, 'LOCKED', 'Too many wrong passcodes. Try again in 5 minutes.');
        return false;
      }
      const left = MAX_FAILED_ATTEMPTS - failedAttempts;
      sendError(res, 401, 'WRONG_PASSCODE', `Wrong passcode. ${left} ${left === 1 ? 'try' : 'tries'} left before a 5 minute lock.`);
      return false;
    }
    failedAttempts = 0;
    if (settings.remoteLockedUntil !== 0) {
      manager.updateSettings({ remoteLockedUntil: 0 });
    }
    return true;
  }

  function statePayload(manager: ServerManager) {
    const settings = manager.getSettings();
    return {
      ok: true,
      token: sessionTokenFor(settings.remotePasscode),
      accent: settings.accentColor ?? 'copper',
      theme: settings.theme,
      servers: remoteServerList(manager),
    };
  }

  app.get('/remote/ping', (_req, res) => {
    res.json({ ok: true, service: 'noma-remote', enabled: manager.getSettings().remoteEnabled });
  });

  app.post('/remote/verify', (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    res.json(statePayload(manager));
  });

  app.post('/remote/session', (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    res.json(statePayload(manager));
  });

  // Current desktop appearance: active theme colors, accent, light/dark mode and custom themes.
  app.post('/remote/appearance', (req: Request, res: Response) => {
    if (!guard(req, res)) return;
    res.json({ ok: true, ...computeAppearance(manager.getSettings(), getSystemDark()) });
  });

  app.post('/remote/servers/:id/start', ah(async (req, res) => {
    if (!guard(req, res)) return;
    const server = manager.getServer(String(req.params.id ?? ''));
    const runtime = await manager.startServer(server.id);
    manager.logger.info('remote', `Phone started server "${server.name}" (${server.id}); status is now ${runtime.status}.`);
    res.json({ ok: true, servers: remoteServerList(manager) });
  }));

  app.post('/remote/servers/:id/stop', ah(async (req, res) => {
    if (!guard(req, res)) return;
    const server = manager.getServer(String(req.params.id ?? ''));
    const force = (req.body as { force?: boolean })?.force === true;
    const runtime = await manager.stopServer(server.id, { force });
    manager.logger.info('remote', `Phone stopped server "${server.name}" (${server.id}); status is now ${runtime.status}.`);
    res.json({ ok: true, servers: remoteServerList(manager) });
  }));

  app.post('/remote/servers/:id/restart', ah(async (req, res) => {
    if (!guard(req, res)) return;
    const server = manager.getServer(String(req.params.id ?? ''));
    const runtime = await manager.restartServer(server.id);
    manager.logger.info('remote', `Phone restarted server "${server.name}" (${server.id}); status is now ${runtime.status}.`);
    res.json({ ok: true, servers: remoteServerList(manager) });
  }));

  // ------------------------------------------------------------------ Overview
  app.post('/remote/servers/:id/overview', ah(async (req, res) => {
    if (!guard(req, res)) return;
    const id = String(req.params.id ?? '');
    const server = manager.getServer(id);
    const runtime = manager.getRuntime(server.id);
    const activity = manager.listActivity(8, server.id).map((a) => ({ id: a.id, type: a.type, message: a.message, createdAt: a.createdAt }));
    const health = await manager.getHealth(server.id);
    const ok = health.filter((h) => h.level === 'ok').length;
    const warn = health.filter((h) => h.level === 'warn').length;
    const error = health.filter((h) => h.level === 'error').length;
    res.json({
      ok: true,
      server: serverInfo(manager, server.id),
      runtime,
      activity,
      health: { ok, warn, error, total: health.length },
    });
  }));

  // ------------------------------------------------------------------ Console
  app.post('/remote/servers/:id/console', (req, res) => {
    if (!guard(req, res)) return;
    const id = String(req.params.id ?? '');
    manager.getServer(id);
    const rawLimit = Number((req.body as { limit?: unknown })?.limit);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.round(rawLimit), 300) : 150;
    const data = manager.getConsole(id, { limit });
    res.json({
      ok: true,
      running: data.running,
      lines: data.lines.map((l) => ({ seq: l.seq, ts: l.ts, level: l.level, text: l.text })),
    });
  });

  app.post('/remote/servers/:id/command', ah(async (req, res) => {
    if (!guard(req, res)) return;
    const server = manager.getServer(String(req.params.id ?? ''));
    const command = (req.body as { command?: unknown })?.command;
    const result = await manager.sendCommand(server.id, command);
    manager.logger.info('remote', `Phone sent a console command to "${server.name}".`);
    res.json({ ok: true, sent: result.sent, command: result.command });
  }));

  // ------------------------------------------------------------------ Players
  app.post('/remote/servers/:id/players', ah(async (req, res) => {
    if (!guard(req, res)) return;
    const server = manager.getServer(String(req.params.id ?? ''));
    const players = await manager.listPlayers(server.id);
    res.json({
      ok: true,
      online: manager.getRuntime(server.id).playersOnline,
      players: players.map((p) => ({
        name: p.name,
        online: p.online,
        op: p.op,
        opLevel: p.opLevel,
        whitelisted: p.whitelisted,
        banned: p.banned,
        banReason: p.banReason,
        lastSeen: p.lastSeen,
        playtimeSeconds: p.playtimeSeconds,
      })),
    });
  }));

  // Kick, ban, unban and give: real console commands on the running server, with the server's reply.
  app.post('/remote/servers/:id/players/action', ah(async (req, res) => {
    if (!guard(req, res)) return;
    const server = manager.getServer(String(req.params.id ?? ''));
    const body = (req.body ?? {}) as { action?: unknown; name?: unknown; reason?: unknown; item?: unknown; count?: unknown };
    const result = await manager.playerCommand(server.id, body);
    manager.logger.info('remote', `Phone ran player command "${result.command}" on "${server.name}".`);
    res.json({ ok: true, ...result });
  }));

  // Player inventory: read slots from the player NBT file, or edit them while the server is stopped.
  app.post('/remote/servers/:id/players/inventory', ah(async (req, res) => {
    if (!guard(req, res)) return;
    const server = manager.getServer(String(req.params.id ?? ''));
    const body = (req.body ?? {}) as { name?: unknown };
    res.json({ ok: true, ...(await manager.getPlayerInventory(server.id, body.name)) });
  }));

  app.post('/remote/servers/:id/players/inventory/edit', ah(async (req, res) => {
    if (!guard(req, res)) return;
    const server = manager.getServer(String(req.params.id ?? ''));
    const body = (req.body ?? {}) as { name?: unknown; index?: unknown; clear?: unknown; itemId?: unknown; count?: unknown };
    const result = await manager.editPlayerInventory(server.id, body.name, {
      index: body.index,
      clear: body.clear === true,
      itemId: body.itemId,
      count: body.count,
    });
    manager.logger.info('remote', `Phone edited the inventory of "${result.player}" on "${server.name}". Backup: ${result.backupDir}`);
    res.json({ ok: true, ...result });
  }));

  // Delete player data: needs confirm=true, and only works while the server is stopped.
  app.post('/remote/servers/:id/players/delete', ah(async (req, res) => {
    if (!guard(req, res)) return;
    const server = manager.getServer(String(req.params.id ?? ''));
    const body = (req.body ?? {}) as { name?: unknown; confirm?: unknown };
    const result = await manager.deletePlayerData(server.id, body.name, body.confirm === true);
    manager.logger.info('remote', `Phone deleted player data of "${result.player}" on "${server.name}". Backup: ${result.backupDir}`);
    res.json({ ok: true, ...result });
  }));

  // ------------------------------------------------------------------ Configuration
  app.post('/remote/servers/:id/config', ah(async (req, res) => {
    if (!guard(req, res)) return;
    const server = manager.getServer(String(req.params.id ?? ''));
    const view = await manager.getProperties(server.id);
    const defs = new Map(view.definitions.map((d) => [d.key, d] as const));
    const entries = CONFIG_KEYS.map((key) => ({
      key,
      label: defs.get(key)?.label ?? key,
      value: view.values[key] ?? '',
    }));
    res.json({ ok: true, eulaAccepted: view.eulaAccepted, entries });
  }));

  // ------------------------------------------------------------------ Mods & plugins
  app.post('/remote/servers/:id/content', ah(async (req, res) => {
    if (!guard(req, res)) return;
    const server = manager.getServer(String(req.params.id ?? ''));
    const kind = (req.body as { kind?: unknown })?.kind === 'plugins' ? 'plugins' : 'mods';
    const supported = kind === 'mods' ? isModdedType(server.type) : isPluginType(server.type);
    if (!supported) {
      res.json({ ok: true, supported: false, kind, items: [] });
      return;
    }
    const items = kind === 'mods' ? await manager.refreshMods(server.id) : await manager.refreshPlugins(server.id);
    res.json({
      ok: true,
      supported: true,
      kind,
      items: items.map((m) => ({
        fileName: m.fileName,
        name: m.name,
        version: m.version,
        enabled: m.enabled,
        sizeBytes: m.sizeBytes,
        description: m.description,
        compatible: m.compatible,
      })),
    });
  }));

  // ------------------------------------------------------------------ Backups
  app.post('/remote/servers/:id/backups', (req, res) => {
    if (!guard(req, res)) return;
    const server = manager.getServer(String(req.params.id ?? ''));
    const backups = manager.listBackups(server.id).map((b) => ({
      id: b.id,
      name: b.name,
      note: b.note,
      sizeBytes: b.sizeBytes,
      createdAt: b.createdAt,
      mcVersion: b.mcVersion,
    }));
    res.json({ ok: true, backups });
  });

  // ------------------------------------------------------------------ Schedules
  app.post('/remote/servers/:id/schedules', (req, res) => {
    if (!guard(req, res)) return;
    const server = manager.getServer(String(req.params.id ?? ''));
    const tasks = manager.scheduler.listTasks(server.id).map((t) => ({
      id: t.id,
      name: t.name,
      kind: t.kind,
      humanSchedule: t.humanSchedule,
      nextRunAt: t.nextRunAt,
      lastRunAt: t.lastRunAt,
      lastResult: t.lastResult,
      enabled: t.enabled,
    }));
    res.json({ ok: true, tasks, restartEveryHours: server.restartEveryHours });
  });

  // ------------------------------------------------------------------ Monitoring
  app.post('/remote/servers/:id/monitoring', (req, res) => {
    if (!guard(req, res)) return;
    const server = manager.getServer(String(req.params.id ?? ''));
    const rawRange = Number((req.body as { rangeMs?: unknown })?.rangeMs);
    const rangeMs = Number.isFinite(rawRange) ? Math.min(Math.max(Math.round(rawRange), 900_000), 86_400_000) : 3_600_000;
    const data = manager.getMonitoring(server.id, rangeMs);
    const runtime = manager.getRuntime(server.id);
    res.json({
      ok: true,
      latest: data.latest,
      history: data.history.slice(-12),
      runtime,
      restartCount: server.restartCount,
      crashCount: server.crashCount,
      rangeMs,
    });
  });

  // ------------------------------------------------------------------ Health
  app.post('/remote/servers/:id/health', ah(async (req, res) => {
    if (!guard(req, res)) return;
    const server = manager.getServer(String(req.params.id ?? ''));
    const checks = await manager.getHealth(server.id);
    res.json({ ok: true, checkedAt: new Date().toISOString(), checks });
  }));

  // ------------------------------------------------------------------ Files
  app.post('/remote/servers/:id/files', ah(async (req, res) => {
    if (!guard(req, res)) return;
    const server = manager.getServer(String(req.params.id ?? ''));
    const rel = typeof (req.body as { path?: unknown })?.path === 'string' ? String((req.body as { path?: unknown }).path) : '';
    const listing = await listDirectory(server.dir, rel);
    res.json({
      ok: true,
      path: listing.path,
      entries: listing.entries.slice(0, 80).map((e) => ({
        name: e.name,
        path: e.path,
        isDirectory: e.isDirectory,
        sizeBytes: e.sizeBytes,
        modifiedAt: e.modifiedAt,
      })),
    });
  }));

  // ------------------------------------------------------------------ Worlds
  app.post('/remote/servers/:id/worlds', ah(async (req, res) => {
    if (!guard(req, res)) return;
    const server = manager.getServer(String(req.params.id ?? ''));
    const worlds = await manager.listWorlds(server.id);
    res.json({
      ok: true,
      worlds: worlds.map((w) => ({ name: w.name, folder: w.folder, kind: w.kind, exists: w.exists, sizeBytes: w.sizeBytes, lastModified: w.lastModified })),
    });
  }));

  // ------------------------------------------------------------------ Network & sharing
  app.post('/remote/servers/:id/network', ah(async (req, res) => {
    if (!guard(req, res)) return;
    const server = manager.getServer(String(req.params.id ?? ''));
    const info = await manager.getNetworkInfo(server.id);
    res.json({
      ok: true,
      protocol: server.type === 'bedrock' ? 'UDP' : 'TCP',
      port: info.port,
      lan: info.lan,
      selectedAddress: info.selectedAddress,
      selectedInterface: info.selectedInterface,
      publicAddress: info.publicAddress,
      portAvailable: info.portAvailable,
      portMessage: info.portMessage,
    });
  }));

  // ------------------------------------------------------------------ External access
  app.post('/remote/servers/:id/external', ah(async (req, res) => {
    if (!guard(req, res)) return;
    const server = manager.getServer(String(req.params.id ?? ''));
    const view = await manager.externalAccess.getView(server.id);
    res.json({
      ok: true,
      statusLine: view.statusLine,
      connected: view.connected,
      address: view.address,
      lanAddress: view.lanAddress,
      addresses: view.addresses,
      method: view.config.method,
      customDomain: view.config.customDomain,
      tunnelProvider: view.config.tunnelProvider,
      publicIp: { ipv4: view.publicIp.ipv4, error: view.publicIp.error, checkedAt: view.publicIp.checkedAt },
      portForwarding: view.portForwarding,
      firewall: view.firewall,
      recommendation: { headline: view.recommendation.headline, detail: view.recommendation.detail },
    });
  }));

  // ------------------------------------------------------------------ Settings
  app.post('/remote/settings', (req, res) => {
    if (!guard(req, res)) return;
    const settings = manager.getSettings();
    const system = manager.getSystemInfo();
    const port = settings.remotePort || REMOTE_API_PORT;
    const lan = pickLanAddress(listLanInterfaces(port), settings.lanInterface);
    res.json({
      ok: true,
      appVersion: system.appVersion,
      platform: system.platform,
      osRelease: system.osRelease,
      cpuCount: system.cpuCount,
      totalMemoryMb: system.totalMemoryMb,
      dataDir: system.dataDir,
      theme: settings.theme,
      accent: settings.accentColor ?? 'copper',
      lanInterface: settings.lanInterface,
      remoteEnabled: settings.remoteEnabled,
      remoteIp: lan?.address ?? settings.remoteIp,
      remotePort: port,
      lastServerId: settings.lastServerId,
      defaultBackupDirectory: settings.defaultBackupDirectory,
      serverCount: manager.listServers().length,
    });
  });

  app.use((_req, res) => {
    sendError(res, 404, 'NOT_FOUND', 'That remote endpoint does not exist.');
  });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
      res.end();
      return;
    }
    if ((error as { type?: string }).type === 'entity.parse.failed') {
      sendError(res, 400, 'INVALID_INPUT', 'The request body is not valid JSON.');
      return;
    }
    if ((error as { type?: string }).type === 'entity.too.large') {
      sendError(res, 413, 'PAYLOAD_TOO_LARGE', 'The request body is too large.');
      return;
    }
    if (error instanceof NomaError) {
      const status = error.httpStatus >= 400 && error.httpStatus < 600 ? error.httpStatus : 500;
      const message = error.hint ? `${error.message} ${error.hint}` : error.message;
      sendError(res, status, error.code, message);
      return;
    }
    manager.logger.warn('remote', `Remote request failed: ${error instanceof Error ? error.message : String(error)}`);
    sendError(res, 500, 'INTERNAL', 'The remote request failed.');
  });

  const server = http.createServer(app);
  server.headersTimeout = 15_000;
  server.requestTimeout = 15_000;
  const port = options.port ?? REMOTE_API_PORT;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  const urlHost = host.includes(':') ? `[${host}]` : host;
  manager.logger.info('remote', `Remote API listening on http://${urlHost}:${actualPort} (phone app on the same Wi-Fi)`);

  return {
    server,
    host,
    port: actualPort,
    url: `http://${urlHost}:${actualPort}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}
