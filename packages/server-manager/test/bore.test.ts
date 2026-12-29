import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BoreClient, parseBorePublicAddress } from '../src/connectivity/tunnel/bore';

describe('Bore.pub client helper', () => {
  it('parses the public address from bore output', () => {
    expect(parseBorePublicAddress('listening at bore.pub:43210')).toEqual({
      host: 'bore.pub',
      port: 43210,
      display: 'bore.pub:43210',
    });
  });

  it('returns null when no address is present', () => {
    expect(parseBorePublicAddress('starting...')).toBeNull();
    expect(parseBorePublicAddress('')).toBeNull();
  });

  it('rejects invalid ports', () => {
    expect(parseBorePublicAddress('listening at bore.pub:70000')).toBeNull();
  });

  it('reports a clear error when the bore binary is missing instead of waiting silently', async () => {
    const missing = path.join(os.tmpdir(), `noma-no-bore-${Date.now()}`, 'bore.exe');
    const client = new BoreClient({ localPort: 25565, binary: missing });
    const address = await client.start();
    expect(address).toBeNull();
    expect(client.currentStatus.state).toBe('error');
    expect(client.currentStatus.lastError).toMatch(/Bore client file is missing/i);
    expect(client.currentStatus.lastError).toContain(missing);
  });

  it('reports a clear error when the bore binary is a folder and cannot be run', async () => {
    const dir = path.join(os.tmpdir());
    const client = new BoreClient({ localPort: 25565, binary: dir });
    const address = await client.start();
    expect(address).toBeNull();
    expect(client.currentStatus.state).toBe('error');
    expect(client.currentStatus.lastError).toBeTruthy();
    expect(client.currentStatus.lastError).not.toBe('Starting bore...');
  });
});
