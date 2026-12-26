import { useEffect, useState, type ReactNode } from 'react';
import type { ScheduleTaskInput, ScheduleTaskKind, ScheduleTaskView } from '@noma/shared';
import { apiDelete, apiGet, apiPatch, apiPost, errorText, useLoad, useNomaEvent } from '../api';
import { useApp } from '../app-context';
import { Badge, Btn, Card, Empty, ErrorNote, Field, Modal, Notice, Spinner, Toggle, toast, when } from '../ui';

const KINDS: Array<{ id: ScheduleTaskKind; label: string; hint: string }> = [
  { id: 'backup', label: 'Create backup', hint: 'Runs a real backup of the server files.' },
  { id: 'restart', label: 'Restart server', hint: 'Sends warnings, stops gracefully and starts again.' },
  { id: 'stop', label: 'Stop server', hint: 'Sends warnings and stops the server gracefully.' },
  { id: 'start', label: 'Start server', hint: 'Starts the server if it is not running.' },
  { id: 'command', label: 'Run Minecraft command', hint: 'For example: save-all or weather clear.' },
  { id: 'announce', label: 'Send announcement', hint: 'Shows a message to all players with a server message.' },
];

type Freq = 'daily' | 'weekly' | 'hours' | 'minutes' | 'once' | 'custom';
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function buildCron(freq: Freq, p: { time: string; day: number; interval: number; once: string; custom: string }): string {
  const [hh, mm] = (p.time || '04:00').split(':').map((n) => Math.max(0, Number(n) || 0));
  if (freq === 'daily') return `${mm} ${hh} * * *`;
  if (freq === 'weekly') return `${mm} ${hh} * * ${p.day}`;
  if (freq === 'hours') return `0 */${Math.max(1, Math.min(23, p.interval))} * * *`;
  if (freq === 'minutes') return `*/${Math.max(1, Math.min(59, p.interval))} * * * *`;
  if (freq === 'once') {
    const d = new Date(p.once);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getMinutes()} ${d.getHours()} ${d.getDate()} ${d.getMonth() + 1} *`;
  }
  return p.custom.trim();
}

export function SchedulesPage(): ReactNode {
  const app = useApp();
  const selected = app.selected!;
  const server = selected.server;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [modal, setModal] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ScheduleTaskView | null>(null);

  const [name, setName] = useState('');
  const [kind, setKind] = useState<ScheduleTaskKind>('backup');
  const [freq, setFreq] = useState<Freq>('daily');
  const [time, setTime] = useState('04:00');
  const [day, setDay] = useState(0);
  const [interval, setIntervalValue] = useState(6);
  const [once, setOnce] = useState('');
  const [custom, setCustom] = useState('0 4 * * *');
  const [command, setCommand] = useState('');
  const [message, setMessage] = useState('');
  const [restartEvery, setRestartEvery] = useState(server.restartEveryHours);

  const tasks = useLoad<{ tasks: ScheduleTaskView[] }>(() => apiGet(`/api/servers/${server.id}/schedules`), [server.id, app.tick]);
  useNomaEvent((event) => {
    if (event.type === 'schedules' && (event.data.serverId === server.id || event.data.serverId === null)) void tasks.reload();
    if (event.type === 'server:status' && event.data.serverId === server.id) void tasks.reload();
  });

  useEffect(() => {
    setRestartEvery(server.restartEveryHours);
  }, [server.restartEveryHours]);

  const cron = buildCron(freq, { time, day, interval, once, custom });
  const payloadOk = kind === 'command' ? command.trim().length > 0 : kind === 'announce' ? message.trim().length > 0 : true;
  const nameOk = name.trim().length > 0;

  const openCreate = () => {
    const now = new Date(Date.now() + 3600_000);
    const pad = (n: number) => String(n).padStart(2, '0');
    setOnce(`${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`);
    setModal(true);
    setError(null);
  };

  const create = async () => {
    setBusy('create');
    setError(null);
    try {
      const payload: Record<string, unknown> = {};
      if (kind === 'command') payload.command = command.trim();
      if (kind === 'announce') payload.message = message.trim();
      if (freq === 'once') {
        const d = new Date(once);
        if (d.getFullYear() > new Date().getFullYear()) {
          throw new Error('One-time schedules can only be set for the current year (cron has no year field). Use "Custom cron" or a daily schedule for dates further away.');
        }
        if (d.getTime() < Date.now()) throw new Error('Choose a date and time in the future.');
      }
      const input: ScheduleTaskInput = { name: name.trim(), kind, cron, payload, enabled: true };
      await apiPost(`/api/servers/${server.id}/schedules`, input);
      toast('Scheduled task created.', 'success');
      setModal(false);
      setName('');
      setCommand('');
      setMessage('');
      await tasks.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const toggle = async (task: ScheduleTaskView, enabled: boolean) => {
    setError(null);
    try {
      await apiPatch(`/api/schedules/${task.id}`, { enabled });
      await tasks.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };

  const runNow = async (task: ScheduleTaskView) => {
    setBusy(`run:${task.id}`);
    setError(null);
    try {
      const res = await apiPost<{ ok: boolean; message: string }>(`/api/schedules/${task.id}/run`, {}, 20 * 60_000);
      toast(res.message || (res.ok ? 'Task finished.' : 'Task failed.'), res.ok ? 'success' : 'error');
      await tasks.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!deleteTarget) return;
    setBusy('delete');
    setError(null);
    try {
      await apiDelete(`/api/schedules/${deleteTarget.id}`);
      toast('Scheduled task deleted.', 'info');
      setDeleteTarget(null);
      await tasks.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const savePeriodicRestart = async () => {
    setBusy('periodic');
    setError(null);
    try {
      await apiPatch(`/api/servers/${server.id}`, { restartEveryHours: restartEvery });
      toast(restartEvery > 0 ? `Server will restart every ${restartEvery} hours.` : 'Periodic restarts turned off.', 'success');
      await app.reloadServers();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const list = tasks.data?.tasks ?? [];

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-title">Schedules</div>
          <div className="page-sub">Tasks are stored in the Noma database and run by the local service, also after Noma or the computer restarts.</div>
        </div>
        <div className="row gap8 wrap">
          <Btn small onClick={() => void tasks.reload()} disabled={tasks.loading}>
            Refresh
          </Btn>
          <Btn small variant="primary" onClick={openCreate}>
            New scheduled task
          </Btn>
        </div>
      </div>

      {error && !modal ? <ErrorNote message={error} /> : null}
      {tasks.error ? <ErrorNote message={tasks.error} onRetry={() => void tasks.reload()} /> : null}

      <Card title="Scheduled tasks" subtitle="Cron expressions use five fields: minute hour day-of-month month day-of-week.">
        {tasks.loading && !tasks.data ? (
          <Spinner label="Loading schedules..." />
        ) : list.length === 0 ? (
          <Empty title="No scheduled tasks yet">
            <p>Common examples: a backup every day at 04:00, a restart every Sunday at 05:00, or an announcement every hour.</p>
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Task</th>
                  <th>Schedule</th>
                  <th>Next run</th>
                  <th>Last run</th>
                  <th>Enabled</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {list.map((t) => (
                  <tr key={t.id}>
                    <td>
                      <strong>{t.name}</strong>
                      <div className="small muted">
                        <Badge level="accent">{KINDS.find((k) => k.id === t.kind)?.label ?? t.kind}</Badge>
                        {typeof t.payload.command === 'string' ? (
                          <span className="mono"> {t.payload.command}</span>
                        ) : typeof t.payload.message === 'string' ? (
                          <span> "{t.payload.message}"</span>
                        ) : null}
                      </div>
                    </td>
                    <td className="small">
                      {t.humanSchedule}
                      <div className="mono faint">{t.cron}</div>
                    </td>
                    <td className="small" style={{ whiteSpace: 'nowrap' }}>
                      {t.enabled ? when(t.nextRunAt) : <span className="faint">paused</span>}
                    </td>
                    <td className="small muted">
                      {t.lastRunAt ? (
                        <>
                          {when(t.lastRunAt)}
                          {t.lastResult ? <div className="faint">{t.lastResult}</div> : null}
                        </>
                      ) : (
                        'not run yet'
                      )}
                    </td>
                    <td>
                      <Toggle checked={t.enabled} onChange={(v) => void toggle(t, v)} />
                    </td>
                    <td>
                      <div className="actions-cell">
                        <Btn small disabled={busy !== null} onClick={() => void runNow(t)}>
                          {busy === `run:${t.id}` ? 'Running...' : 'Run now'}
                        </Btn>
                        <Btn small variant="danger" onClick={() => setDeleteTarget(t)}>
                          Delete
                        </Btn>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Restart every X hours" subtitle="A simple periodic restart. Noma warns players 5 minutes and 1 minute before the restart, then stops the server gracefully and starts it again.">
        <div className="row gap8 wrap" style={{ alignItems: 'flex-end' }}>
          <Field label="Restart interval" style={{ marginBottom: 0, minWidth: 200 }}>
            <select className="input" value={restartEvery} onChange={(e) => setRestartEvery(Number(e.target.value))}>
              <option value={0}>Off</option>
              {Array.from({ length: 24 }, (_, i) => i + 1).map((h) => (
                <option key={h} value={h}>
                  Every {h} hour{h === 1 ? '' : 's'}
                </option>
              ))}
            </select>
          </Field>
          <Btn variant="primary" disabled={restartEvery === server.restartEveryHours || busy !== null} onClick={() => void savePeriodicRestart()}>
            Save
          </Btn>
          {server.restartEveryHours > 0 && !selected.runtime.restartAt ? <span className="small muted">Next restart is planned after the next server start.</span> : null}
          {selected.runtime.restartAt ? <Badge level="warn">Next restart at {when(selected.runtime.restartAt)}</Badge> : null}
        </div>
      </Card>

      {modal ? (
        <Modal
          title="New scheduled task"
          onClose={() => (busy === 'create' ? undefined : setModal(false))}
          width={620}
          footer={
            <>
              <Btn onClick={() => setModal(false)} disabled={busy === 'create'}>
                Cancel
              </Btn>
              <Btn variant="primary" disabled={busy === 'create' || !cron || !nameOk || !payloadOk} onClick={() => void create()}>
                {busy === 'create' ? 'Creating...' : 'Create task'}
              </Btn>
            </>
          }
        >
          {error ? <ErrorNote message={error} /> : null}
          <Field label="Task name">
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="For example: Nightly backup" />
          </Field>
          <Field label="What should happen?" hint={KINDS.find((k) => k.id === kind)?.hint}>
            <select
              className="input"
              value={kind}
              onChange={(e) => {
                const k = e.target.value as ScheduleTaskKind;
                setKind(k);
                if (!name.trim()) setName(k === 'backup' ? 'Automatic backup' : k === 'restart' ? 'Automatic restart' : '');
              }}
            >
              {KINDS.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.label}
                </option>
              ))}
            </select>
          </Field>
          {kind === 'command' ? (
            <Field label="Minecraft command" hint="Only Minecraft console commands are allowed. OS commands are rejected.">
              <input className="input" value={command} onChange={(e) => setCommand(e.target.value)} maxLength={200} placeholder="save-all" />
            </Field>
          ) : null}
          {kind === 'announce' ? (
            <Field label="Announcement text" hint="Shown to online players as a server message.">
              <input className="input" value={message} onChange={(e) => setMessage(e.target.value)} maxLength={250} placeholder="Backup starts in 5 minutes" />
            </Field>
          ) : null}

          <Field label="When should it run?">
            <select className="input" value={freq} onChange={(e) => setFreq(e.target.value as Freq)}>
              <option value="daily">Every day at a time</option>
              <option value="weekly">Every week on a day and time</option>
              <option value="hours">Every N hours</option>
              <option value="minutes">Every N minutes</option>
              <option value="once">One time at a date and time</option>
              <option value="custom">Custom cron expression</option>
            </select>
          </Field>

          {freq === 'daily' || freq === 'weekly' ? (
            <div className="row gap12 wrap">
              <Field label="Time (24-hour)" style={{ marginBottom: 8 }}>
                <input className="input" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
              </Field>
              {freq === 'weekly' ? (
                <Field label="Day of week" style={{ marginBottom: 8 }}>
                  <select className="input" value={day} onChange={(e) => setDay(Number(e.target.value))}>
                    {DAY_NAMES.map((d, i) => (
                      <option key={d} value={i}>
                        {d}
                      </option>
                    ))}
                  </select>
                </Field>
              ) : null}
            </div>
          ) : null}
          {freq === 'hours' || freq === 'minutes' ? (
            <Field label={freq === 'hours' ? 'Every N hours' : 'Every N minutes'}>
              <input className="input" type="number" min={1} max={freq === 'hours' ? 23 : 59} value={interval} onChange={(e) => setIntervalValue(Math.max(1, Math.min(freq === 'hours' ? 23 : 59, Number(e.target.value) || 1)))} />
            </Field>
          ) : null}
          {freq === 'once' ? (
            <Field label="Date and time" hint="One-time schedules work for the current year (cron expressions have no year field).">
              <input className="input" type="datetime-local" value={once} onChange={(e) => setOnce(e.target.value)} />
            </Field>
          ) : null}
          {freq === 'custom' ? (
            <Field label="Cron expression" hint="Five fields separated by spaces: minute hour day-of-month month day-of-week. Example: 30 3 * * 1 = Monday 03:30.">
              <input className="input mono" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="0 4 * * *" />
            </Field>
          ) : null}
          <Notice level="info">
            <span className="small">
              The task runs on this computer at <span className="mono">{cron || '—'}</span> (local time). Tasks run while the Noma local service is running, and are not forgotten after a restart.
            </span>
          </Notice>
        </Modal>
      ) : null}

      {deleteTarget ? (
        <Modal
          title={`Delete scheduled task "${deleteTarget.name}"?`}
          onClose={() => setDeleteTarget(null)}
          footer={
            <>
              <Btn onClick={() => setDeleteTarget(null)} disabled={busy === 'delete'}>
                Cancel
              </Btn>
              <Btn variant="danger" onClick={() => void remove()} disabled={busy === 'delete'}>
                {busy === 'delete' ? 'Deleting...' : 'Delete task'}
              </Btn>
            </>
          }
        >
          <p style={{ marginTop: 0 }}>The task is removed from the schedule and will not run again. Existing backups and logs are not affected.</p>
        </Modal>
      ) : null}
    </>
  );
}
