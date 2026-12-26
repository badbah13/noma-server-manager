import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NomaClient } from '../src/api/client';
import { startApiServer, type ApiServerHandle } from '../src/api/server';
import { redactSecrets } from '../src/logger';
import { createFakeServerContext, waitFor, type FakeServerContext } from './helpers';

const TOKEN = 'test-token-0123456789abcdefghijklmnopqrstuvwxyz';

describe('API authentication and security', () => {
  let ctx: FakeServerContext | null = null;
  let api: ApiServerHandle | null = null;

  beforeAll(async () => {
    ctx = await createFakeServerContext();
    if (!ctx) return;
    api = await startApiServer(ctx.manager, { port: 0, token: TOKEN, requestsPerMinute: 5000, authFailuresPerMinute: 200 });
  });

  afterAll(async () => {
    if (api) await api.close();
    if (ctx) await ctx.cleanup();
  });

  function requireCtx(): { ctx: FakeServerContext; api: ApiServerHandle; serverId: string } {
    if (!ctx || !api) throw new Error('API test setup failed (no JDK?)');
    return { ctx, api, serverId: ctx.server.id };
  }

  function rawRequest(
    port: number,
    method: string,
    urlPath: string,
    opts: { token?: string | null; body?: string | Buffer; headers?: Record<string, string> } = {},
  ): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
    return new Promise((resolve, reject) => {
      const body = opts.body;
      const length = body === undefined ? 0 : Buffer.isBuffer(body) ? body.length : Buffer.byteLength(body);
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method,
          path: urlPath,
          headers: {
            ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
            ...(body !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': String(length) } : {}),
            ...opts.headers,
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
        },
      );
      req.on('error', reject);
      if (body !== undefined) req.write(body);
      req.end();
    });
  }

  it('rejects requests without a valid token', async () => {
    const { api: handle, serverId } = requireCtx();
    const health = await fetch(`${handle.url}/api/health`);
    expect(health.status).toBe(200);

    expect((await rawRequest(handle.port, 'GET', '/api/servers')).status).toBe(401);
    expect((await rawRequest(handle.port, 'GET', '/api/servers', { token: 'wrong-token' })).status).toBe(401);
    expect((await rawRequest(handle.port, 'GET', `/api/servers/${serverId}/start`, { token: 'x'.repeat(40) })).status).toBe(401);
    expect((await rawRequest(handle.port, 'POST', `/api/servers/${serverId}/commands`, { body: JSON.stringify({ command: 'stop' }) })).status).toBe(401);
    expect((await rawRequest(handle.port, 'GET', '/api/events')).status).toBe(401);
    expect((await rawRequest(handle.port, 'GET', '/api/servers/does-not-exist')).status).toBe(401);
    // A non-Bearer Authorization header is not accepted
    expect((await rawRequest(handle.port, 'GET', '/api/servers', { headers: { Authorization: `Basic ${Buffer.from(`a:${TOKEN}`).toString('base64')}` } })).status).toBe(401);
    // The error body does not reveal whether the token or the header was wrong
    const unauthorized = await rawRequest(handle.port, 'GET', '/api/servers');
    expect(JSON.parse(unauthorized.body).error.code).toBe('UNAUTHORIZED');
  });

  it('locks out an IP after repeated failed sign-in attempts', async () => {
    const { ctx: c } = requireCtx();
    const lockApi = await startApiServer(c.manager, { port: 0, token: TOKEN, requestsPerMinute: 5000, authFailuresPerMinute: 5 });
    try {
      for (let i = 0; i < 5; i++) {
        expect((await rawRequest(lockApi.port, 'GET', '/api/servers', { token: `bad-${i}` })).status).toBe(401);
      }
      const locked = await rawRequest(lockApi.port, 'GET', '/api/servers', { token: 'bad-again' });
      expect(locked.status).toBe(429);
      expect(JSON.parse(locked.body).error.code).toBe('RATE_LIMITED');
      expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
      // Even the right token is refused until the lockout ends
      expect((await rawRequest(lockApi.port, 'GET', '/api/servers', { token: TOKEN })).status).toBe(429);
    } finally {
      await lockApi.close();
    }
  });

  it('rejects non-loopback Host headers on the local API (DNS rebinding protection)', async () => {
    const { api: handle } = requireCtx();
    const res = await rawRequest(handle.port, 'GET', '/api/health', { headers: { Host: 'evil.example:1234' } });
    expect(res.status).toBe(403);
    expect(res.body).toContain('loopback');
  });

  it('works with a valid token and rejects invalid server ids and inputs', async () => {
    const { api: handle, serverId } = requireCtx();
    const port = handle.port;
    const client = new NomaClient({ baseUrl: handle.url, token: TOKEN });
    const listed = await client.listServers();
    expect(listed.servers.map((s) => s.server.id)).toContain(serverId);
    expect(listed.servers[0]!.server.dir).toBeTruthy();

    const wrongToken = new NomaClient({ baseUrl: handle.url, token: 'nope' });
    await expect(wrongToken.listServers()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });

    // Invalid server ids
    for (const badId of ['srv_does_not_exist', '..%2F..%2Fetc', 'srv_0000000000000000']) {
      const res = await rawRequest(port, 'GET', `/api/servers/${badId}`, { token: TOKEN });
      expect([404, 400]).toContain(res.status);
    }
    const notFound = await rawRequest(port, 'GET', '/api/servers/srv_missing/backups', { token: TOKEN });
    expect(notFound.status).toBe(404);
    const unknownRoute = await rawRequest(port, 'GET', '/api/does-not-exist', { token: TOKEN });
    expect(unknownRoute.status).toBe(404);

    // Malformed JSON body
    const malformed = await rawRequest(port, 'POST', '/api/servers', { token: TOKEN, body: '{"name": "x", ' });
    expect(malformed.status).toBe(400);
    expect(JSON.parse(malformed.body).error.code).toBe('INVALID_INPUT');

    // Command injection attempts are rejected before anything reaches the server
    for (const command of ['say hi\nstop', 'stop\r\nop Evil', 'say hi\0stop', '']) {
      const res = await rawRequest(port, 'POST', `/api/servers/${serverId}/commands`, { token: TOKEN, body: JSON.stringify({ command }) });
      expect(res.status).toBe(400);
    }
    // Commands on a stopped server are refused with 409
    const stopped = await rawRequest(port, 'POST', `/api/servers/${serverId}/commands`, { token: TOKEN, body: JSON.stringify({ command: 'say hello' }) });
    expect(stopped.status).toBe(409);
    expect(JSON.parse(stopped.body).error.code).toBe('PROCESS_NOT_RUNNING');

    // Destructive actions need confirmation
    const restoreNoConfirm = await rawRequest(port, 'POST', `/api/servers/${serverId}/backups/bk_missing/restore`, { token: TOKEN, body: '{}' });
    expect([400, 404]).toContain(restoreNoConfirm.status);
    const deleteNoConfirm = await rawRequest(port, 'DELETE', `/api/servers/${serverId}`, { token: TOKEN });
    expect(deleteNoConfirm.status).toBe(400);
    const deleteWorldNoConfirm = await rawRequest(port, 'DELETE', `/api/servers/${serverId}/worlds/world`, { token: TOKEN });
    expect(deleteWorldNoConfirm.status).toBe(400);

    // Validation of server creation input through the API
    const badCreate = await rawRequest(port, 'POST', '/api/servers', {
      token: TOKEN,
      body: JSON.stringify({ name: 'x', type: 'spigot', mcVersion: '1.21.11', dir: 'C:\\server', javaPath: 'java', memoryMb: 1024, port: 25565 }),
    });
    expect(badCreate.status).toBe(400);
    expect(JSON.parse(badCreate.body).error.code).toBe('INVALID_INPUT');
  }, 30_000);

  it('blocks path traversal, dangerous file names and reserved paths through the file API', async () => {
    const { api: handle, serverId: id } = requireCtx();
    const port = handle.port;
    const traversalPaths = ['../../secret.txt', '..\\..\\Windows\\System32\\win.ini', 'world/../../../../etc/passwd', '/etc/passwd', 'C:\\Windows\\win.ini', '.noma/../..'];
    for (const p of traversalPaths) {
      const q = encodeURIComponent(p);
      const ls = await rawRequest(port, 'GET', `/api/servers/${id}/files?path=${q}`, { token: TOKEN });
      expect([400, 403, 404]).toContain(ls.status);
      const read = await rawRequest(port, 'GET', `/api/servers/${id}/files/content?path=${q}`, { token: TOKEN });
      expect([400, 403, 404]).toContain(read.status);
      const write = await rawRequest(port, 'PUT', `/api/servers/${id}/files/content`, { token: TOKEN, body: JSON.stringify({ path: p, content: 'pwned' }) });
      expect([400, 403, 404]).toContain(write.status);
      const del = await rawRequest(port, 'DELETE', `/api/servers/${id}/files?path=${q}&confirm=true`, { token: TOKEN });
      expect([400, 403, 404]).toContain(del.status);
      const dl = await rawRequest(port, 'GET', `/api/servers/${id}/files/download?path=${q}`, { token: TOKEN });
      expect([400, 403, 404]).toContain(dl.status);
    }
    // Check that the traversal actually returned a path error, not just a missing file
    const ls = await rawRequest(port, 'GET', `/api/servers/${id}/files?path=${encodeURIComponent('../../')}`, { token: TOKEN });
    expect(ls.status).toBe(403);
    expect(JSON.parse(ls.body).error.code).toBe('PATH_TRAVERSAL');

    // Reserved .noma folder cannot be changed through the file manager
    const writeMeta = await rawRequest(port, 'PUT', `/api/servers/${id}/files/content`, { token: TOKEN, body: JSON.stringify({ path: '.noma/server.json', content: '{}' }) });
    expect(writeMeta.status).toBe(403);
    expect(JSON.parse(writeMeta.body).error.code).toBe('FORBIDDEN_PATH');
    const delMeta = await rawRequest(port, 'DELETE', `/api/servers/${id}/files?path=.noma&confirm=true`, { token: TOKEN });
    expect(delMeta.status).toBe(403);

    // Malicious file names for folder creation, rename and upload
    for (const name of ['../evil', 'a/b', '..', 'CON', 'bad\0name']) {
      const folder = await rawRequest(port, 'POST', `/api/servers/${id}/files/folder`, { token: TOKEN, body: JSON.stringify({ path: '', name }) });
      expect([400, 403]).toContain(folder.status);
      const rename = await rawRequest(port, 'POST', `/api/servers/${id}/files/rename`, { token: TOKEN, body: JSON.stringify({ path: 'server.properties', newName: name }) });
      expect([400, 403, 409]).toContain(rename.status);
      const upload = await rawRequest(port, 'POST', `/api/servers/${id}/files/upload?path=&name=${encodeURIComponent(name)}`, {
        token: TOKEN,
        body: 'data',
        headers: { 'Content-Type': 'application/octet-stream' },
      });
      expect([400, 403]).toContain(upload.status);
    }

    // Safe operations still work
    const folder = await rawRequest(port, 'POST', `/api/servers/${id}/files/folder`, { token: TOKEN, body: JSON.stringify({ path: '', name: 'plugins-test' }) });
    expect(folder.status).toBe(201);
    const write = await rawRequest(port, 'PUT', `/api/servers/${id}/files/content`, { token: TOKEN, body: JSON.stringify({ path: 'plugins-test/hello.txt', content: 'hello api' }) });
    expect(write.status).toBe(200);
    const read = await rawRequest(port, 'GET', `/api/servers/${id}/files/content?path=${encodeURIComponent('plugins-test/hello.txt')}`, { token: TOKEN });
    expect(JSON.parse(read.body)).toMatchObject({ content: 'hello api', editable: true });

    // World rename traversal
    const worldRename = await rawRequest(port, 'POST', `/api/servers/${id}/worlds/world/rename`, { token: TOKEN, body: JSON.stringify({ newName: '../escape' }) });
    expect(worldRename.status).toBe(400);
  }, 30_000);

  it('rejects oversized uploads and invalid world archives', async () => {
    const { ctx: c, api: handle, serverId: id } = requireCtx();
    const port = handle.port;
    // Lower the upload limit to 1 MB (the minimum) and send a larger upload.
    const patched = await rawRequest(port, 'PATCH', '/api/settings', { token: TOKEN, body: JSON.stringify({ maxUploadBytes: 1_048_576 }) });
    expect(patched.status).toBe(200);
    const big = Buffer.alloc(1_200_000, 65);
    const oversized = await rawRequest(port, 'POST', `/api/servers/${id}/files/upload?path=&name=big.bin`, {
      token: TOKEN,
      body: big,
      headers: { 'Content-Type': 'application/octet-stream' },
    });
    expect(oversized.status).toBe(413);
    expect(JSON.parse(oversized.body).error.code).toBe('UPLOAD_TOO_LARGE');
    // No partial upload file was left behind in the server folder
    const files = await fs.readdir(c.dir);
    expect(files.filter((f) => f.startsWith('.noma-upload-') || f === 'big.bin')).toEqual([]);

    // An invalid archive for world replacement is rejected and no world file changes
    const badZip = Buffer.from('this is not a zip file at all');
    const replace = await rawRequest(port, 'POST', `/api/servers/${id}/worlds/world/replace`, {
      token: TOKEN,
      body: badZip,
      headers: { 'Content-Type': 'application/octet-stream' },
    });
    expect(replace.status).toBe(400);
    const levelDat = await fs.readFile(path.join(c.dir, 'world', 'level.dat'), 'utf8');
    expect(levelDat).toBe('fake level data');
    // Restore the default upload limit for other tests
    await rawRequest(port, 'PATCH', '/api/settings', { token: TOKEN, body: JSON.stringify({ maxUploadBytes: 100 * 1024 * 1024 }) });
  }, 30_000);

  it('streams real events over SSE and downloads files only when authenticated', async () => {
    const { ctx: c, api: handle } = requireCtx();
    const client = new NomaClient({ baseUrl: handle.url, token: TOKEN });
    const controller = new AbortController();
    const events: string[] = [];
    const done = client.subscribeEvents(
      {
        onEvent: (e) => events.push(e.type),
      },
      controller.signal,
    );
    await waitFor(() => events.includes('hello'), 5000);
    await client.startServer(c.server.id);
    await waitFor(() => events.includes('server:status'), 10_000);
    await client.stopServer(c.server.id);
    await waitFor(() => events.includes('server:console'), 5000);
    controller.abort();
    await done;

    // File download requires the token
    const noAuth = await fetch(`${handle.url}/api/servers/${c.server.id}/files/download?path=server.properties`);
    expect(noAuth.status).toBe(401);
    const ok = await fetch(`${handle.url}/api/servers/${c.server.id}/files/download?path=server.properties`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain('motd=Test Server');
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff');
    expect(ok.headers.get('x-frame-options')).toBe('DENY');
    expect(ok.headers.get('cache-control')).toBe('no-store');

    // Upload through the typed client (streamed)
    const uploadSrc = path.join(c.dir, 'upload-source.txt');
    await fs.writeFile(uploadSrc, 'uploaded via client');
    const up = await client.uploadFile(c.server.id, '', 'uploaded.txt', uploadSrc);
    expect(up).toMatchObject({ uploaded: true, path: 'uploaded.txt', sizeBytes: 19 });
    expect(await fs.readFile(path.join(c.dir, 'uploaded.txt'), 'utf8')).toBe('uploaded via client');
  }, 40_000);

  it('never writes authentication tokens or webhook secrets to the application log', async () => {
    const { ctx: c, api: handle } = requireCtx();
    c.manager.setDiscordWebhook('https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-ab');
    const res = await fetch(`${handle.url}/api/servers`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(res.status).toBe(200);
    await c.manager.createBackup(c.server.id, { name: 'Log check' });
    const logDir = path.join(c.dataDir, 'logs', 'application');
    const files = await fs.readdir(logDir);
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const text = await fs.readFile(path.join(logDir, f), 'utf8');
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-ab');
    }
    const redacted = redactSecrets(`Authorization: Bearer ${TOKEN} url=https://discord.com/api/webhooks/1/abcdef https://user:pass@host.example/x`);
    expect(redacted).not.toContain(TOKEN);
    expect(redacted).not.toContain('abcdef');
    expect(redacted).not.toContain('user:pass');
  }, 30_000);
});
