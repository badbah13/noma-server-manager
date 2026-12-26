import { describe, it, expect } from 'vitest';
import { daemonChanged, type DaemonInfo } from '../src/daemon';

function info(over: Partial<DaemonInfo> = {}): DaemonInfo {
  return {
    pid: 100,
    port: 49340,
    token: 'a'.repeat(64),
    url: 'http://127.0.0.1:49340',
    startedAt: '2026-12-26T00:00:00.000Z',
    version: '1.0.0',
    dataDir: 'C:/data',
    ...over,
  };
}

describe('daemonChanged', () => {
  it('does not report a change for the same daemon', () => {
    expect(daemonChanged(info(), info())).toBe(false);
  });

  it('reports a new daemon on a new port (daemon restarted)', () => {
    expect(daemonChanged(info(), info({ pid: 200, port: 49400, url: 'http://127.0.0.1:49400', token: 'b'.repeat(64) }))).toBe(true);
    expect(daemonChanged(info(), info({ port: 49400, url: 'http://127.0.0.1:49400' }))).toBe(true);
  });

  it('reports a change when the session token changed', () => {
    expect(daemonChanged(info(), info({ token: 'b'.repeat(64) }))).toBe(true);
  });

  it('reports a change when a daemon appears where there was none', () => {
    expect(daemonChanged(null, info())).toBe(true);
  });

  it('ignores a missing daemon info file', () => {
    expect(daemonChanged(info(), null)).toBe(false);
    expect(daemonChanged(null, null)).toBe(false);
  });
});
