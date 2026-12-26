import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  detectJavaRuntimes,
  evaluateJavaCompatibility,
  inspectJava,
  pickRuntimeFor,
  requiredJavaMajorFor,
  supportedJavaMajors,
} from '../src/index';
import { adoptiumArch, adoptiumOs, archBits, extractVendor, parseJavaPropertiesOutput, parseJavaVersionString } from '../src/parse';

describe('Java version parsing', () => {
  it('parses java -XshowSettings output for Java 8, 17, 21 and 25', () => {
    const java21 = `Property settings:\n    java.home = /usr/lib/jvm/temurin-21\n    java.version = 21.0.5\n    java.vendor = Eclipse Adoptium\n    os.arch = amd64\n    java.vendor.version = Temurin-21.0.5+11\nopenjdk version "21.0.5" 2025-10-21 LTS\nOpenJDK Runtime Environment Temurin-21.0.5+11 (build 21.0.5+11-LTS)\n`;
    const parsed21 = parseJavaPropertiesOutput(java21);
    expect(parsed21.major).toBe(21);
    expect(parsed21.version).toBe('21.0.5');
    expect(parsed21.vendor).toBe('Eclipse Adoptium');
    expect(parsed21.architecture).toBe('amd64');
    expect(parsed21.bits).toBe(64);

    const java8 = `    java.version = 1.8.0_392\n    java.vendor = Oracle Corporation\n    os.arch = x86\njava version "1.8.0_392"\nJava(TM) SE Runtime Environment (build 1.8.0_392-b08)\n`;
    const parsed8 = parseJavaPropertiesOutput(java8);
    expect(parsed8.version).toBe('1.8.0_392');
    expect(parsed8.major).toBe(8);
    expect(parsed8.bits).toBe(32);

    const java17 = `    java.version = 17.0.12\n    java.vendor = Microsoft\n    os.arch = amd64\nopenjdk version "17.0.12" 2024-07-16 LTS\nOpenJDK 64-Bit Server VM Microsoft-1234 (build 17.0.12+7-LTS, mixed mode, sharing)\n`;
    const parsed17 = parseJavaPropertiesOutput(java17);
    expect(parsed17).toMatchObject({ version: '17.0.12', major: 17, vendor: 'Microsoft', architecture: 'amd64', bits: 64 });

    const java25 = `    java.version = 25.0.1\n    java.vendor = Eclipse Adoptium\n    os.arch = aarch64\nopenjdk version "25.0.1" 2025-10-21 LTS\n`;
    expect(parseJavaPropertiesOutput(java25)).toMatchObject({ major: 25, architecture: 'aarch64', bits: 64 });
  });

  it('parses version strings', () => {
    expect(parseJavaVersionString('1.8.0_392')).toEqual({ version: '1.8.0_392', major: 8 });
    expect(parseJavaVersionString('17.0.9')).toEqual({ version: '17.0.9', major: 17 });
    expect(parseJavaVersionString('21-ea')).toEqual({ version: '21-ea', major: 21 });
    expect(parseJavaVersionString('25')).toEqual({ version: '25', major: 25 });
  });

  it('detects vendor, architecture and Adoptium parameters', () => {
    expect(extractVendor('OpenJDK Runtime Environment Temurin-21')).toBe('Eclipse Adoptium');
    expect(extractVendor('OpenJDK 64-Bit Server VM Microsoft build')).toBe('Microsoft');
    expect(archBits('amd64')).toBe(64);
    expect(archBits('x86')).toBe(32);
    expect(archBits('aarch64')).toBe(64);
    expect(adoptiumOs('win32')).toBe('windows');
    expect(adoptiumOs('darwin')).toBe('mac');
    expect(adoptiumOs('linux')).toBe('linux');
    expect(adoptiumArch('x64', 'win32')).toBe('x64');
    expect(adoptiumArch('arm64', 'darwin')).toBe('aarch64');
    expect(adoptiumArch('amd64', 'linux')).toBe('x64');
  });
});

describe('Java compatibility layer', () => {
  it('requires the right Java major for each Minecraft generation', () => {
    expect(requiredJavaMajorFor('1.12.2')).toBe(8);
    expect(requiredJavaMajorFor('1.16.5')).toBe(8);
    expect(requiredJavaMajorFor('1.17.1')).toBe(16);
    expect(requiredJavaMajorFor('1.18.2')).toBe(17);
    expect(requiredJavaMajorFor('1.20.4')).toBe(17);
    expect(requiredJavaMajorFor('1.20.6')).toBe(21);
    expect(requiredJavaMajorFor('1.21.11')).toBe(21);
    expect(requiredJavaMajorFor('26.4.1')).toBe(25);
    expect(supportedJavaMajors(21)).toEqual([21, 25]);
    expect(supportedJavaMajors(25)).toEqual([25]);
  });

  it('explains incompatible choices', () => {
    const incompatible = evaluateJavaCompatibility('1.21.11', 17);
    expect(incompatible.compatible).toBe(false);
    expect(incompatible.level).toBe('incompatible');
    expect(incompatible.message).toBe('This server requires Java 21. You currently selected Java 17.');
    const tooNew = evaluateJavaCompatibility('1.16.5', 21);
    expect(tooNew.compatible).toBe(false);
    expect(tooNew.level).toBe('not_recommended');
    expect(evaluateJavaCompatibility('1.17.1', 17).compatible).toBe(true);
    expect(evaluateJavaCompatibility('1.20.4', 21).compatible).toBe(true);
    expect(evaluateJavaCompatibility('26.4.1', 21).level).toBe('incompatible');
  });
});

describe('Java detection', () => {
  it('detects installed Java runtimes on this machine', async () => {
    const runtimes = await detectJavaRuntimes();
    // The build machine has a JDK; on a machine without Java this simply returns an empty list.
    for (const rt of runtimes) {
      expect(rt.major).toBeGreaterThanOrEqual(8);
      expect(path.isAbsolute(rt.path)).toBe(true);
      expect(rt.vendor.length).toBeGreaterThan(0);
    }
    if (runtimes.length > 0) {
      const best = pickRuntimeFor(runtimes, runtimes[0]!.major);
      expect(best).not.toBeNull();
      expect(best!.major).toBeGreaterThanOrEqual(8);
    }
  }, 30_000);

  it('rejects missing or non-Java executables with clear errors', async () => {
    const missing = path.join(process.cwd(), 'definitely-not-java-xyz', 'java.exe');
    await expect(inspectJava(missing)).rejects.toMatchObject({ code: 'JAVA_NOT_FOUND' });
    const fake = path.join(process.cwd(), 'package.json');
    await expect(inspectJava(fake)).rejects.toMatchObject({ code: 'JAVA_INVALID' });
    await expect(inspectJava('')).rejects.toMatchObject({ code: 'JAVA_INVALID' });
    const dir = await fs.mkdtemp(path.join(process.cwd(), '.tmp-java-test-'));
    try {
      await expect(inspectJava(dir)).rejects.toMatchObject({ code: 'JAVA_NOT_FOUND' });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('reports a usable runtime when Java is installed', async () => {
    const runtimes = await detectJavaRuntimes([path.join(process.cwd(), 'node_modules')]);
    const runtimesFromPath = runtimes.filter((r) => r.source === 'PATH' || r.source === 'JAVA_HOME' || r.source === 'SCAN');
    expect(Array.isArray(runtimesFromPath)).toBe(true);
    if (runtimes.length > 0) {
      const rt = runtimes[0]!;
      const info = await inspectJava(rt.path);
      expect(info.major).toBe(rt.major);
      expect(info.path).toBe(rt.path);
    }
  }, 30_000);
});
