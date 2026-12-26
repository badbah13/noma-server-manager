import { Cron } from 'croner';
import {
  NomaError,
  errorMessage,
  err,
  generateId,
  validateMinecraftCommand,
  validateScheduleCron,
  type ScheduleTask,
  type ScheduleTaskInput,
  type ScheduleTaskKind,
  type ScheduleTaskView,
} from '@noma/shared';
import type { ServerManager } from './server-manager';

const KINDS: ScheduleTaskKind[] = ['restart', 'backup', 'command', 'announce', 'start', 'stop'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function validateCronExpression(cron: unknown): { cron: string; nextRun: Date | null } {
  const trimmed = validateScheduleCron(cron);
  let job: Cron | null = null;
  try {
    job = new Cron(trimmed, () => undefined);
    const next = job.nextRun();
    if (!next && trimmed.split(/\s+/).length !== 6) {
      throw new Error('This schedule will never run.');
    }
    job.stop();
    return { cron: trimmed, nextRun: next };
  } catch (e) {
    try {
      job?.stop();
    } catch {
      // ignore
    }
    throw err.invalid(`The schedule "${trimmed}" is not valid.`, 'Use a standard 5-part schedule, for example "0 4 * * *" for every day at 04:00.');
  }
}

/** Turns common cron patterns into a short human description. */
export function describeCron(cron: string): string {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return `Custom schedule (${cron})`;
  const [min, hour, dom, mon, dow] = parts as [string, string, string, string, string];
  const pad = (v: string) => v.padStart(2, '0');
  const every = (field: string, unit: string) => {
    const m = /^\*\/(\d+)$/.exec(field);
    return m ? `Every ${m[1]} ${unit}` : null;
  };
  if (min === '*' && hour === '*' && dom === '*' && mon === '*' && dow === '*') return 'Every minute';
  if (/^\*\/\d+$/.test(min) && hour === '*' && dom === '*' && mon === '*' && dow === '*') return every(min, 'minutes')!;
  if (/^\d+$/.test(min) && hour === '*' && dom === '*' && mon === '*' && dow === '*') return `Every hour at minute ${Number(min)}`;
  const hourEvery = every(hour, 'hours');
  if (/^\d+$/.test(min) && hourEvery && dom === '*' && mon === '*' && dow === '*') return `${hourEvery} at minute ${Number(min)}`;
  const isNum = (s: string) => /^\d+$/.test(s);
  if (isNum(min) && isNum(hour) && dom === '*' && mon === '*') {
    const time = `${pad(hour)}:${pad(min)}`;
    if (dow === '*') return `Every day at ${time}`;
    if (isNum(dow)) {
      const d = DAY_NAMES[Number(dow) % 7] ?? `day ${dow}`;
      return `Every ${d} at ${time}`;
    }
    if (dow === '1-5') return `Every weekday at ${time}`;
    if (dow === '0,6' || dow === '6,0') return `Every weekend day at ${time}`;
  }
  return `Custom schedule (${cron})`;
}

function autoBackupCron(everyHours: number): string {
  if (everyHours === 6) return '0 */6 * * *';
  if (everyHours === 12) return '0 */12 * * *';
  if (everyHours === 168) return '0 0 * * 0';
  return '0 0 * * *';
}

export function periodicRestartCron(everyHours: number): string {
  if (everyHours >= 24) return '0 0 * * *';
  if (everyHours === 1) return '0 * * * *';
  return `0 */${everyHours} * * *`;
}

interface ArmedTask {
  job: Cron;
  warnings: NodeJS.Timeout[];
}

/**
 * Runs scheduled tasks (backups, restarts, commands...), automatic backups and periodic restarts.
 * All jobs are stored in the database, so they survive application restarts.
 */
export class Scheduler {
  private readonly manager: ServerManager;
  private taskJobs = new Map<string, ArmedTask>();
  private autoBackupJobs = new Map<string, Cron>();
  private restartJobs = new Map<string, ArmedTask>();
  private started = false;

  constructor(manager: ServerManager) {
    this.manager = manager;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    for (const task of this.manager.store.listTasks()) {
      if (task.enabled) this.armTask(task, false);
    }
    for (const server of this.manager.store.listServers()) {
      this.refreshServerJobs(server.id);
    }
    // Keep metric history bounded (7 days).
    try {
      this.manager.store.pruneMetrics(Date.now() - 7 * 24 * 60 * 60 * 1000);
    } catch {
      // ignore maintenance failures
    }
  }

  stop(): void {
    this.started = false;
    for (const armed of this.taskJobs.values()) this.clearArmed(armed);
    this.taskJobs.clear();
    for (const job of this.autoBackupJobs.values()) job.stop();
    this.autoBackupJobs.clear();
    for (const armed of this.restartJobs.values()) this.clearArmed(armed);
    this.restartJobs.clear();
  }

  private clearArmed(armed: ArmedTask): void {
    try {
      armed.job.stop();
    } catch {
      // ignore
    }
    for (const t of armed.warnings) clearTimeout(t);
  }

  private armWarnings(job: Cron, onWarning: (minutes: number) => void): NodeJS.Timeout[] {
    const timers: NodeJS.Timeout[] = [];
    const next = job.nextRun();
    if (!next) return timers;
    for (const minutes of [5, 1]) {
      const delay = next.getTime() - minutes * 60_000 - Date.now();
      if (delay > 500) {
        const t = setTimeout(() => onWarning(minutes), delay);
        t.unref?.();
        timers.push(t);
      }
    }
    return timers;
  }

  private armTask(task: ScheduleTask, emit = true): void {
    const old = this.taskJobs.get(task.id);
    if (old) this.clearArmed(old);
    this.taskJobs.delete(task.id);
    if (!task.enabled) {
      if (emit) this.manager.emitEvent({ type: 'schedules', data: { serverId: task.serverId } });
      return;
    }
    try {
      const job = new Cron(task.cron, { protect: true }, () => {
        void this.executeTask(task.id, false);
      });
      const warnings =
        task.kind === 'restart'
          ? this.armWarnings(job, (minutes) => this.manager.sendRestartWarning(task.serverId, minutes))
          : [];
      this.taskJobs.set(task.id, { job, warnings });
    } catch (e) {
      this.manager.logger.warn('scheduler', `Task ${task.id} could not be scheduled: ${errorMessage(e)}`);
    }
    if (emit) this.manager.emitEvent({ type: 'schedules', data: { serverId: task.serverId } });
  }

  /** Re-arms automatic backups and periodic restarts for one server. */
  refreshServerJobs(serverId: string): void {
    const oldAuto = this.autoBackupJobs.get(serverId);
    if (oldAuto) oldAuto.stop();
    this.autoBackupJobs.delete(serverId);
    const oldRestart = this.restartJobs.get(serverId);
    if (oldRestart) this.clearArmed(oldRestart);
    this.restartJobs.delete(serverId);
    if (!this.started) return;
    const server = this.manager.store.getServer(serverId);
    if (!server) return;

    if (server.autoBackup.enabled && server.installed) {
      try {
        const job = new Cron(autoBackupCron(server.autoBackup.everyHours), { protect: true }, () => {
          void this.executeAutoBackup(serverId);
        });
        this.autoBackupJobs.set(serverId, job);
      } catch (e) {
        this.manager.logger.warn('scheduler', `Auto backup for ${serverId} could not be scheduled: ${errorMessage(e)}`);
      }
    }

    if (server.restartEveryHours > 0 && server.installed) {
      try {
        const job = new Cron(periodicRestartCron(server.restartEveryHours), { protect: true }, () => {
          void this.executePeriodicRestart(serverId);
        });
        const warnings = this.armWarnings(job, (minutes) => this.manager.sendRestartWarning(serverId, minutes));
        this.restartJobs.set(serverId, { job, warnings });
      } catch (e) {
        this.manager.logger.warn('scheduler', `Periodic restart for ${serverId} could not be scheduled: ${errorMessage(e)}`);
      }
    }
  }

  private async executeAutoBackup(serverId: string): Promise<void> {
    try {
      const server = this.manager.store.getServer(serverId);
      if (!server || !server.autoBackup.enabled) return;
      await this.manager.createBackup(serverId, { name: 'Automatic backup', note: 'Automatic backup' });
      await this.manager.pruneBackups(serverId, server.autoBackup.maxBackups);
    } catch (e) {
      const message = errorMessage(e);
      this.manager.logger.error('scheduler', `Automatic backup failed for ${serverId}: ${message}`);
      this.manager.activity('backup_failed', `Automatic backup failed: ${message}`, serverId);
      this.manager.notify({ type: 'schedule', title: 'Automatic backup failed', body: message, serverId });
    }
  }

  private async executePeriodicRestart(serverId: string): Promise<void> {
    try {
      const runtime = this.manager.getRuntime(serverId);
      if (runtime.status !== 'online' && runtime.status !== 'starting') return;
      await this.manager.gracefulRestart(serverId, 'Scheduled restart');
    } catch (e) {
      const message = errorMessage(e);
      this.manager.logger.error('scheduler', `Periodic restart failed for ${serverId}: ${message}`);
      this.manager.activity('restart_failed', `Scheduled restart failed: ${message}`, serverId);
      this.manager.notify({ type: 'schedule', title: 'Scheduled restart failed', body: message, serverId });
    }
  }

  // ------------------------------------------------------------ task CRUD

  createTask(serverId: string, input: ScheduleTaskInput): ScheduleTask {
    const server = this.manager.store.getServer(serverId);
    if (!server) throw err.notFound('Server');
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name || name.length > 80) throw err.invalid('Give the task a name (maximum 80 characters).');
    if (!KINDS.includes(input.kind)) throw err.invalid('Choose a valid task type.');
    const { cron, nextRun } = validateCronExpression(input.cron);
    if (!nextRun) throw err.invalid('This schedule will never run. Check the schedule fields.');
    const payload = this.validatePayload(input.kind, input.payload ?? {});
    const task: ScheduleTask = {
      id: generateId('tsk_'),
      serverId,
      name,
      kind: input.kind,
      cron,
      payload,
      enabled: input.enabled !== false,
      lastRunAt: null,
      lastResult: null,
      createdAt: new Date().toISOString(),
    };
    this.manager.store.insertTask(task);
    this.armTask(task);
    this.manager.activity('schedule_created', `Scheduled task "${name}" created (${describeCron(cron)})`, serverId);
    return task;
  }

  private validatePayload(kind: ScheduleTaskKind, payload: Record<string, unknown>): Record<string, unknown> {
    if (kind === 'command') {
      const command = validateMinecraftCommand(payload.command);
      return { command };
    }
    if (kind === 'announce') {
      const message = typeof payload.message === 'string' ? payload.message.replace(/[\r\n\0]/g, ' ').trim() : '';
      if (!message) throw err.invalid('Enter the announcement text.');
      if (message.length > 250) throw err.invalid('The announcement is too long (maximum 250 characters).');
      return { message };
    }
    return {};
  }

  updateTask(taskId: string, input: Partial<ScheduleTaskInput>): ScheduleTask {
    const existing = this.manager.store.getTask(taskId);
    if (!existing) throw err.notFound('Task');
    const patch: Partial<ScheduleTask> = {};
    if (input.name !== undefined) {
      const name = String(input.name).trim();
      if (!name || name.length > 80) throw err.invalid('Give the task a name (maximum 80 characters).');
      patch.name = name;
    }
    if (input.kind !== undefined) {
      if (!KINDS.includes(input.kind)) throw err.invalid('Choose a valid task type.');
      patch.kind = input.kind;
    }
    if (input.cron !== undefined) {
      patch.cron = validateCronExpression(input.cron).cron;
    }
    if (input.payload !== undefined) {
      patch.payload = this.validatePayload((patch.kind ?? existing.kind) as ScheduleTaskKind, input.payload);
    }
    if (input.enabled !== undefined) patch.enabled = Boolean(input.enabled);
    this.manager.store.updateTask(taskId, patch);
    const updated = this.manager.store.getTask(taskId)!;
    this.armTask(updated);
    return updated;
  }

  deleteTask(taskId: string): void {
    const existing = this.manager.store.getTask(taskId);
    if (!existing) throw err.notFound('Task');
    const armed = this.taskJobs.get(taskId);
    if (armed) this.clearArmed(armed);
    this.taskJobs.delete(taskId);
    this.manager.store.deleteTask(taskId);
    this.manager.emitEvent({ type: 'schedules', data: { serverId: existing.serverId } });
    this.manager.activity('schedule_deleted', `Scheduled task "${existing.name}" deleted`, existing.serverId);
  }

  listTasks(serverId: string): ScheduleTaskView[] {
    return this.manager.store.listTasks(serverId).map((task) => this.toView(task));
  }

  private toView(task: ScheduleTask): ScheduleTaskView {
    let nextRunAt: string | null = null;
    try {
      const job = new Cron(task.cron, { paused: true }, () => undefined);
      const next = job.nextRun();
      nextRunAt = next ? next.toISOString() : null;
      job.stop();
    } catch {
      nextRunAt = null;
    }
    return { ...task, nextRunAt, humanSchedule: describeCron(task.cron) };
  }

  /** Runs a task immediately (also used by the "Run now" button). */
  async executeTask(taskId: string, manual: boolean): Promise<{ ok: boolean; message: string }> {
    const task = this.manager.store.getTask(taskId);
    if (!task) throw err.notFound('Task');
    const server = this.manager.store.getServer(task.serverId);
    if (!server) {
      this.manager.store.updateTask(taskId, { lastRunAt: new Date().toISOString(), lastResult: 'Failed: server not found' });
      return { ok: false, message: 'Server not found.' };
    }
    let ok = true;
    let result: string;
    try {
      switch (task.kind) {
        case 'restart': {
          const status = this.manager.getRuntime(server.id).status;
          if (status !== 'online' && status !== 'starting') {
            result = 'Server is not running; nothing to restart.';
          } else {
            await this.manager.gracefulRestart(server.id, 'Scheduled restart');
            result = 'Server restarted.';
          }
          break;
        }
        case 'backup': {
          await this.manager.createBackup(server.id, { name: 'Scheduled backup', note: task.name });
          await this.manager.pruneBackups(server.id, server.autoBackup.maxBackups);
          result = 'Backup created.';
          break;
        }
        case 'command': {
          if (!String(task.payload.command ?? '').trim()) throw err.invalid('No command is set for this task.');
          const command = validateMinecraftCommand(task.payload.command);
          await this.manager.sendCommand(server.id, command);
          result = `Command sent: ${command}`;
          break;
        }
        case 'announce': {
          const message = String(task.payload.message ?? '').trim();
          if (!message) throw err.invalid('No announcement text is set for this task.');
          await this.manager.sendCommand(server.id, `say ${message}`);
          result = 'Announcement sent.';
          break;
        }
        case 'start': {
          const status = this.manager.getRuntime(server.id).status;
          if (status === 'online' || status === 'starting') {
            result = 'Server is already running.';
          } else {
            await this.manager.startServer(server.id);
            result = 'Server started.';
          }
          break;
        }
        case 'stop': {
          await this.manager.stopServer(server.id);
          result = 'Server stopped.';
          break;
        }
        default:
          throw err.invalid('Unknown task type.');
      }
    } catch (e) {
      ok = false;
      const message = errorMessage(e);
      result = `Failed: ${message}`;
      this.manager.notify({ type: 'schedule', title: 'Scheduled task failed', body: `${task.name}: ${message}`, serverId: server.id });
    }
    const now = new Date().toISOString();
    this.manager.store.updateTask(taskId, { lastRunAt: now, lastResult: result });
    this.manager.emitEvent({ type: 'schedules', data: { serverId: server.id } });
    this.manager.activity('schedule_run', `${manual ? 'Ran' : 'Scheduled'} task "${task.name}": ${result}`, server.id);
    return { ok, message: result };
  }

  /** Computes the next run time of a task pattern for display. */
  nextRunFor(cron: string): string | null {
    try {
      const job = new Cron(cron, { paused: true }, () => undefined);
      const next = job.nextRun();
      job.stop();
      return next ? next.toISOString() : null;
    } catch {
      return null;
    }
  }
}

export { NomaError };
