import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createHash, timingSafeEqual } from 'node:crypto';
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import {
  NomaError,
  SERVER_TYPES,
  err,
  errorMessage,
  formatBytes,
  generateId,
  toNomaError,
  validateMcVersion,
  validateServerType,
  type NomaEvent,
  type PlayerAction,
  type ServerCreateInput,
  type ServerUpdateInput,
} from '@noma/shared';
import { listVersions, resolveVersion } from '@noma/minecraft';
import { inspectJava } from '@noma/java';
import type { ServerManager } from '../server-manager';
import {
  EDITABLE_CONFIG_FILES,
  assertNotReserved,
  createFolder,
  deleteEntry,
  listDirectory,
  prepareUpload,
  readFileContent,
  renameEntry,
  resolveDownload,
  uploadLimitBytes,
  writeFileContent,
} from '../files';
import { getAppPaths } from '../paths';
import { boreDownloadManager } from '../connectivity/tunnel/bore-download-manager';
import * as remoteAccess from '../remote-access';
import { PASSCODE_LENGTH, REMOTE_API_PORT } from '../remote-access';
import { listLanInterfaces, pickLanAddress } from '../connectivity/local-net';
import type { ContentKind } from '@noma/minecraft';
import { DAEMON_API_REVISION } from '../daemon-version';

export interface ApiServerOptions {
  host?: string;
  port?: number;
  token: string;
  onShutdown?: () => void;
  requestsPerMinute?: number;
  authFailuresPerMinute?: number;
  /** When set, the API listens with HTTPS (used by remote agents). */
  tls?: { cert: string; key: string };
}

export interface ApiServerHandle {
  server: http.Server;
  host: string;
  port: number;
  url: string;
  close: () => Promise<void>;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function ah(fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler {
  return (req, res, next) => {
    fn(req, res).catch(next);
  };
}

function strParam(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

interface RateBucket {
  count: number;
  resetAt: number;
}

/** Creates the authenticated HTTP API used by the desktop app, the CLI, the agent and the web SaaS. */
export async function startApiServer(manager: ServerManager, options: ApiServerOptions): Promise<ApiServerHandle> {
  const host = options.host ?? '127.0.0.1';
  const token = options.token;
  if (typeof token !== 'string' || token.length < 16) {
    throw new NomaError('INVALID_INPUT', 'The API token must be at least 16 characters long.');
  }
  const tokenHash = sha256(token);
  const loopbackOnly = LOOPBACK_HOSTS.has(host);
  const requestsPerMinute = options.requestsPerMinute ?? 1200;
  const authFailuresPerMinute = options.authFailuresPerMinute ?? 20;
  const requestBuckets = new Map<string, RateBucket>();
  const failureBuckets = new Map<string, RateBucket>();
  const settings = { maxUploadBytes: () => uploadLimitBytes(manager.getSettings().maxUploadBytes) };

  const app = express();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    next();
  });

  // Basic protection against DNS rebinding for the local API.
  app.use((req, res, next) => {
    const hostHeader = (req.headers.host ?? '').toLowerCase();
    const hostname = hostHeader.startsWith('[') ? hostHeader.slice(0, hostHeader.indexOf(']') + 1) : hostHeader.split(':')[0] ?? '';
    if (loopbackOnly && hostname && !LOOPBACK_HOSTS.has(hostname)) {
      next(err.forbidden('Requests to the local API must use a loopback address.'));
      return;
    }
    next();
  });

  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'noma-server-manager', version: manager.appVersion, apiRevision: DAEMON_API_REVISION });
  });

  // ------------------------------------------------------------- authentication
  const clientIp = (req: Request) => req.socket.remoteAddress ?? 'unknown';

  app.use('/api', (req, res, next) => {
    if (req.path === '/health') {
      next();
      return;
    }
    const now = Date.now();
    const ip = clientIp(req);
    // General request rate limit.
    let bucket = requestBuckets.get(ip);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + 60_000 };
      requestBuckets.set(ip, bucket);
    }
    bucket.count++;
    if (bucket.count > requestsPerMinute) {
      res.setHeader('Retry-After', String(Math.ceil((bucket.resetAt - now) / 1000)));
      next(new NomaError('RATE_LIMITED', 'Too many requests. Slow down and try again in a minute.'));
      return;
    }
    const failure = failureBuckets.get(ip);
    if (failure && failure.resetAt > now && failure.count >= authFailuresPerMinute) {
      res.setHeader('Retry-After', String(Math.ceil((failure.resetAt - now) / 1000)));
      next(new NomaError('RATE_LIMITED', 'Too many failed sign-in attempts. Try again in a minute.'));
      return;
    }
    const header = req.headers.authorization;
    const provided = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const ok = provided.length > 0 && timingSafeEqual(sha256(provided), tokenHash);
    if (!ok) {
      let fb = failureBuckets.get(ip);
      if (!fb || fb.resetAt <= now) {
        fb = { count: 0, resetAt: now + 60_000 };
        failureBuckets.set(ip, fb);
      }
      fb.count++;
      next(new NomaError('UNAUTHORIZED', 'Authentication is required. Provide a valid Bearer token.'));
      return;
    }
    next();
  });

  // Clean up rate-limit buckets now and then.
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of requestBuckets) if (v.resetAt <= now) requestBuckets.delete(k);
    for (const [k, v] of failureBuckets) if (v.resetAt <= now) failureBuckets.delete(k);
  }, 60_000);
  cleanupTimer.unref?.();

  // ------------------------------------------------------------- system & metadata
  app.get('/api/system', (_req, res) => {
    res.json(manager.getSystemInfo());
  });

  app.get('/api/java', ah(async (_req, res) => {
    res.json({ runtimes: await manager.detectJava(), system: manager.getSystemInfo() });
  }));

  app.post('/api/java/validate', ah(async (req, res) => {
    const runtime = await inspectJava(String((req.body as { path?: string })?.path ?? ''));
    res.json({ runtime });
  }));

  app.post('/api/java/install', ah(async (req, res) => {
    const major = Number((req.body as { major?: unknown })?.major);
    const result = await manager.installJavaRuntime(major);
    res.json(result);
  }));

  app.get('/api/versions/:type', ah(async (req, res) => {
    const type = validateServerType(strParam(req.params.type));
    const versions = await listVersions(type, manager.providerContext);
    res.json({ type, versions });
  }));

  app.get('/api/versions/:type/:version/resolve', ah(async (req, res) => {
    const type = validateServerType(strParam(req.params.type));
    const version = validateMcVersion(strParam(req.params.version));
    const resolved = await resolveVersion(type, version, manager.providerContext);
    res.json(resolved);
  }));

  // ------------------------------------------------------------- settings & discord
  app.get('/api/settings', (_req, res) => {
    const settings = manager.getSettings();
    const port = settings.remotePort || REMOTE_API_PORT;
    const lan = pickLanAddress(listLanInterfaces(port), settings.lanInterface);
    res.json({ ...settings, remoteIp: lan?.address ?? settings.remoteIp, remotePort: port });
  });

  app.patch('/api/settings', ah(async (req, res) => {
    const updated = manager.updateSettings((req.body ?? {}) as Record<string, unknown>);
    res.json(updated);
  }));

  app.get('/api/discord', (_req, res) => {
    res.json(manager.getDiscordSettings());
  });

  app.put('/api/discord', ah(async (req, res) => {
    const body = (req.body ?? {}) as { url?: unknown };
    res.json(manager.setDiscordWebhook(body.url ?? null));
  }));

  app.post('/api/discord/test', ah(async (_req, res) => {
    res.json(await manager.testDiscordWebhook());
  }));

  // ------------------------------------------------------------- presets & modpacks
  app.get('/api/presets', (_req, res) => {
    res.json({ presets: manager.listPresets() });
  });

  app.get('/api/modpacks/search', ah(async (req, res) => {
    const q = strParam(req.query.q);
    res.json({ results: await manager.searchModpacks(q) });
  }));

  app.get('/api/modpacks/:projectId/versions', ah(async (req, res) => {
    res.json({ versions: await manager.getModpackVersions(strParam(req.params.projectId)) });
  }));

  app.post('/api/uninstall', ah(async (req, res) => {
    const body = (req.body ?? {}) as { removeAllData?: boolean };
    res.json(await manager.prepareUninstall(Boolean(body.removeAllData)));
  }));

  app.get('/api/servers/:id/crash-analysis', ah(async (req, res) => {
    res.json(await manager.getCrashAnalysis(strParam(req.params.id)));
  }));

  // ------------------------------------------------------------- servers
  app.get('/api/servers', (_req, res) => {
    res.json({ servers: manager.listServerSummaries() });
  });

  app.post('/api/servers', ah(async (req, res) => {
    const server = await manager.createServer((req.body ?? {}) as ServerCreateInput);
    res.status(201).json({ server, runtime: manager.getRuntime(server.id) });
  }));

  app.post('/api/import/inspect', ah(async (req, res) => {
    const body = (req.body ?? {}) as { path?: unknown };
    res.json(await manager.inspectImport(String(body.path ?? '')));
  }));

  app.post('/api/import', ah(async (req, res) => {
    const server = await manager.importServer((req.body ?? {}) as never);
    res.status(201).json({ server, runtime: manager.getRuntime(server.id) });
  }));

  app.post('/api/servers/from-preset', ah(async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const server = await manager.createServerFromPreset(String(body.presetId ?? ''), {
      name: String(body.name ?? ''),
      mcVersion: String(body.mcVersion ?? ''),
      dir: typeof body.dir === 'string' ? body.dir : undefined,
      javaPath: typeof body.javaPath === 'string' ? body.javaPath : undefined,
      memoryMb: typeof body.memoryMb === 'number' ? body.memoryMb : undefined,
      port: typeof body.port === 'number' ? body.port : undefined,
      eulaAccepted: body.eulaAccepted === true,
    });
    res.status(201).json({ server, runtime: manager.getRuntime(server.id) });
  }));

  app.post('/api/servers/:id/modpacks/install', ah(async (req, res) => {
    const body = (req.body ?? {}) as { downloadUrl?: unknown; sha512?: unknown };
    const result = await manager.installModpack(strParam(req.params.id), String(body.downloadUrl ?? ''), typeof body.sha512 === 'string' ? body.sha512 : null);
    res.json(result);
  }));

  app.post('/api/servers/:id/export', ah(async (req, res) => {
    const body = (req.body ?? {}) as { destPath?: unknown };
    const result = await manager.exportServer(strParam(req.params.id), String(body.destPath ?? ''));
    res.json(result);
  }));

  app.post('/api/import-package', ah(async (req, res) => {
    const body = (req.body ?? {}) as { filePath?: unknown; name?: unknown };
    const server = await manager.importServerPackage(String(body.filePath ?? ''), typeof body.name === 'string' ? body.name : undefined);
    res.status(201).json({ server, runtime: manager.getRuntime(server.id) });
  }));

  app.get('/api/servers/:id', ah(async (req, res) => {
    const server = manager.getServer(strParam(req.params.id));
    res.json({ server, runtime: manager.getRuntime(server.id) });
  }));

  app.patch('/api/servers/:id', ah(async (req, res) => {
    const server = await manager.updateServer(strParam(req.params.id), (req.body ?? {}) as ServerUpdateInput);
    res.json({ server, runtime: manager.getRuntime(server.id) });
  }));

  app.delete('/api/servers/:id', ah(async (req, res) => {
    const result = manager.deleteServer(strParam(req.params.id), {
      confirm: req.query.confirm === 'true' || (req.body as { confirm?: boolean })?.confirm === true,
      deleteFiles: req.query.deleteFiles === 'true' || (req.body as { deleteFiles?: boolean })?.deleteFiles === true,
    });
    res.json(result);
  }));

  app.post('/api/servers/:id/install', ah(async (req, res) => {
    const server = await manager.installServer(strParam(req.params.id));
    res.json({ server, runtime: manager.getRuntime(server.id) });
  }));

  app.post('/api/servers/:id/start', ah(async (req, res) => {
    res.json({ runtime: await manager.startServer(strParam(req.params.id)) });
  }));

  app.post('/api/servers/:id/stop', ah(async (req, res) => {
    const force = (req.body as { force?: boolean })?.force === true;
    res.json({ runtime: await manager.stopServer(strParam(req.params.id), { force }) });
  }));

  app.post('/api/servers/:id/force-stop', ah(async (req, res) => {
    res.json({ runtime: await manager.stopServer(strParam(req.params.id), { force: true }) });
  }));

  app.post('/api/servers/:id/restart', ah(async (req, res) => {
    res.json({ runtime: await manager.restartServer(strParam(req.params.id)) });
  }));

  app.get('/api/servers/:id/status', ah(async (req, res) => {
    const server = manager.getServer(strParam(req.params.id));
    res.json({ server, runtime: manager.getRuntime(server.id) });
  }));

  app.post('/api/servers/:id/commands', ah(async (req, res) => {
    const body = (req.body ?? {}) as { command?: unknown };
    res.json(await manager.sendCommand(strParam(req.params.id), body.command));
  }));

  app.get('/api/servers/:id/console', ah(async (req, res) => {
    const after = req.query.after !== undefined && req.query.after !== '' ? Number(req.query.after) : undefined;
    const limit = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
    res.json(manager.getConsole(strParam(req.params.id), { after, limit }));
  }));

  app.delete('/api/servers/:id/console', ah(async (req, res) => {
    res.json(manager.clearConsoleDisplay(strParam(req.params.id)));
  }));

  // ------------------------------------------------------------- players
  app.get('/api/servers/:id/players', ah(async (req, res) => {
    const players = await manager.listPlayers(strParam(req.params.id));
    res.json({ players, online: manager.getRuntime(strParam(req.params.id)).playersOnline });
  }));

  // Kick, ban, unban and give: real console commands with the server's reply.
  app.post('/api/servers/:id/players/command', ah(async (req, res) => {
    const id = strParam(req.params.id);
    const body = (req.body ?? {}) as { action?: unknown; name?: unknown; reason?: unknown; item?: unknown; count?: unknown };
    res.json(await manager.playerCommand(id, body));
  }));

  app.get('/api/servers/:id/players/:name/inventory', ah(async (req, res) => {
    res.json(await manager.getPlayerInventory(strParam(req.params.id), strParam(req.params.name)));
  }));

  app.post('/api/servers/:id/players/:name/inventory', ah(async (req, res) => {
    const body = (req.body ?? {}) as { index?: unknown; clear?: unknown; itemId?: unknown; count?: unknown };
    res.json(
      await manager.editPlayerInventory(strParam(req.params.id), strParam(req.params.name), {
        index: body.index,
        clear: body.clear === true,
        itemId: body.itemId,
        count: body.count,
      }),
    );
  }));

  app.post('/api/servers/:id/players/:name/delete', ah(async (req, res) => {
    const body = (req.body ?? {}) as { confirm?: unknown };
    res.json(await manager.deletePlayerData(strParam(req.params.id), strParam(req.params.name), body.confirm === true));
  }));

  app.post('/api/servers/:id/players/:action', ah(async (req, res) => {
    const action = strParam(req.params.action) as PlayerAction;
    const body = (req.body ?? {}) as { name?: unknown; reason?: unknown; destination?: unknown };
    const result = await manager.playerAction(strParam(req.params.id), action, body.name, {
      reason: typeof body.reason === 'string' ? body.reason : undefined,
      destination: typeof body.destination === 'string' ? body.destination : undefined,
    });
    res.json(result);
  }));

  // ------------------------------------------------------------- configuration
  app.get('/api/servers/:id/config/properties', ah(async (req, res) => {
    res.json(await manager.getProperties(strParam(req.params.id)));
  }));

  app.put('/api/servers/:id/config/properties', ah(async (req, res) => {
    const body = (req.body ?? {}) as { changes?: Record<string, unknown> };
    res.json(await manager.updateProperties(strParam(req.params.id), body.changes ?? {}));
  }));

  app.get('/api/servers/:id/config/file', ah(async (req, res) => {
    res.json(await manager.getConfigFile(strParam(req.params.id), strParam(req.query.file)));
  }));

  app.put('/api/servers/:id/config/file', ah(async (req, res) => {
    const body = (req.body ?? {}) as { file?: unknown; content?: unknown };
    res.json(await manager.saveConfigFile(strParam(req.params.id), String(body.file ?? ''), String(body.content ?? '')));
  }));

  app.post('/api/servers/:id/eula', ah(async (req, res) => {
    const body = (req.body ?? {}) as { accepted?: unknown };
    const server = await manager.setEula(strParam(req.params.id), body.accepted === true);
    res.json({ server });
  }));

  // ------------------------------------------------------------- backups
  app.get('/api/servers/:id/backups', ah(async (req, res) => {
    res.json({ backups: manager.listBackups(strParam(req.params.id)) });
  }));

  app.post('/api/servers/:id/backups', ah(async (req, res) => {
    const body = (req.body ?? {}) as { name?: unknown; note?: unknown };
    const backup = await manager.createBackup(strParam(req.params.id), {
      name: typeof body.name === 'string' ? body.name : undefined,
      note: typeof body.note === 'string' ? body.note : undefined,
    });
    res.status(201).json({ backup });
  }));

  app.post('/api/servers/:id/backups/:backupId/restore', ah(async (req, res) => {
    const body = (req.body ?? {}) as { confirm?: unknown };
    const result = await manager.restoreBackup(strParam(req.params.id), strParam(req.params.backupId), { confirm: body.confirm === true });
    res.json(result);
  }));

  app.delete('/api/servers/:id/backups/:backupId', ah(async (req, res) => {
    res.json(await manager.deleteBackup(strParam(req.params.id), strParam(req.params.backupId)));
  }));

  app.get('/api/servers/:id/backups/:backupId/download', ah(async (req, res) => {
    const backup = manager.getBackupForDownload(strParam(req.params.id), strParam(req.params.backupId));
    const st = await fs.stat(backup.filePath).catch(() => null);
    if (!st?.isFile()) throw new NomaError('NOT_FOUND', 'The backup file is missing from the backup folder.');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Length', String(st.size));
    res.setHeader('Content-Disposition', `attachment; filename="${backup.fileName.replace(/[^\w.-]/g, '_')}"`);
    await pipeline(createReadStream(backup.filePath), res);
  }));

  // ------------------------------------------------------------- schedules
  app.get('/api/servers/:id/schedules', ah(async (req, res) => {
    const server = manager.getServer(strParam(req.params.id));
    res.json({ tasks: manager.scheduler.listTasks(server.id) });
  }));

  app.post('/api/servers/:id/schedules', ah(async (req, res) => {
    const server = manager.getServer(strParam(req.params.id));
    const task = manager.scheduler.createTask(server.id, req.body as never);
    res.status(201).json({ task });
  }));

  app.patch('/api/schedules/:taskId', ah(async (req, res) => {
    const task = manager.scheduler.updateTask(strParam(req.params.taskId), req.body as never);
    res.json({ task });
  }));

  app.delete('/api/schedules/:taskId', ah(async (req, res) => {
    manager.scheduler.deleteTask(strParam(req.params.taskId));
    res.json({ deleted: true });
  }));

  app.post('/api/schedules/:taskId/run', ah(async (req, res) => {
    res.json(await manager.scheduler.executeTask(strParam(req.params.taskId), true));
  }));

  // ------------------------------------------------------------- monitoring, health, network
  app.get('/api/servers/:id/monitoring', ah(async (req, res) => {
    const range = parseRange(strParam(req.query.range));
    const data = manager.getMonitoring(strParam(req.params.id), range);
    const hostNet = readHostNet();
    res.json({ ...data, network: hostNet, rangeMs: range });
  }));

  app.get('/api/servers/:id/health', ah(async (req, res) => {
    res.json({ checks: await manager.getHealth(strParam(req.params.id)), checkedAt: new Date().toISOString() });
  }));

  app.get('/api/servers/:id/diagnostics', ah(async (req, res) => {
    res.json(await manager.runDiagnostics(strParam(req.params.id)));
  }));

  app.get('/api/servers/:id/network', ah(async (req, res) => {
    res.json(await manager.getNetworkInfo(strParam(req.params.id)));
  }));

  // ------------------------------------------------------------- remote control (passcode-based access from phone on same LAN)
  /** GET /api/servers/:id/remote/status - check remote + passcode state for a server */
  app.get('/api/servers/:id/remote/status', ah(async (req, res) => {
    const serverId = strParam(req.params.id);
    const server = manager.getServer(serverId);
    const passcodeRecord = remoteAccess.getPasscodeRecord(serverId);
    const locked = remoteAccess.isServerLocked(serverId);
    const lockoutRemaining = remoteAccess.getLockoutRemaining(serverId);
    res.json({
      remoteEnabled: true,
      passcodeSet: passcodeRecord !== null && passcodeRecord !== undefined,
      passcodeEnabled: passcodeRecord !== null && !remoteAccess.DEFAULT_PASSCODE_HASH.includes(passcodeRecord?.passcodeHash ?? ''),
      locked,
      lockoutRemaining,
    });
  }));

  /** POST /api/servers/:id/remote/passcode - set a new passcode for a server */
  app.post('/api/servers/:id/remote/passcode', ah(async (req, res) => {
    const serverId = strParam(req.params.id);
    const body = (req.body ?? {}) as { passcode?: unknown };
    const passcode = strParam(body.passcode);
    if (!passcode || passcode.length !== PASSCODE_LENGTH || !/^[0-9]+$/.test(passcode)) {
      throw new NomaError('INVALID_INPUT', `Passcode must be exactly ${PASSCODE_LENGTH} digits.`);
    }
    // Check lockout
    if (remoteAccess.isServerLocked(serverId)) {
      const remaining = remoteAccess.getLockoutRemaining(serverId);
      throw new NomaError('LOCKED', `Too many failed attempts. Try again in ${Math.ceil(remaining / 1000)} seconds.`, { hint: `Wait ${remaining} more seconds before trying again.` });
    }
    remoteAccess.setPasscode(serverId, passcode);
    res.json({ ok: true, passcodeLength: passcode.length });
  }));

  /** POST /api/servers/:id/remote/verify - verify a passcode for a server */
  app.post('/api/servers/:id/remote/verify', ah(async (req, res) => {
    const serverId = strParam(req.params.id);
    const body = (req.body ?? {}) as { passcode?: unknown };
    const passcode = strParam(body.passcode);
    const passcodeRecord = remoteAccess.getPasscodeRecord(serverId);
    if (!passcodeRecord) {
      throw new NomaError('NOT_FOUND', 'No passcode is set for this server. Enable remote access and set a passcode first.');
    }
    if (remoteAccess.isServerLocked(serverId)) {
      const remaining = remoteAccess.getLockoutRemaining(serverId);
      throw new NomaError('LOCKED', `Too many failed attempts. Try again in ${Math.ceil(remaining / 1000)} seconds.`, { hint: `Wait ${remaining} more seconds before trying again.` });
    }
    const valid = remoteAccess.verifyPasscode(passcode, passcodeRecord.passcodeHash);
    if (!valid) {
      remoteAccess.recordFailedAttempt(serverId);
      const locked = remoteAccess.isServerLocked(serverId);
      throw new NomaError('INVALID_INPUT', 'Invalid passcode.', { hint: locked ? 'You are locked out for 5 minutes. Try again after the lockout.' : undefined });
    }
    // Reset failure count on success
    remoteAccess.resetPasscodeState(serverId);
    res.json({ ok: true, remoteEnabled: true });
  }));

  /** GET /api/servers/:id/remote/lockout - check lockout status */
  app.get('/api/servers/:id/remote/lockout', ah(async (req, res) => {
    const serverId = strParam(req.params.id);
    const locked = remoteAccess.isServerLocked(serverId);
    const remaining = remoteAccess.getLockoutRemaining(serverId);
    res.json({ locked, remaining });
  }));

  // ------------------------------------------------------------- remote control (passcode-based access from phone on same LAN)
  /** Helper: get whether remote is enabled for a server */
  function isRemoteEnabled(serverId: string): boolean {
    const server = manager.getServer(serverId);
    return true;
  }

  /** GET /api/servers/:id/remote/status - check remote + passcode state for a server */
  app.get('/api/servers/:id/remote/status', ah(async (req, res) => {
    const serverId = strParam(req.params.id);
    const passcodeRecord = remoteAccess.getPasscodeRecord(serverId);
    const locked = remoteAccess.isServerLocked(serverId);
    const lockoutRemaining = remoteAccess.getLockoutRemaining(serverId);
    res.json({
      remoteEnabled: isRemoteEnabled(serverId),
      passcodeSet: passcodeRecord !== null && passcodeRecord !== undefined,
      passcodeEnabled: passcodeRecord !== null && passcodeRecord.passcodeHash !== remoteAccess.DEFAULT_PASSCODE_HASH,
      locked,
      lockoutRemaining,
    });
  }));

  /** POST /api/servers/:id/remote/passcode - set a new passcode for a server */
  app.post('/api/servers/:id/remote/passcode', ah(async (req, res) => {
    const serverId = strParam(req.params.id);
    const body = (req.body ?? {}) as { passcode?: unknown };
    const passcode = strParam(body.passcode);
    if (!passcode || passcode.length !== PASSCODE_LENGTH || !/^[0-9]+$/.test(passcode)) {
      throw new NomaError('INVALID_INPUT', `Passcode must be exactly ${PASSCODE_LENGTH} digits.`);
    }
    // Check lockout
    if (remoteAccess.isServerLocked(serverId)) {
      const remaining = remoteAccess.getLockoutRemaining(serverId);
      throw new NomaError('LOCKED', `Too many failed attempts. Try again in ${Math.ceil(remaining / 1000)} seconds.`, { hint: `Wait ${remaining} more seconds before trying again.` });
    }
    remoteAccess.setPasscode(serverId, passcode);
    res.json({ ok: true, passcodeLength: passcode.length });
  }));

  /** POST /api/servers/:id/remote/verify - verify a passcode for a server */
  app.post('/api/servers/:id/remote/verify', ah(async (req, res) => {
    const serverId = strParam(req.params.id);
    const body = (req.body ?? {}) as { passcode?: unknown };
    const passcode = strParam(body.passcode);
    const passcodeRecord = remoteAccess.getPasscodeRecord(serverId);
    if (!passcodeRecord) {
      throw new NomaError('NOT_FOUND', 'No passcode is set for this server. Enable remote access and set a passcode first.');
    }
    if (remoteAccess.isServerLocked(serverId)) {
      const remaining = remoteAccess.getLockoutRemaining(serverId);
      throw new NomaError('LOCKED', `Too many failed attempts. Try again in ${Math.ceil(remaining / 1000)} seconds.`, { hint: `Wait ${remaining} more seconds before trying again.` });
    }
    const valid = remoteAccess.verifyPasscode(passcode, passcodeRecord.passcodeHash);
    if (!valid) {
      remoteAccess.recordFailedAttempt(serverId);
      const locked = remoteAccess.isServerLocked(serverId);
      throw new NomaError('INVALID_INPUT', 'Invalid passcode.', { hint: locked ? 'You are locked out for 5 minutes. Try again after the lockout.' : undefined });
    }
    // Reset failure count on success
    remoteAccess.resetPasscodeState(serverId);
    res.json({ ok: true, remoteEnabled: true });
  }));

  /** GET /api/servers/:id/remote/lockout - check lockout status */
  app.get('/api/servers/:id/remote/lockout', ah(async (req, res) => {
    const serverId = strParam(req.params.id);
    const locked = remoteAccess.isServerLocked(serverId);
    const remaining = remoteAccess.getLockoutRemaining(serverId);
    res.json({ locked, remaining });
  }));

  // ------------------------------------------------------------- external access
  // Views never contain tunnel secrets. Tokens are write-only (generated by the daemon, stored encrypted).
  app.get('/api/external-access/providers', (_req, res) => {
    res.json({ providers: manager.externalAccess.providerList() });
  });

  app.get('/api/servers/:id/external-access', ah(async (req, res) => {
    res.json(await manager.externalAccess.getView(strParam(req.params.id)));
  }));

  app.patch('/api/servers/:id/external-access', ah(async (req, res) => {
    res.json(await manager.externalAccess.updateConfig(strParam(req.params.id), (req.body ?? {}) as Record<string, unknown>));
  }));

  app.post('/api/servers/:id/external-access/public-ip', ah(async (req, res) => {
    manager.getServer(strParam(req.params.id));
    await manager.externalAccess.refreshPublicIp();
    res.json(await manager.externalAccess.getView(strParam(req.params.id)));
  }));

  app.post('/api/servers/:id/external-access/test', ah(async (req, res) => {
    res.json(await manager.externalAccess.testExternalAccess(strParam(req.params.id)));
  }));

  // If the Bore client cannot run (missing, locked or blocked), mark the download as failed so
  // the page offers a clear failed state and a fresh download instead of a false "ready".
  const connectWithBoreState = async <T,>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (/Bore client/i.test(message)) boreDownloadManager.markFailed(message);
      throw e;
    }
  };

  app.post('/api/servers/:id/external-access/connect', ah(async (req, res) => {
    res.json(await connectWithBoreState(() => manager.externalAccess.connectTunnel(strParam(req.params.id))));
  }));

  app.post('/api/servers/:id/external-access/disconnect', ah(async (req, res) => {
    res.json(await manager.externalAccess.disconnectTunnel(strParam(req.params.id)));
  }));

  app.post('/api/servers/:id/external-access/reconnect', ah(async (req, res) => {
    res.json(await connectWithBoreState(() => manager.externalAccess.reconnectTunnel(strParam(req.params.id))));
  }));

  app.post('/api/servers/:id/external-access/rotate', ah(async (req, res) => {
    res.json(await manager.externalAccess.rotateTunnelCredentials(strParam(req.params.id)));
  }));

  app.post('/api/servers/:id/external-access/firewall/check', ah(async (req, res) => {
    const id = strParam(req.params.id);
    const server = manager.getServer(id);
    await manager.externalAccess.getFirewall(server.port, true);
    res.json(await manager.externalAccess.getView(id));
  }));

  app.post('/api/servers/:id/external-access/firewall/rule', ah(async (req, res) => {
    const body = (req.body ?? {}) as { confirm?: unknown };
    res.json(await manager.externalAccess.createFirewallRule(strParam(req.params.id), body.confirm === true));
  }));

  app.get('/api/servers/:id/external-access/bore-download/status', ah(async (req, res) => {
    const status = boreDownloadManager.getStatus();
    res.json({ state: status.state, progress: status.progress, error: status.error, info: status.info ?? null });
  }));

  app.post('/api/servers/:id/external-access/bore-download/download', ah(async (req, res) => {
    const status = await boreDownloadManager.download();
    res.json({ state: status.state, progress: status.progress, error: status.error, info: status.info ?? null });
  }));

  app.post('/api/servers/:id/external-access/bore-download/remove', ah(async (req, res) => {
    await boreDownloadManager.remove();
    res.json({ ok: true });
  }));

  app.get('/api/servers/:id/crash-report', ah(async (req, res) => {
    res.json({ report: await manager.getCrashReport(strParam(req.params.id)) });
  }));

  app.get('/api/servers/:id/latest-log', ah(async (req, res) => {
    res.json({ log: await manager.getLatestLog(strParam(req.params.id)) });
  }));

  // ------------------------------------------------------------- worlds
  app.get('/api/servers/:id/worlds', ah(async (req, res) => {
    res.json({ worlds: await manager.listWorlds(strParam(req.params.id)) });
  }));

  app.post('/api/servers/:id/worlds/:folder/rename', ah(async (req, res) => {
    const body = (req.body ?? {}) as { newName?: unknown };
    const worlds = await manager.renameWorld(strParam(req.params.id), strParam(req.params.folder), String(body.newName ?? ''));
    res.json({ worlds });
  }));

  app.delete('/api/servers/:id/worlds/:folder', ah(async (req, res) => {
    const worlds = await manager.deleteWorld(strParam(req.params.id), strParam(req.params.folder), {
      confirm: req.query.confirm === 'true' || (req.body as { confirm?: boolean })?.confirm === true,
    });
    res.json({ worlds });
  }));

  app.post('/api/servers/:id/worlds/:folder/replace', ah(async (req, res) => {
    const server = manager.getServer(strParam(req.params.id));
    const tmpDir = path.join(manager.paths.dataDir, 'tmp');
    await fs.mkdir(tmpDir, { recursive: true });
    const tmpFile = path.join(tmpDir, `world-replace-${generateId()}.zip`);
    const limit = Math.min(Math.max(manager.getSettings().maxUploadBytes, 512 * 1024 * 1024), 4 * 1024 * 1024 * 1024);
    try {
      await receiveToFile(req, tmpFile, limit, 'world archive');
      const worlds = await manager.replaceWorld(server.id, strParam(req.params.folder), tmpFile);
      res.json({ worlds });
    } finally {
      await fs.rm(tmpFile, { force: true }).catch(() => undefined);
    }
  }));

  // ------------------------------------------------------------- logs & notifications & activity
  app.get('/api/notifications', (req, res) => {
    const limit = Number(strParam(req.query.limit)) || 50;
    res.json({ notifications: manager.listNotifications(limit) });
  });

  app.post('/api/notifications/read', (req, res) => {
    const body = (req.body ?? {}) as { ids?: unknown };
    const ids = Array.isArray(body.ids) ? body.ids.filter((i): i is string => typeof i === 'string') : undefined;
    manager.markNotificationsRead(ids);
    res.json({ ok: true });
  });

  app.delete('/api/notifications', (_req, res) => {
    manager.clearNotifications();
    res.json({ ok: true });
  });

  app.get('/api/activity', (req, res) => {
    const limit = Number(strParam(req.query.limit)) || 100;
    const serverId = strParam(req.query.serverId) || undefined;
    res.json({ activity: manager.listActivity(limit, serverId) });
  });

  // ------------------------------------------------------------- profiles
  app.get('/api/profiles', (_req, res) => {
    res.json({ profiles: manager.listProfiles() });
  });

  app.post('/api/profiles', ah(async (req, res) => {
    const profile = manager.createProfile((req.body ?? {}) as never);
    res.status(201).json({ profile });
  }));

  app.patch('/api/profiles/:id', ah(async (req, res) => {
    const profile = manager.updateProfile(strParam(req.params.id), (req.body ?? {}) as never);
    res.json({ profile });
  }));

  app.delete('/api/profiles/:id', ah(async (req, res) => {
    manager.deleteProfile(strParam(req.params.id));
    res.json({ deleted: true });
  }));

  app.post('/api/profiles/:id/duplicate', ah(async (req, res) => {
    const profile = manager.duplicateProfile(strParam(req.params.id));
    res.status(201).json({ profile });
  }));

  app.post('/api/servers/:id/apply-profile', ah(async (req, res) => {
    const body = (req.body ?? {}) as { profileId?: unknown };
    const server = await manager.applyProfile(strParam(req.params.id), String(body.profileId ?? ''));
    res.json({ server, runtime: manager.getRuntime(server.id) });
  }));

  // ------------------------------------------------------------- updates
  app.get('/api/servers/:id/updates', ah(async (req, res) => {
    res.json(await manager.checkUpdates(strParam(req.params.id)));
  }));

  app.post('/api/servers/:id/updates/apply', ah(async (req, res) => {
    const body = (req.body ?? {}) as { kind?: unknown; id?: unknown };
    const kind = String(body.kind ?? '');
    if (!['server', 'mc', 'mod', 'plugin'].includes(kind)) throw err.invalid('Choose an update to apply.');
    res.json(await manager.applyUpdate(strParam(req.params.id), kind as never, String(body.id ?? '')));
  }));

  // ------------------------------------------------------------- mods & plugins
  async function contentList(serverId: string, kind: ContentKind): Promise<unknown> {
    if (kind === 'mod') return { items: await manager.refreshMods(serverId) };
    return { items: await manager.refreshPlugins(serverId) };
  }
  const contentKind = (param: string): ContentKind => {
    if (param === 'mods') return 'mod';
    if (param === 'plugins') return 'plugin';
    throw err.notFound('Page');
  };

  app.get('/api/servers/:id/mods', ah(async (req, res) => {
    res.json(await contentList(strParam(req.params.id), 'mod'));
  }));

  app.get('/api/servers/:id/plugins', ah(async (req, res) => {
    res.json(await contentList(strParam(req.params.id), 'plugin'));
  }));

  app.get('/api/servers/:id/mods/updates', ah(async (req, res) => {
    res.json({ updates: await manager.content.checkUpdates(strParam(req.params.id), 'mod') });
  }));

  app.get('/api/servers/:id/plugins/updates', ah(async (req, res) => {
    res.json({ updates: await manager.content.checkUpdates(strParam(req.params.id), 'plugin') });
  }));

  app.get('/api/servers/:id/mods/search', ah(async (req, res) => {
    res.json({ results: await manager.content.search(strParam(req.params.id), 'mod', strParam(req.query.q)) });
  }));

  app.get('/api/servers/:id/plugins/search', ah(async (req, res) => {
    res.json({ results: await manager.content.search(strParam(req.params.id), 'plugin', strParam(req.query.q)) });
  }));

  app.get('/api/servers/:id/mods/projects/:projectId/versions', ah(async (req, res) => {
    res.json({ versions: await manager.content.versions(strParam(req.params.id), 'mod', strParam(req.params.projectId)) });
  }));

  app.get('/api/servers/:id/plugins/projects/:projectId/versions', ah(async (req, res) => {
    res.json({ versions: await manager.content.versions(strParam(req.params.id), 'plugin', strParam(req.params.projectId)) });
  }));

  for (const [segment, kind] of [['mods', 'mod'], ['plugins', 'plugin']] as Array<[string, ContentKind]>) {
    app.post(`/api/servers/:id/${segment}/install`, ah(async (req, res) => {
      const body = (req.body ?? {}) as { versionId?: unknown };
      res.status(201).json(await manager.content.install(strParam(req.params.id), kind, String(body.versionId ?? '')));
    }));
    app.post(`/api/servers/:id/${segment}/toggle`, ah(async (req, res) => {
      const body = (req.body ?? {}) as { fileName?: unknown; enabled?: unknown };
      res.json(await manager.content.setEnabled(strParam(req.params.id), kind, String(body.fileName ?? ''), body.enabled === true));
    }));
    app.post(`/api/servers/:id/${segment}/remove`, ah(async (req, res) => {
      const body = (req.body ?? {}) as { fileName?: unknown };
      res.json(await manager.content.remove(strParam(req.params.id), kind, String(body.fileName ?? '')));
    }));
  }

  // ------------------------------------------------------------- files
  app.get('/api/servers/:id/files', ah(async (req, res) => {
    const server = manager.getServer(strParam(req.params.id));
    res.json(await listDirectory(server.dir, strParam(req.query.path)));
  }));

  app.get('/api/servers/:id/files/content', ah(async (req, res) => {
    const server = manager.getServer(strParam(req.params.id));
    res.json(await readFileContent(server.dir, strParam(req.query.path)));
  }));

  app.put('/api/servers/:id/files/content', ah(async (req, res) => {
    const server = manager.getServer(strParam(req.params.id));
    const body = (req.body ?? {}) as { path?: unknown; content?: unknown };
    res.json(await writeFileContent(server.dir, String(body.path ?? ''), String(body.content ?? '')));
  }));

  app.post('/api/servers/:id/files/folder', ah(async (req, res) => {
    const server = manager.getServer(strParam(req.params.id));
    const body = (req.body ?? {}) as { path?: unknown; name?: unknown };
    res.status(201).json(await createFolder(server.dir, String(body.path ?? ''), String(body.name ?? '')));
  }));

  app.post('/api/servers/:id/files/rename', ah(async (req, res) => {
    const server = manager.getServer(strParam(req.params.id));
    const body = (req.body ?? {}) as { path?: unknown; newName?: unknown };
    res.json(await renameEntry(server.dir, String(body.path ?? ''), String(body.newName ?? '')));
  }));

  app.delete('/api/servers/:id/files', ah(async (req, res) => {
    const server = manager.getServer(strParam(req.params.id));
    const rel = strParam(req.query.path);
    const confirm = req.query.confirm === 'true' || (req.body as { confirm?: boolean })?.confirm === true;
    assertNotReserved(rel);
    if (confirm !== true) throw err.invalid('Deleting files or folders needs confirmation.');
    await deleteEntry(server.dir, rel);
    res.json({ deleted: true });
  }));

  app.post('/api/servers/:id/files/upload', ah(async (req, res) => {
    const server = manager.getServer(strParam(req.params.id));
    const target = await prepareUpload(server.dir, strParam(req.query.path), strParam(req.query.name));
    const limit = settings.maxUploadBytes();
    const tmp = path.join(target.dir, `.noma-upload-${generateId()}`);
    try {
      const size = await receiveToFile(req, tmp, limit, 'file');
      await fs.rename(tmp, target.target);
      res.status(201).json({ uploaded: true, path: target.relPath, sizeBytes: size });
    } catch (e) {
      await fs.rm(tmp, { force: true }).catch(() => undefined);
      throw e;
    }
  }));

  app.get('/api/servers/:id/files/download', ah(async (req, res) => {
    const server = manager.getServer(strParam(req.params.id));
    const file = await resolveDownload(server.dir, strParam(req.query.path));
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(file.sizeBytes));
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName.replace(/[^\w.-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`);
    await pipeline(createReadStream(file.absPath), res);
  }));

  // ------------------------------------------------------------- events (SSE)
  app.get('/api/events', (req, res) => {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write('retry: 2000\n\n');
    res.write(`data: ${JSON.stringify({ type: 'hello', data: { version: manager.appVersion } })}\n\n`);
    const onEvent = (event: NomaEvent) => {
      if (res.writableEnded) return;
      try {
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      } catch {
        // The client went away; the close handler cleans up.
      }
    };
    manager.on('event', onEvent);
    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n');
    }, 25_000);
    heartbeat.unref?.();
    const cleanup = () => {
      clearInterval(heartbeat);
      manager.off('event', onEvent);
      if (!res.writableEnded) res.end();
    };
    req.on('close', cleanup);
    req.on('error', cleanup);
  });

  // ------------------------------------------------------------- daemon control
  app.post('/api/daemon/shutdown', (_req, res) => {
    res.json({ ok: true, message: 'Shutting down.' });
    if (options.onShutdown) setTimeout(() => options.onShutdown?.(), 50);
  });

  // Unused import guard for EDITABLE_CONFIG_FILES (kept exported for clients that ask for the list).
  app.get('/api/config-files', (_req, res) => {
    res.json({ files: EDITABLE_CONFIG_FILES });
  });

  // 404 for unknown API routes
  app.use('/api', (_req, _res, next) => {
    next(new NomaError('NOT_FOUND', 'That API endpoint does not exist.'));
  });

  // Error handler
  app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
      res.end();
      return;
    }
    if (error instanceof SyntaxError && (error as { type?: string }).type === 'entity.parse.failed') {
      const nerr = new NomaError('INVALID_INPUT', 'The request body is not valid JSON.');
      res.status(400).json(nerr.toJSON());
      return;
    }
    if ((error as { type?: string }).type === 'entity.too.large') {
      const nerr = new NomaError('PAYLOAD_TOO_LARGE', 'The request body is too large.');
      res.status(413).json(nerr.toJSON());
      return;
    }
    const nerr = toNomaError(error);
    if (nerr.httpStatus >= 500) {
      manager.logger.error('api', `${req.method} ${req.path} failed: ${nerr.message}`, { code: nerr.code, details: nerr.details, stack: error instanceof Error ? error.stack : undefined });
    }
    res.status(nerr.httpStatus).json({
      error: {
        code: nerr.code,
        message: nerr.message,
        hint: nerr.hint,
        details: process.env.NOMA_DEBUG ? nerr.details : undefined,
      },
    });
  });

  const server: http.Server = options.tls ? https.createServer({ cert: options.tls.cert, key: options.tls.key }, app) : http.createServer(app);
  server.headersTimeout = 30_000;
  server.requestTimeout = 0; // long downloads/uploads are allowed; individual routes enforce their own limits

  await new Promise<void>((resolve, reject) => {
    const onError = (e: Error) => {
      server.off('listening', onListening);
      reject(
        new NomaError('PORT_IN_USE', `The Noma API could not listen on ${host}:${options.port ?? 0}.`, {
          details: e.message,
        }),
      );
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(options.port ?? 0, host);
  });
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : options.port ?? 0;
  const urlHost = host.includes(':') ? `[${host}]` : host;
  const scheme = options.tls ? 'https' : 'http';
  manager.logger.info('api', `API listening on ${scheme}://${urlHost}:${actualPort}`);

  return {
    server,
    host,
    port: actualPort,
    url: `${scheme}://${urlHost}:${actualPort}`,
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(cleanupTimer);
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

function parseRange(value: string): number {
  const ranges: Record<string, number> = {
    '15m': 15 * 60_000,
    '1h': 3600_000,
    '6h': 6 * 3600_000,
    '24h': 24 * 3600_000,
    '7d': 7 * 24 * 3600_000,
  };
  return ranges[value] ?? 3600_000;
}

function readHostNet(): { rxBytes: number; txBytes: number } | null {
  return readHostNetworkBytesSafe();
}

import { readHostNetworkBytes as readHostNetworkBytesSafe } from '../metrics';

/**
 * Streams the raw request body to a file with a hard size limit. The request is never buffered in
 * memory, so large uploads do not need large memory.
 */
function receiveToFile(req: Request, filePath: string, limitBytes: number, label: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limitBytes) {
      reject(
        new NomaError('UPLOAD_TOO_LARGE', `The ${label} is too large. The maximum upload size is ${formatBytes(limitBytes)}.`, {
          hint: 'Increase the upload limit in Settings if you need larger uploads.',
        }),
      );
      return;
    }
    const out = createWriteStream(filePath, { flags: 'wx' });
    let received = 0;
    let done = false;
    const fail = (e: unknown) => {
      if (done) return;
      done = true;
      try {
        req.unpipe(out);
      } catch {
        // ignore
      }
      out.destroy();
      req.resume();
      reject(
        e instanceof NomaError
          ? e
          : new NomaError('UPLOAD_FAILED', `The ${label} could not be saved.`, { details: errorMessage(e) }),
      );
    };
    req.on('data', (chunk: Buffer) => {
      received += chunk.length;
      if (received > limitBytes) {
        req.pause();
        fail(
          new NomaError('UPLOAD_TOO_LARGE', `The ${label} is too large. The maximum upload size is ${formatBytes(limitBytes)}.`, {
            hint: 'Increase the upload limit in Settings if you need larger uploads.',
          }),
        );
      }
    });
    req.on('aborted', () => fail(new NomaError('UPLOAD_FAILED', 'The upload was interrupted.')));
    req.on('error', (e) => fail(e));
    out.on('error', (e) => fail(e));
    out.on('finish', () => {
      if (done) return;
      done = true;
      resolve(received);
    });
    req.pipe(out);
  });
}

export { SERVER_TYPES };
