import { useState, type ReactNode } from 'react';
import type { ActivityLogRecord, ConnectivityTestResult, ExternalAccessView, ServerRecord, ServerUpdateInput, UpdateApplyResult, UpdateCandidate, UpdateCheckResult } from '@noma/shared';
import { SERVER_TYPE_LABELS, formatBytes, formatDuration } from '@noma/shared';
import { apiGet, apiPatch, apiPost, errorText, useLoad } from '../api';
import { useApp } from '../app-context';
import { Badge, Btn, Card, CopyBtn, ErrorNote, Field, Modal, Notice, Stat, StatusBadge, StatusBlock, TestResult, Toggle, toast, when } from '../ui';

export function OverviewPage(): ReactNode {
  const app = useApp();
  const selected = app.selected!;
  const server = selected.server;
  const runtime = selected.runtime;
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [logModal, setLogModal] = useState<{ title: string; content: string } | null>(null);
  const [updates, setUpdates] = useState<UpdateCheckResult | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [applyTarget, setApplyTarget] = useState<UpdateCandidate | null>(null);
  const [applying, setApplying] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState(server.name);
  const [editJava, setEditJava] = useState(server.javaPath);
  const [editMemory, setEditMemory] = useState(String(server.memoryMb));
  const [editJvm, setEditJvm] = useState(server.jvmArgs.join(' '));
  const [editAutoRestart, setEditAutoRestart] = useState(server.autoRestart);
  const [savingEdit, setSavingEdit] = useState(false);
  const [extTest, setExtTest] = useState<ConnectivityTestResult | null>(null);
  const [extTesting, setExtTesting] = useState(false);

  const external = useLoad<ExternalAccessView>(() => apiGet(`/api/servers/${server.id}/external-access`, 40_000), [server.id, server.port, server.updatedAt, runtime.status], { pollMs: 5000 });

  const testExternal = async () => {
    setExtTesting(true);
    setError(null);
    try {
      setExtTest(await apiPost<ConnectivityTestResult>(`/api/servers/${server.id}/external-access/test`, {}, 40_000));
      await external.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setExtTesting(false);
    }
  };

  const activity = useLoad<{ activity: ActivityLogRecord[] }>(
    () => apiGet(`/api/activity?serverId=${encodeURIComponent(server.id)}&limit=12`),
    [server.id, server.updatedAt, runtime.status],
  );

  const running = runtime.status === 'online' || runtime.status === 'starting';
  const isBedrock = server.type === 'bedrock';

  const act = async (action: 'start' | 'stop' | 'force-stop' | 'restart' | 'install') => {
    setBusy(action);
    setError(null);
    try {
      await apiPost(`/api/servers/${server.id}/${action}`, {}, action === 'install' ? 45 * 60_000 : action === 'start' ? 90_000 : 5 * 60_000);
      await app.reloadServers();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const viewCrashReport = async () => {
    try {
      const res = await apiGet<{ report: { kind: string; file: string; content: string } | null }>(`/api/servers/${server.id}/crash-report`);
      setLogModal({ title: res.report ? `${res.report.kind.replace('-', ' ')} — ${res.report.file}` : 'Crash report', content: res.report?.content ?? 'No crash report or log file was found.' });
    } catch (e) {
      setError(errorText(e));
    }
  };

  const viewLatestLog = async () => {
    try {
      const res = await apiGet<{ log: { file: string; content: string } | null }>(`/api/servers/${server.id}/latest-log`);
      setLogModal({ title: res.log ? `Latest log — ${res.log.file}` : 'Latest log', content: res.log?.content ?? 'logs/latest.log was not found. Start the server once to create it.' });
    } catch (e) {
      setError(errorText(e));
    }
  };

  const checkUpdates = async () => {
    setCheckingUpdates(true);
    setError(null);
    try {
      setUpdates(await apiGet<UpdateCheckResult>(`/api/servers/${server.id}/updates`, 120_000));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setCheckingUpdates(false);
    }
  };

  const applyUpdate = async () => {
    if (!applyTarget) return;
    setApplying(true);
    setError(null);
    try {
      const res = await apiPost<UpdateApplyResult>(`/api/servers/${server.id}/updates/apply`, { kind: applyTarget.kind, id: applyTarget.id }, 45 * 60_000);
      toast(res.message, 'success');
      setApplyTarget(null);
      setUpdates(null);
      await app.reloadServers();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setApplying(false);
    }
  };

  const candidates: UpdateCandidate[] = updates
    ? [updates.serverSoftware, updates.minecraft, ...updates.mods, ...updates.plugins].filter((c): c is UpdateCandidate => c !== null)
    : [];

  return (
    <>
      <div className="page-head">
        <div>
          <div className="row gap8 wrap">
            <div className="page-title">{server.name}</div>
            <StatusBadge status={runtime.status} />
          </div>
          <div className="page-sub">
            {server.type === 'bedrock' ? 'Minecraft Bedrock' : 'Minecraft Java'} · {SERVER_TYPE_LABELS[server.type]} {server.mcVersion}
            {server.loaderVersion ? ` · loader ${server.loaderVersion}` : ''} {server.build ? `· build ${server.build}` : ''} · {server.type === 'bedrock' ? 'UDP' : 'TCP'}
          </div>
        </div>
        <div className="row gap8 wrap">
          {!server.installed && !runtime.installing ? (
            <Btn variant="primary" disabled={busy !== null} onClick={() => void act('install')}>
              {busy === 'install' ? 'Installing...' : 'Install server software'}
            </Btn>
          ) : running ? (
            <>
              <Btn disabled={busy !== null} onClick={() => void act('restart')}>
                Restart
              </Btn>
              <Btn disabled={busy !== null} onClick={() => void act('stop')}>
                Stop
              </Btn>
              <Btn variant="danger" disabled={busy !== null} onClick={() => void act('force-stop')} title="Stop immediately without waiting for a save">
                Force stop
              </Btn>
            </>
          ) : (
            <Btn variant="primary" disabled={busy !== null || runtime.installing || !server.installed} onClick={() => void act('start')}>
              {runtime.installing ? 'Installing...' : 'Start'}
            </Btn>
          )}
          <Btn
            variant="ghost"
            onClick={() => {
              setEditName(server.name);
              setEditJava(server.javaPath);
              setEditMemory(String(server.memoryMb));
              setEditJvm(server.jvmArgs.join(' '));
              setEditAutoRestart(server.autoRestart);
              setError(null);
              setEditOpen(true);
            }}
          >
            Server settings
          </Btn>
          <Btn variant="ghost" onClick={() => app.navigate('console')}>
            Console
          </Btn>
        </div>
      </div>

      {error ? <ErrorNote message={error} /> : null}

      {runtime.installing ? (
        <Notice level="info">{runtime.installMessage ?? 'Installing server software...'} The page updates when the installation finishes.</Notice>
      ) : null}

      {runtime.lastError && !runtime.crash ? <ErrorNote message={runtime.lastError} /> : null}

      {!server.eulaAccepted ? (
        <Notice level="warn">
          <div className="row between wrap gap8">
            <span>The Minecraft EULA has not been accepted for this server, so it cannot start. Noma never accepts it without your confirmation.</span>
            <Btn
              small
              variant="primary"
              onClick={() => {
                void apiPost<{ server: ServerRecord }>(`/api/servers/${server.id}/eula`, { accepted: true })
                  .then(async () => {
                    toast('EULA accepted.', 'success');
                    await app.reloadServers();
                  })
                  .catch((e: unknown) => toast(errorText(e), 'error'));
              }}
            >
              Accept EULA
            </Btn>
          </div>
        </Notice>
      ) : null}

      {runtime.crash ? (
        <Card title="Server stopped unexpectedly" style={{ borderColor: 'var(--red)' }}>
          <p style={{ marginTop: 0 }}>{runtime.crash.summary}</p>
          <p className="small muted">
            Exit code: {runtime.crash.exitCode ?? 'unknown'} · at {when(runtime.crash.at)}
          </p>
          <div className="small muted" style={{ marginBottom: 8 }}>
            Possible causes:
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
              <li>Out of memory</li>
              {!isBedrock ? (
                <>
                  <li>Java crash</li>
                  <li>Mod crash</li>
                </>
              ) : null}
              <li>Server software crash</li>
            </ul>
          </div>
          {runtime.crash.details.length > 0 ? (
            <ul className="small" style={{ margin: '0 0 10px', paddingLeft: 18 }}>
              {runtime.crash.details.map((d, i) => (
                <li key={i}>{d}</li>
              ))}
            </ul>
          ) : null}
          <div className="row gap8 wrap">
            <Btn small onClick={() => void viewCrashReport()}>
              View Crash Report
            </Btn>
            <Btn small onClick={() => void viewLatestLog()}>
              View Latest Log
            </Btn>
            <Btn small variant="primary" disabled={busy !== null} onClick={() => void act('start')}>
              Restart Server
            </Btn>
            {server.autoRestart ? (
              <Btn
                small
                onClick={() => {
                  void apiPatch(`/api/servers/${server.id}`, { autoRestart: false })
                    .then(async () => {
                      toast('Auto-restart disabled.', 'info');
                      await app.reloadServers();
                    })
                    .catch((e: unknown) => toast(errorText(e), 'error'));
                }}
              >
                Disable Auto-Restart
              </Btn>
            ) : null}
          </div>
        </Card>
      ) : null}

      {runtime.restartAt ? (
        <Notice level="warn">
          Scheduled restart at {new Date(runtime.restartAt).toLocaleTimeString()} ({runtime.restartReason ?? 'scheduled'}). Players get a warning before the restart.
        </Notice>
      ) : null}

      <Card title="Live status">
        <div className="stats-row">
          <Stat label="Players" value={`${runtime.playersOnline.length}${runtime.playersMax ? ` / ${runtime.playersMax}` : ''}`} hint={runtime.playersOnline.join(', ') || 'none online'} />
          <Stat label="TPS" value={runtime.tps === null ? '—' : runtime.tps.toFixed(2)} hint={isBedrock ? 'not reported by Bedrock' : runtime.tps === null ? 'reported by Paper/Purpur' : 'max 20.0'} />
          <Stat label="RAM" value={runtime.ramMb === null ? '—' : `${Math.round(runtime.ramMb)} MB`} hint={isBedrock ? 'process memory' : `limit ${formatBytes(server.memoryMb * 1024 * 1024)}`} />
          <Stat label="CPU" value={runtime.cpuPercent === null ? '—' : `${runtime.cpuPercent.toFixed(1)}%`} hint="of this computer" />
          <Stat
            label="Uptime"
            value={runtime.uptimeSeconds === null ? '—' : formatDuration(Math.max(0, Math.round(runtime.uptimeSeconds)))}
            hint={runtime.pid ? `PID ${runtime.pid}` : 'not running'}
          />
          <Stat label="Restarts" value={server.restartCount} hint={`${server.crashCount} crashes recorded`} />
        </div>
      </Card>

      <Card
        title="External access"
        subtitle="Let players join from outside your network"
        actions={
          <Btn small onClick={() => app.navigate('external')}>
            Manage external access
          </Btn>
        }
      >
        {external.data ? (
          <>
            <div className="row between wrap gap12">
              <div className="col gap8">
                <div className="row gap8 wrap">
                  <StatusBlock status={external.data.connected ? 'online' : 'stopped'} />
                  <strong>{external.data.statusLine}</strong>
                  <span className="small muted">
                    {external.data.config?.method ? `Method: ${external.data.config.method === 'port_forwarding' ? 'Port forwarding' : external.data.config.method === 'relay' ? 'Noma Relay' : 'Tunnel'}` : 'Method not chosen'}
                  </span>
                </div>
                {external.data.tunnel?.state === 'reconnecting' || external.data.tunnel?.state === 'connecting' ? (
                  <div className="small muted">Reason: {external.data.tunnel.reason ?? 'Connecting...'}</div>
                ) : null}
                {external.data.tunnel?.state === 'error' && external.data.tunnel.reason ? <div className="small muted">Reason: {external.data.tunnel.reason}</div> : null}
                {external.data.config?.method === 'tunnel' || external.data.config?.method === 'relay' ? (
                  <div className="row gap8 wrap">
                    <span className="small faint">Latency</span>
                    <span className="mono small">{external.data.tunnel?.latencyMs === null || external.data.tunnel?.latencyMs === undefined ? '—' : `${external.data.tunnel.latencyMs} ms`}</span>
                    <span className="small faint">· Connected</span>
                    <span className="mono small">{external.data.tunnel?.connectedSeconds === null || external.data.tunnel?.connectedSeconds === undefined ? '—' : formatDuration(external.data.tunnel.connectedSeconds)}</span>
                    <span className="small faint">· Players</span>
                    <span className="mono small">{runtime.playersOnline.length}</span>
                  </div>
                ) : null}
              </div>
              <div className="col gap8" style={{ alignItems: 'flex-end' }}>
                {external.data.address ? (
                  <>
                    <div className="small faint">Players can join</div>
                    <div className="row gap8 wrap">
                      <span className="mono" style={{ fontSize: 16 }}>
                        {external.data.address.display}
                      </span>
                      <CopyBtn text={external.data.address.display} label="Copy address" />
                      <Btn small disabled={extTesting} onClick={() => void testExternal()}>
                        {extTesting ? 'Testing...' : 'Test connection'}
                      </Btn>
                    </div>
                    <Badge level={external.data.address.isPublic ? 'accent' : 'muted'}>{external.data.address.source}</Badge>
                  </>
                ) : (
                  <div className="row gap8 wrap">
                    <span className="small muted">No public address yet</span>
                    <Btn small disabled={extTesting} onClick={() => void testExternal()}>
                      {extTesting ? 'Testing...' : 'Test connection'}
                    </Btn>
                  </div>
                )}
              </div>
            </div>
            {extTest || external.data.connectivity ? <div style={{ marginTop: 10 }}><TestResult result={(extTest ?? external.data.connectivity)!} /></div> : null}
            {!external.data.address ? (
              <p className="small muted" style={{ marginBottom: 0 }}>
                {server.type === 'bedrock' ? (
                  <>
                    Choose Port forwarding (UDP) under Manage external access. Tunnel and Noma Relay are not available for Bedrock servers. Same-network players can always use the LAN address: <span className="mono">{external.data.lanAddress ?? '—'}</span>
                  </>
                ) : (
                  <>
                    Choose Port forwarding, Tunnel or Noma Relay under Manage external access. Same-network players can always use the LAN address: <span className="mono">{external.data.lanAddress ?? '—'}</span>
                  </>
                )}
              </p>
            ) : external.data.address.isPublic && external.data.lanAddress ? (
              <p className="small faint" style={{ marginBottom: 0 }}>
                LAN (same network only): <span className="mono">{external.data.lanAddress}</span>
              </p>
            ) : null}
          </>
        ) : external.error ? (
          <ErrorNote message={external.error} onRetry={() => void external.reload()} />
        ) : (
          <span className="muted small">Loading external access status...</span>
        )}
      </Card>

      <div className="grid2">
        <Card title="Server details">
          <dl className="kv">
            <dt>Edition</dt>
            <dd>{server.type === 'bedrock' ? 'Minecraft Bedrock' : 'Minecraft Java'}</dd>
            <dt>Software</dt>
            <dd>
              {SERVER_TYPE_LABELS[server.type]} {server.mcVersion}
            </dd>
            <dt>Protocol</dt>
            <dd>{server.type === 'bedrock' ? 'UDP' : 'TCP'}</dd>
            {server.type !== 'bedrock' ? (
              <>
                <dt>Java</dt>
                <dd className="break">
                  Java {server.javaMajor ?? '?'} — {server.javaPath}
                </dd>
              </>
            ) : null}
            {!isBedrock ? (
              <>
                <dt>Memory</dt>
                <dd>{formatBytes(server.memoryMb * 1024 * 1024)}</dd>
              </>
            ) : null}
            <dt>Port</dt>
            <dd>{server.port}</dd>
            <dt>Folder</dt>
            <dd className="break">
              <span className="mono">{server.dir}</span>{' '}
              <Btn small variant="ghost" onClick={() => void window.noma?.openPath(server.dir)}>
                Open folder
              </Btn>
            </dd>
            <dt>Auto-restart</dt>
            <dd>{server.autoRestart ? `On after a crash (max ${server.maxRestarts} in ${server.restartWindowMinutes} min, delay ${server.restartDelaySeconds}s)` : 'Off'}</dd>
            <dt>Scheduled restart</dt>
            <dd>{server.restartEveryHours > 0 ? `Every ${server.restartEveryHours} hours` : 'Not set'}</dd>
            <dt>Last exit</dt>
            <dd>{server.lastExitAt ? `${when(server.lastExitAt)} (code ${server.lastExitCode ?? 'unknown'})` : '—'}</dd>
          </dl>
          <div className="row gap8 wrap" style={{ marginTop: 10 }}>
            <Btn small onClick={() => app.navigate('health')}>
              Health &amp; diagnostics
            </Btn>
            <Btn small onClick={() => app.navigate('network')}>
              Network &amp; sharing
            </Btn>
            <Btn small onClick={() => app.navigate('schedules')}>
              Schedules
            </Btn>
          </div>
        </Card>

        <Card
          title="Updates"
          subtitle="Noma never updates a server automatically. Every update starts with a backup."
          actions={
            <Btn small onClick={() => void checkUpdates()} disabled={checkingUpdates}>
              {checkingUpdates ? 'Checking...' : 'Check for updates'}
            </Btn>
          }
        >
          {!updates ? (
            <p className="muted small" style={{ margin: 0 }}>
              Not checked yet. Check for updates compares this server with the official download services{isBedrock ? '' : ' and Modrinth'}. Applying an update stops the server, makes a safety backup, installs the new files and starts the server again if it was running.
            </p>
          ) : candidates.length === 0 ? (
            <Notice level="ok">
              <span className="small">Everything is up to date. Checked at {when(updates.checkedAt)}.</span>
            </Notice>
          ) : (
            <>
              {candidates.map((c) => (
                <div key={`${c.kind}:${c.id}`} className="server-card" style={{ marginBottom: 10 }}>
                  <div className="row between wrap gap8">
                    <div>
                      <strong>{c.name}</strong> <Badge level="accent">{c.kind}</Badge>
                      <div className="small muted">{c.notes}</div>
                    </div>
                    <Btn small variant="primary" disabled={!c.canApply || applying} title={c.applyBlockedReason ?? undefined} onClick={() => setApplyTarget(c)}>
                      Backup &amp; Update
                    </Btn>
                  </div>
                  <div className="small">
                    Current: <span className="mono">{c.current}</span> → Available: <span className="mono">{c.available}</span>
                  </div>
                  {!c.canApply && c.applyBlockedReason ? <div className="small faint">{c.applyBlockedReason}</div> : null}
                </div>
              ))}
              <p className="small faint">Checked at {when(updates.checkedAt)}.</p>
            </>
          )}
        </Card>
      </div>

      <Card title="Recent activity">
        {activity.data && activity.data.activity.length > 0 ? (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Event</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {activity.data.activity.map((a) => (
                  <tr key={a.id}>
                    <td className="small muted" style={{ whiteSpace: 'nowrap' }}>
                      {when(a.createdAt)}
                    </td>
                    <td>
                      <Badge>{a.type}</Badge>
                    </td>
                    <td>{a.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted small" style={{ marginTop: 0 }}>
            No activity recorded for this server yet.
          </p>
        )}
      </Card>

      {applyTarget ? (
        <Modal
          title={`Backup & update: ${applyTarget.name}`}
          onClose={() => (!applying ? setApplyTarget(null) : undefined)}
          footer={
            <>
              <Btn onClick={() => setApplyTarget(null)} disabled={applying}>
                Cancel
              </Btn>
              <Btn variant="primary" onClick={() => void applyUpdate()} disabled={applying}>
                {applying ? 'Updating... (backup first)' : 'Create backup & update'}
              </Btn>
            </>
          }
        >
          <p style={{ marginTop: 0 }}>
            Noma will stop the server if it is running, create a safety backup, then install the update.
          </p>
          <dl className="kv">
            <dt>Update</dt>
            <dd>{applyTarget.name}</dd>
            <dt>Current</dt>
            <dd className="mono">{applyTarget.current}</dd>
            <dt>Available</dt>
            <dd className="mono">{applyTarget.available}</dd>
          </dl>
          <p className="small muted">{applyTarget.notes}</p>
          {applyTarget.kind === 'mc' ? (
            <Notice level="warn">
              Minecraft version updates can change world behaviour and mod/plugin compatibility. Make sure your mods and plugins support the new version.
            </Notice>
          ) : null}
        </Modal>
      ) : null}

      {editOpen ? (
        <Modal
          title={`Server settings — ${server.name}`}
          onClose={() => (savingEdit ? undefined : setEditOpen(false))}
          width={620}
          footer={
            <>
              <Btn onClick={() => setEditOpen(false)} disabled={savingEdit}>
                Cancel
              </Btn>
              <Btn
                variant="primary"
                disabled={savingEdit || editName.trim() === ''}
                onClick={() => {
                  void (async () => {
                    setSavingEdit(true);
                    setError(null);
                    try {
                      const patch: ServerUpdateInput = isBedrock
                        ? {
                            name: editName.trim(),
                            autoRestart: editAutoRestart,
                          }
                        : {
                            name: editName.trim(),
                            javaPath: editJava,
                            memoryMb: Number(editMemory),
                            jvmArgs: editJvm.trim() ? editJvm.trim().split(/\s+/).filter(Boolean) : [],
                            autoRestart: editAutoRestart,
                          };
                      await apiPatch(`/api/servers/${server.id}`, patch);
                      toast('Server settings saved.', 'success');
                      setEditOpen(false);
                      await app.reloadServers();
                    } catch (e) {
                      setError(errorText(e));
                    } finally {
                      setSavingEdit(false);
                    }
                  })();
                }}
              >
                {savingEdit ? 'Saving...' : 'Save settings'}
              </Btn>
            </>
          }
        >
          {error ? <ErrorNote message={error} /> : null}
          <p className="small muted" style={{ marginTop: 0 }}>
            {isBedrock
              ? 'Changes take effect the next time the server starts.'
              : 'Changes to Java, memory and JVM arguments take effect the next time the server starts. Noma checks Java compatibility and safe memory limits before saving.'}
          </p>
          <Field label="Server name">
            <input className="input" value={editName} onChange={(e) => setEditName(e.target.value)} maxLength={48} />
          </Field>
          {!isBedrock ? (
            <>
              <Field label="Java runtime" hint="The Minecraft version of this server decides which Java major version is compatible.">
                <select className="input" value={editJava} onChange={(e) => setEditJava(e.target.value)}>
                  {!app.java.some((r) => r.path === editJava) ? <option value={editJava}>{editJava} (current)</option> : null}
                  {app.java.map((r) => (
                    <option key={r.path} value={r.path}>
                      Java {r.major} ({r.version}, {r.architecture}) — {r.path}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Memory (MB)" hint={app.system ? `This computer has ${app.system.totalMemoryMb} MB RAM. Safe maximum: ${app.system.safeMaxMemoryMb} MB.` : undefined}>
                <input className="input" type="number" min={256} step={256} value={editMemory} onChange={(e) => setEditMemory(e.target.value)} />
              </Field>
              <Field label="Custom JVM arguments" hint="Optional. Separate with spaces, for example: -XX:+UseG1GC -XX:MaxGCPauseMillis=200. Memory (-Xms/-Xmx) is set by the memory field. Invalid arguments are rejected.">
                <input className="input mono" value={editJvm} onChange={(e) => setEditJvm(e.target.value)} placeholder="(default arguments)" />
              </Field>
            </>
          ) : null}
          <Toggle checked={editAutoRestart} onChange={setEditAutoRestart} label="Restart automatically after a crash (with crash-loop protection)" />
        </Modal>
      ) : null}

      {logModal ? (
        <Modal title={logModal.title} onClose={() => setLogModal(null)} width={860} footer={<Btn onClick={() => setLogModal(null)}>Close</Btn>}>
          <pre className="mono" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: '60vh', overflow: 'auto', margin: 0, fontSize: 12 }}>
            {logModal.content}
          </pre>
        </Modal>
      ) : null}
    </>
  );
}
