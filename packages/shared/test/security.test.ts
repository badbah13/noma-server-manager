import { describe, expect, it } from 'vitest';
import {
  NomaError,
  apiVersionCompatible,
  compareVersions,
  formatBytes,
  formatDuration,
  isPathInside,
  majorMinor,
  maskSecret,
  parseVersion,
  safeResolve,
  stripFormatting,
  validateAutoBackup,
  validateDiscordWebhook,
  validateEmail,
  validateFileName,
  validateHttpUrl,
  validateJvmArgs,
  validateMcVersion,
  validateMemoryMb,
  validateMinecraftCommand,
  validatePassword,
  validatePlayerName,
  validatePort,
  validateScheduleCron,
  validateServerName,
  validateServerType,
  validateShutdownTimeout,
  versionSatisfies,
} from '../src/index';

const expectCode = (fn: () => unknown, code: string) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(NomaError);
    expect((e as NomaError).code).toBe(code);
    return;
  }
  throw new Error(`Expected error ${code}, but no error was thrown`);
};

describe('path security', () => {
  const root = process.platform === 'win32' ? 'C:\\servers\\my-server' : '/srv/my-server';

  it('allows normal relative paths inside the root', () => {
    expect(safeResolve(root, 'server.properties')).toBe(`${root}${process.platform === 'win32' ? '\\' : '/'}server.properties`.replace(/\\\\/g, '\\'));
    expect(safeResolve(root, 'world/region/r.0.0.mca').startsWith(root)).toBe(true);
    expect(safeResolve(root, '')).toBe(root);
    expect(safeResolve(root, 'mods/')).toContain('mods');
  });

  it('rejects traversal and absolute paths', () => {
    for (const bad of ['../secret.txt', 'a/../../secret', '..\\..\\Windows\\System32\\config', '/etc/passwd', 'C:\\Windows\\System32\\drivers', '\\\\server\\share', 'foo\0bar', 'a/b:c', 'CON', 'sub/NUL.txt', 'mods/../../..']) {
      expectCode(() => safeResolve(root, bad), 'PATH_TRAVERSAL');
    }
  });

  it('isPathInside works for siblings with similar prefixes', () => {
    expect(isPathInside(root, `${root}${process.platform === 'win32' ? '\\' : '/'}world`)).toBe(true);
    expect(isPathInside(root, `${root}-evil/world`)).toBe(false);
    expect(isPathInside(root, root)).toBe(true);
    expect(isPathInside(root, process.platform === 'win32' ? 'C:\\servers\\other' : '/srv/other')).toBe(false);
  });

  it('validates file names', () => {
    expect(validateFileName('my world')).toBe('my world');
    expect(validateFileName('server.properties')).toBe('server.properties');
    for (const bad of ['', '.', '..', 'a/b', 'a\\b', 'a:b', 'NUL', 'con.txt', 'COM1', 'trail.', 'trail ', 'x'.repeat(256), 'bad\0name', 'q?.txt']) {
      expectCode(() => validateFileName(bad), 'INVALID_INPUT');
    }
  });
});

describe('input validation', () => {
  it('validates server names, types and ports', () => {
    expect(validateServerName("  Badre's SMP  ")).toBe("Badre's SMP");
    expectCode(() => validateServerName(''), 'INVALID_INPUT');
    expectCode(() => validateServerName('x'.repeat(49)), 'INVALID_INPUT');
    expectCode(() => validateServerName('bad\nname'), 'INVALID_INPUT');
    expect(validateServerType('paper')).toBe('paper');
    expectCode(() => validateServerType('spigot'), 'INVALID_INPUT');
    expect(validatePort(25565)).toBe(25565);
    expect(validatePort('25566')).toBe(25566);
    for (const bad of [0, 65536, -1, 1.5, 'abc', '', null]) expectCode(() => validatePort(bad), 'INVALID_INPUT');
  });

  it('validates memory against the safe limit', () => {
    expect(validateMemoryMb(1024)).toBe(1024);
    expect(validateMemoryMb('2048', 4096)).toBe(2048);
    expectCode(() => validateMemoryMb(256), 'INVALID_INPUT');
    expectCode(() => validateMemoryMb(5000, 4096), 'INVALID_INPUT');
    expectCode(() => validateMemoryMb('many'), 'INVALID_INPUT');
  });

  it('only accepts single-line Minecraft commands', () => {
    expect(validateMinecraftCommand('say hello')).toBe('say hello');
    expect(validateMinecraftCommand('/whitelist add Notch')).toBe('whitelist add Notch');
    for (const bad of ['', '   ', 'say hi\nstop', 'say hi\r\nstop', 'op x\0y', 'x'.repeat(1001), null, 42]) {
      expectCode(() => validateMinecraftCommand(bad), 'INVALID_INPUT');
    }
  });

  it('validates JVM arguments and blocks managed flags', () => {
    expect(validateJvmArgs(['-XX:+UseG1GC', '-Dfile.encoding=UTF-8', '-XX:MaxGCPauseMillis=200'])).toEqual(['-XX:+UseG1GC', '-Dfile.encoding=UTF-8', '-XX:MaxGCPauseMillis=200']);
    expect(validateJvmArgs([])).toEqual([]);
    for (const bad of [
      ['-jar', 'evil.jar'],
      ['-cp', 'x'],
      ['-classpath', 'x'],
      ['-javaagent:/tmp/agent.jar'],
      ['-agentpath:/tmp/x'],
      ['-Xbootclasspath/a:/tmp/x'],
      ['-Djava.class.path=/tmp/x'],
      ['-Xmx4G'],
      ['-Xms1G'],
      ['-Xm4x'],
      ['-Xmn2G'],
      ['--add-opens=java.base/java.lang=ALL-UNNAMED\nstop'],
      ['a'.repeat(400)],
    ]) {
      expectCode(() => validateJvmArgs(bad), 'INVALID_INPUT');
    }
    expectCode(() => validateJvmArgs('not-an-array'), 'INVALID_INPUT');
  });

  it('validates Discord webhooks strictly', () => {
    const valid = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-ab';
    expect(validateDiscordWebhook(valid)).toBe(valid);
    expect(validateDiscordWebhook('https://canary.discord.com/api/webhooks/123/abcdef')).toContain('canary.discord.com');
    for (const bad of [
      'http://discord.com/api/webhooks/123/abc',
      'https://discord.com.evil.example/api/webhooks/123/abc',
      'https://evil.example/api/webhooks/123/abc',
      'https://discord.com/api/webhooks/123',
      'https://discord.com/api/webhooks/abc/def',
      'javascript:alert(1)',
      'not a url',
      'https://discord.com/api/webhooks/123/abc/extra',
    ]) {
      expectCode(() => validateDiscordWebhook(bad), 'INVALID_INPUT');
    }
  });

  it('validates player names, passwords, e-mails, URLs, timeouts and schedules', () => {
    expect(validatePlayerName('Notch')).toBe('Notch');
    expectCode(() => validatePlayerName('bad name; stop'), 'INVALID_INPUT');
    expectCode(() => validatePlayerName('x'.repeat(17)), 'INVALID_INPUT');
    expect(validatePassword('correct horse battery')).toBe('correct horse battery');
    expectCode(() => validatePassword('short'), 'INVALID_INPUT');
    expect(validateEmail('  User@Example.COM ')).toBe('user@example.com');
    expectCode(() => validateEmail('not-an-email'), 'INVALID_INPUT');
    expect(validateHttpUrl('https://panel.example.com/')).toBe('https://panel.example.com');
    expectCode(() => validateHttpUrl('file:///etc/passwd'), 'INVALID_INPUT');
    expect(validateShutdownTimeout(30)).toBe(30);
    expectCode(() => validateShutdownTimeout(1), 'INVALID_INPUT');
    expect(validateScheduleCron('0 4 * * *')).toBe('0 4 * * *');
    expectCode(() => validateScheduleCron('every day'), 'INVALID_INPUT');
    expectCode(() => validateScheduleCron('* * * * * * *'), 'INVALID_INPUT');
    expect(validateMcVersion('1.21.11')).toBe('1.21.11');
    expectCode(() => validateMcVersion('1.21; rm -rf /'), 'INVALID_INPUT');
    const auto = validateAutoBackup({ enabled: true, everyHours: 12, maxBackups: 5, directory: null });
    expect(auto.everyHours).toBe(12);
    expectCode(() => validateAutoBackup({ enabled: true, everyHours: 5, maxBackups: 5, directory: null }), 'INVALID_INPUT');
    expectCode(() => validateAutoBackup({ enabled: true, everyHours: 24, maxBackups: 0, directory: null }), 'INVALID_INPUT');
  });
});

describe('version helpers', () => {
  it('compares Minecraft versions correctly', () => {
    expect(compareVersions('1.21.11', '1.21.4')).toBe(1);
    expect(compareVersions('1.21.4', '1.21.4')).toBe(0);
    expect(compareVersions('1.20.4', '1.21')).toBe(-1);
    expect(compareVersions('26.4.1', '26.4')).toBe(1);
    expect(compareVersions('26.4.1', '1.21.11')).toBe(1);
    expect(compareVersions('1.21.1', '1.21')).toBe(1);
    expect(parseVersion('1.21.11').parts).toEqual([1, 21, 11]);
    expect(majorMinor('1.21.4')).toBe('1.21');
    expect(majorMinor('26.1.2')).toBe('26');
  });

  it('evaluates Fabric style version predicates', () => {
    expect(versionSatisfies('1.21.4', '>=1.21')).toBe(true);
    expect(versionSatisfies('1.20.1', '>=1.21')).toBe(false);
    expect(versionSatisfies('1.21.4', '>=1.21 <1.22')).toBe(true);
    expect(versionSatisfies('1.22', '>=1.21 <1.22')).toBe(false);
    expect(versionSatisfies('1.21.4', '1.21.x')).toBe(true);
    expect(versionSatisfies('1.20.4', '1.21.x')).toBe(false);
    expect(versionSatisfies('1.21.4', '~1.21')).toBe(true);
    expect(versionSatisfies('1.22.0', '~1.21')).toBe(false);
    expect(versionSatisfies('1.21.4', '^1.21')).toBe(true);
    expect(versionSatisfies('2.0.0', '^1.21')).toBe(false);
    expect(versionSatisfies('1.21.4', '*')).toBe(true);
    expect(versionSatisfies('1.21.4', '1.21.4')).toBe(true);
    expect(versionSatisfies('1.21.4', '1.21.5')).toBe(false);
    expect(versionSatisfies('1.20.4', '[1.20.1,1.21)')).toBe(true);
    expect(versionSatisfies('1.21', '[1.20.1,1.21)')).toBe(false);
    expect(versionSatisfies('1.21', '(1.20.1,1.21]')).toBe(true);
    expect(versionSatisfies('26.4.1', '<26.5')).toBe(true);
  });

  it('checks plugin API version compatibility', () => {
    expect(apiVersionCompatible('1.21', '1.21.4')).toBe(true);
    expect(apiVersionCompatible('1.21', '1.20.4')).toBe(false);
    expect(apiVersionCompatible('1.20', '1.21.4')).toBe(true);
    expect(apiVersionCompatible('26.1', '26.4.1')).toBe(true);
  });
});

describe('formatting', () => {
  it('formats byte sizes and durations', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024 * 1024 * 3)).toBe('3.0 MB');
    expect(formatBytes(1024 ** 3 * 2.5, 2)).toBe('2.50 GB');
    expect(formatBytes(null)).toBe('Unknown');
    expect(formatDuration(3725)).toBe('1h 2m');
    expect(formatDuration(90061)).toBe('1d 1h 1m');
  });

  it('strips Minecraft and ANSI colour codes', () => {
    expect(stripFormatting('§aTPS from last 1m: §a20.0')).toBe('TPS from last 1m: 20.0');
    expect(stripFormatting('\u001b[31mred\u001b[0m')).toBe('red');
  });

  it('masks secrets without revealing the middle', () => {
    const secret = 'https://discord.com/api/webhooks/123456789/super-secret-token-value';
    const masked = maskSecret(secret);
    expect(masked).not.toContain('secret-token');
    expect(masked).toContain('••');
    expect(maskSecret('short')).toBe('••••••••');
  });
});
