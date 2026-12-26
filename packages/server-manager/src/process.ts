import { spawn, type ChildProcess } from 'node:child_process';
import readline from 'node:readline';

export interface SpawnServerOptions {
  javaPath: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  onStdout: (line: string) => void;
  onStderr: (line: string) => void;
  onExit: (info: { code: number | null; signal: NodeJS.Signals | null; error?: string }) => void;
}

/**
 * Starts the Java server directly (never through a shell). stdout/stderr are read line by line.
 * On POSIX the child becomes its own process group so the whole tree can be stopped reliably.
 */
export function spawnJavaServer(opts: SpawnServerOptions): ChildProcess {
  const child = spawn(opts.javaPath, opts.args, {
    cwd: opts.cwd,
    env: { ...process.env, ...opts.env },
    shell: false,
    windowsHide: true,
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const outRl = readline.createInterface({ input: child.stdout! });
  const errRl = readline.createInterface({ input: child.stderr! });
  outRl.on('line', (line) => opts.onStdout(line));
  errRl.on('line', (line) => opts.onStderr(line));

  let settled = false;
  const finish = (info: { code: number | null; signal: NodeJS.Signals | null; error?: string }) => {
    if (settled) return;
    settled = true;
    outRl.close();
    errRl.close();
    opts.onExit(info);
  };
  child.on('error', (e) => {
    finish({ code: null, signal: null, error: e.message });
  });
  child.on('close', (code, signal) => {
    finish({ code, signal });
  });
  return child;
}

/**
 * Stops a process and its children. Never uses a shell with user input: the PID is a number.
 */
export async function terminateProcessTree(child: ChildProcess, force: boolean): Promise<void> {
  const pid = child.pid;
  if (!pid) return;
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      try {
        const tk = spawn('taskkill', ['/PID', String(pid), '/T', ...(force ? ['/F'] : [])], {
          windowsHide: true,
          stdio: 'ignore',
          shell: false,
        });
        tk.on('close', finish);
        tk.on('error', () => {
          try {
            child.kill(force ? 'SIGKILL' : 'SIGTERM');
          } catch {
            // The process may already be gone.
          }
          finish();
        });
        setTimeout(finish, 5000).unref?.();
      } catch {
        try {
          child.kill(force ? 'SIGKILL' : 'SIGTERM');
        } catch {
          // ignore
        }
        finish();
      }
    });
    return;
  }
  try {
    process.kill(-pid, force ? 'SIGKILL' : 'SIGTERM');
  } catch {
    try {
      child.kill(force ? 'SIGKILL' : 'SIGTERM');
    } catch {
      // The process may already be gone.
    }
  }
}

/** Writes one line to the server's stdin. Returns false when the process is not accepting input. */
export function writeToProcess(child: ChildProcess | null, line: string): boolean {
  if (!child || !child.stdin || child.stdin.destroyed || !child.stdin.writable) return false;
  try {
    child.stdin.write(`${line}\n`);
    return true;
  } catch {
    return false;
  }
}
