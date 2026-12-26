import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export interface ProcessSample {
  cpuPercent: number | null;
  ramMb: number | null;
}

export interface SamplerOptions {
  intervalMs?: number;
  onSample: (sample: ProcessSample) => void;
  onError?: (message: string) => void;
}

/**
 * Samples CPU and memory of one process. On Windows a single long-lived PowerShell child does the
 * polling (so the manager itself stays idle); on Linux /proc is read directly; on macOS `ps` is used.
 * CPU percent is normalised over all cores (0-100 = whole machine).
 */
export class ProcessMetricsSampler {
  private readonly pid: number;
  private readonly intervalMs: number;
  private readonly onSample: SamplerOptions['onSample'];
  private readonly onError: (message: string) => void;
  private timer: NodeJS.Timeout | null = null;
  private psChild: ChildProcess | null = null;
  private stopped = false;
  private prevTicks: { utime: number; stime: number; at: number } | null = null;

  constructor(pid: number, options: SamplerOptions) {
    this.pid = pid;
    this.intervalMs = options.intervalMs ?? 5000;
    this.onSample = options.onSample;
    this.onError = options.onError ?? (() => undefined);
  }

  start(): void {
    if (this.stopped) return;
    if (process.platform === 'win32') this.startWindows();
    else if (process.platform === 'linux') this.startLinux();
    else this.startPs();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.psChild) {
      try {
        this.psChild.kill();
      } catch {
        // ignore
      }
      this.psChild = null;
    }
  }

  private startWindows(): void {
    const script = [
      `$procId = ${Math.floor(this.pid)}`,
      `$cores = [Environment]::ProcessorCount`,
      `$prevCpu = $null`,
      `$prevAt = $null`,
      `while ($true) {`,
      `  $p = Get-Process -Id $procId -ErrorAction SilentlyContinue`,
      `  if (-not $p) { break }`,
      `  $now = (Get-Date).ToUniversalTime()`,
      `  $cpu = $p.TotalProcessorTime.TotalSeconds`,
      `  $mem = $p.WorkingSet64`,
      `  $pct = $null`,
      `  if ($prevCpu -ne $null -and $prevAt -ne $null) {`,
      `    $dt = ($now - $prevAt).TotalSeconds`,
      `    if ($dt -gt 0) { $pct = [math]::Round((($cpu - $prevCpu) / $dt) * 100 / $cores, 1) }`,
      `  }`,
      `  $inv = [System.Globalization.CultureInfo]::InvariantCulture`,
      `  $pctText = if ($pct -eq $null) { '' } else { $pct.ToString($inv) }`,
      `  Write-Output ("{0}|{1}" -f $pctText, $mem)`,
      `  $prevCpu = $cpu; $prevAt = $now`,
      `  Start-Sleep -Milliseconds ${Math.floor(this.intervalMs)}`,
      `}`,
    ].join('\n');
    try {
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      this.psChild = child;
      let buffer = '';
      child.stdout?.on('data', (chunk: Buffer) => {
        if (this.stopped) return;
        buffer += chunk.toString('utf8');
        let idx;
        while ((idx = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          this.parseWindowsLine(line);
        }
      });
      child.on('error', (e) => this.onError(`Metrics sampler failed: ${e.message}`));
      child.unref?.();
    } catch (e) {
      this.onError(`Metrics sampler failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private parseWindowsLine(line: string): void {
    if (!line) return;
    const [pctRaw, memRaw] = line.split('|');
    const mem = Number(memRaw);
    // Some Windows locales print a decimal comma ("1,7"). Accept both forms.
    const rawPct = (pctRaw ?? '').trim().replace(',', '.');
    const pct = rawPct === '' ? null : Number(rawPct);
    this.onSample({
      cpuPercent: pct !== null && Number.isFinite(pct) ? Math.max(0, pct) : null,
      ramMb: Number.isFinite(mem) && mem >= 0 ? Math.round((mem / 1024 / 1024) * 10) / 10 : null,
    });
  }

  private startLinux(): void {
    const sample = () => {
      if (this.stopped) return;
      try {
        const stat = fs.readFileSync(`/proc/${this.pid}/stat`, 'utf8');
        const after = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
        const utime = Number(after[11]);
        const stime = Number(after[12]);
        const status = fs.readFileSync(`/proc/${this.pid}/status`, 'utf8');
        const rssKb = Number(/VmRSS:\s+(\d+) kB/.exec(status)?.[1] ?? NaN);
        const now = Date.now();
        let cpuPercent: number | null = null;
        if (this.prevTicks) {
          const dt = (now - this.prevTicks.at) / 1000;
          const dTicks = utime + stime - this.prevTicks.utime - this.prevTicks.stime;
          if (dt > 0) cpuPercent = Math.max(0, Math.round(((dTicks / 100) / dt) * 1000 / os.cpus().length) / 10);
        }
        this.prevTicks = { utime, stime, at: now };
        this.onSample({
          cpuPercent,
          ramMb: Number.isFinite(rssKb) ? Math.round((rssKb / 1024) * 10) / 10 : null,
        });
      } catch {
        // The process has exited.
        this.onError('Metrics sampler stopped: process is gone.');
      }
    };
    sample();
    this.timer = setInterval(sample, this.intervalMs);
    this.timer.unref?.();
  }

  private startPs(): void {
    const sample = () => {
      if (this.stopped) return;
      const child = spawn('ps', ['-o', '%cpu=,rss=', '-p', String(this.pid)], { stdio: ['ignore', 'pipe', 'ignore'] });
      let out = '';
      child.stdout?.on('data', (c: Buffer) => (out += c.toString('utf8')));
      child.on('close', () => {
        if (this.stopped) return;
        const [cpu, rss] = out.trim().split(/\s+/).map(Number);
        if (!Number.isFinite(cpu) || !Number.isFinite(rss)) return;
        this.onSample({
          cpuPercent: Math.round(((cpu / os.cpus().length) * 10)) / 10,
          ramMb: Math.round((rss / 1024) * 10) / 10,
        });
      });
    };
    sample();
    this.timer = setInterval(sample, this.intervalMs);
    this.timer.unref?.();
  }
}

/** Recursively measures a folder in bytes. Symlinks are not followed. */
export async function getDirectorySize(dir: string, maxEntries = 200_000): Promise<number> {
  let total = 0;
  let seen = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries;
    try {
      entries = await fsp.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (++seen > maxEntries) return total;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) {
        try {
          total += (await fsp.stat(full)).size;
        } catch {
          // ignore files that disappear while walking
        }
      }
    }
  }
  return total;
}

export interface DiskSpace {
  totalBytes: number | null;
  freeBytes: number | null;
}

export async function getDiskSpace(targetPath: string): Promise<DiskSpace> {
  try {
    const st = await fsp.statfs(targetPath);
    return {
      totalBytes: st.blocks * st.bsize,
      freeBytes: st.bavail * st.bsize,
    };
  } catch {
    return { totalBytes: null, freeBytes: null };
  }
}

/** Host network counters (Linux only; null elsewhere). */
export function readHostNetworkBytes(): { rxBytes: number; txBytes: number } | null {
  if (process.platform !== 'linux') return null;
  try {
    const text = fs.readFileSync('/proc/net/dev', 'utf8');
    let rx = 0;
    let tx = 0;
    for (const line of text.split('\n')) {
      if (!line.includes(':')) continue;
      const [iface, rest] = line.split(':');
      if (!iface || !rest || iface.trim() === 'lo') continue;
      const parts = rest.trim().split(/\s+/).map(Number);
      rx += parts[0] ?? 0;
      tx += parts[8] ?? 0;
    }
    return { rxBytes: rx, txBytes: tx };
  } catch {
    return null;
  }
}
