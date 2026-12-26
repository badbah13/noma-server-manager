import { useState, type ReactNode } from 'react';
import type { ServerSummary } from '@noma/shared';
import { SERVER_TYPE_LABELS } from '@noma/shared';
import { formatBytes, formatDuration } from '@noma/shared';
import { apiPost, errorText } from '../api';
import { useApp } from '../app-context';
import { Badge, Btn, Card, CopyBtn, Empty, ErrorNote, Stat, StatusBadge, toast } from '../ui';

export function DashboardPage(): ReactNode {
  const app = useApp();
  const [busy, setBusy] = useState<string | null>(null);

  const act = async (id: string, action: 'start' | 'stop' | 'force-stop' | 'restart') => {
    setBusy(`${id}:${action}`);
    try {
      await apiPost(`/api/servers/${id}/${action}`, action === 'force-stop' ? {} : {}, action === 'stop' || action === 'force-stop' ? 5 * 60_000 : 60_000);
    } catch (e) {
      toast(errorText(e), 'error');
    } finally {
      setBusy(null);
    }
  };

  if (app.servers.length === 0) {
    return (
      <>
        <div className="page-head">
          <div>
            <div className="page-title">Dashboard</div>
            <div className="page-sub">No servers yet. Create your first Minecraft server in a few clicks.</div>
          </div>
        </div>
        <Card>
          <Empty title="Create your first server">
            <p>Choose a Minecraft version and server software. Noma downloads, installs and starts it for you. No commands needed.</p>
            <div className="row gap8 wrap" style={{ justifyContent: 'center' }}>
              <Btn variant="primary" onClick={() => app.openWizard('create')}>
                Create server
              </Btn>
              <Btn onClick={() => app.openWizard('import')}>Import existing server</Btn>
              <Btn variant="ghost" onClick={() => app.navigate('settings')}>
                Check Java settings
              </Btn>
            </div>
          </Empty>
        </Card>
      </>
    );
  }

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-title">Dashboard</div>
          <div className="page-sub">Live status of all servers on this computer.</div>
        </div>
        <div className="page-actions">
          <Btn onClick={() => app.openWizard('import')}>Import server</Btn>
        </div>
      </div>

      {app.servers.map((summary) => (
        <ServerCard key={summary.server.id} summary={summary} onAction={act} busy={busy} />
      ))}
    </>
  );
}

function ServerCard(props: { summary: ServerSummary; onAction: (id: string, action: 'start' | 'stop' | 'force-stop' | 'restart') => void; busy: string | null }): ReactNode {
  const app = useApp();
  const { server } = props.summary;
  const runtime = props.summary.runtime ?? ({} as ServerSummary['runtime']);
  const externalAccess = props.summary.externalAccess;
  const playersOnline = Array.isArray(runtime.playersOnline) ? runtime.playersOnline : [];
  const running = runtime.status === 'online' || runtime.status === 'starting';
  const busy = props.busy?.startsWith(`${server.id}:`) ?? false;
  const isBedrock = server.type === 'bedrock';
  const percent = !isBedrock && runtime.ramMb !== null && server.memoryMb > 0 ? Math.min(100, Math.round((runtime.ramMb / server.memoryMb) * 100)) : null;
  return (
    <Card className={`server-card ${runtime.status === 'online' ? 'online' : ''}`}>
      <div className="row between wrap gap12 align-start">
        <div>
          <div className="row gap8 wrap">
            <h2 className="server-title">{server.name}</h2>
            <StatusBadge status={runtime.status} />
            {props.summary.updateAvailable ? <Badge level="accent">Update available</Badge> : null}
          </div>
          <div className="server-meta">
            {server.type === 'bedrock' ? 'Minecraft Bedrock' : 'Minecraft Java'} · {SERVER_TYPE_LABELS[server.type] ?? server.type} {server.mcVersion}
            {server.loaderVersion ? ` · ${server.loaderVersion}` : ''} · {server.type === 'bedrock' ? 'UDP' : `Java ${server.javaMajor ?? '?'}`} · port {server.port}
          </div>
        </div>
        <div className="row gap6 wrap">
          {running ? (
            <>
              <Btn variant="primary" disabled={busy} onClick={() => props.onAction(server.id, 'restart')}>
                Restart
              </Btn>
              <Btn disabled={busy} onClick={() => props.onAction(server.id, 'stop')}>
                Stop
              </Btn>
              <Btn variant="danger" disabled={busy} onClick={() => props.onAction(server.id, 'force-stop')} title="Stop immediately without waiting for the world to save">
                Force stop
              </Btn>
            </>
          ) : (
            <Btn variant="primary" disabled={busy || runtime.installing || runtime.status === 'installing'} onClick={() => props.onAction(server.id, 'start')}>
              {runtime.installing ? 'Installing...' : 'Start'}
            </Btn>
          )}
          <Btn variant="ghost" onClick={() => app.selectServer(server.id, 'console')}>
            Console
          </Btn>
        </div>
      </div>

      {runtime.installing ? (
        <div>
          <div className="small">{runtime.installMessage ?? 'Installing server software...'}</div>
          <div style={{ height: 6, background: 'var(--panel3)', borderRadius: 999, overflow: 'hidden', marginTop: 6 }}>
            <div style={{ height: '100%', width: '40%', background: 'var(--accent)' }} />
          </div>
        </div>
      ) : null}

      {runtime.lastError ? (
        <ErrorNote message={runtime.lastError} />
      ) : null}

      {runtime.crash ? (
        <div className="notice error row between wrap gap8">
          <div>
            <strong>Server stopped unexpectedly.</strong> {runtime.crash.summary}
          </div>
          <Btn small onClick={() => app.selectServer(server.id, 'overview')}>
            View crash report
          </Btn>
        </div>
      ) : null}

      <div className="stats-row">
        <Stat label="Players" value={`${playersOnline.length}${runtime.playersMax ? ` / ${runtime.playersMax}` : ''}`} hint={playersOnline.slice(0, 4).join(', ') || 'none online'} />
        <Stat label="TPS" value={runtime.tps === null ? '—' : runtime.tps.toFixed(1)} hint={isBedrock ? 'not reported by Bedrock' : runtime.tps === null ? 'only on Paper/Purpur' : 'ticks per second (max 20)'} />
        <Stat label="RAM" value={runtime.ramMb === null ? '—' : `${Math.round(runtime.ramMb)} MB`} hint={isBedrock ? 'process memory' : `limit ${formatBytes(server.memoryMb * 1024 * 1024)}${percent !== null ? ` · ${percent}%` : ''}`} />
        <Stat label="CPU" value={runtime.cpuPercent === null ? '—' : `${runtime.cpuPercent.toFixed(1)}%`} hint="of this computer" />
        <Stat label="Uptime" value={running ? formatDuration(runtime.uptimeSeconds ?? 0) : '—'} hint={runtime.restartAt ? `restart at ${new Date(runtime.restartAt).toLocaleTimeString()}` : undefined} />
      </div>

      {runtime.restartAt ? (
        <div className="notice warn" style={{ marginBottom: 0 }}>
          Scheduled restart at {new Date(runtime.restartAt).toLocaleTimeString()}: {runtime.restartReason ?? 'restart'}
        </div>
      ) : null}

      {externalAccess?.address ? (
        <div className="row gap8 wrap small">
          <span className="faint">{externalAccess.isPublic ? 'Players connect using' : 'LAN only (same network)'}</span>
          <span className="mono">{externalAccess.address}</span>
          <CopyBtn text={externalAccess.address} label="Copy address" />
          {externalAccess.isPublic && externalAccess.source ? <Badge level="accent">{externalAccess.source}</Badge> : null}
          <button className="crumb" onClick={() => app.selectServer(server.id, 'external')}>
            External access
          </button>
        </div>
      ) : null}

      <div className="row gap8 wrap small">
        <button className="crumb" onClick={() => app.selectServer(server.id, 'overview')}>
          Open overview
        </button>
        <span className="faint">·</span>
        <button className="crumb" onClick={() => app.selectServer(server.id, 'players')}>
          Players
        </button>
        <span className="faint">·</span>
        <button className="crumb" onClick={() => app.selectServer(server.id, 'backups')}>
          Backups{props.summary.latestBackupAt ? ` (last: ${new Date(props.summary.latestBackupAt).toLocaleString()})` : ' (none yet)'}
        </button>
      </div>
    </Card>
  );
}
