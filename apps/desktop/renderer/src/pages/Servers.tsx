import { useState, type ReactNode } from 'react';
import { formatBytes, type ServerSummary } from '@noma/shared';
import { apiDelete, apiPost, errorText } from '../api';
import { useApp } from '../app-context';
import { Badge, Btn, Card, ErrorNote, Modal, StatusBadge, Toggle, when } from '../ui';

export function ServersPage(): ReactNode {
  const app = useApp();
  const [deleteTarget, setDeleteTarget] = useState<ServerSummary | null>(null);
  const [deleteFiles, setDeleteFiles] = useState(false);
  const [confirmName, setConfirmName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [presetBusy, setPresetBusy] = useState<string | null>(null);

  const act = async (id: string, action: 'start' | 'stop' | 'restart') => {
    setBusy(`${id}:${action}`);
    setError(null);
    try {
      await apiPost(`/api/servers/${id}/${action}`, {}, action === 'start' ? 60_000 : 5 * 60_000);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setBusy('delete');
    setError(null);
    try {
      await apiDelete(`/api/servers/${deleteTarget.server.id}?confirm=true&deleteFiles=${deleteFiles ? 'true' : 'false'}`, {}, 120_000);
      const deletedId = deleteTarget.server.id;
      setDeleteTarget(null);
      await app.reloadServers();
      if (app.selectedId === deletedId) app.selectServer(null, 'dashboard');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-title">Servers</div>
          <div className="page-sub">Every server has its own folder, configuration, logs, backups, mods, plugins, Java settings, memory and schedules.</div>
        </div>
        <div className="page-actions">
          <Btn onClick={() => app.openWizard('import')}>Import server</Btn>
          <Btn onClick={async () => {
            setError(null);
            try {
              const file = await window.noma?.chooseFile('Choose a server export (.zip)', [{ name: 'Zip', extensions: ['zip'] }]);
              if (!file) return;
              const res = await apiPost<{ server: any }>('/api/import-package', { filePath: file }, 5 * 60_000);
              toast('Server imported.', 'success');
              await app.reloadServers();
              if (res.server?.id) app.selectServer(res.server.id, 'overview');
            } catch (e) { setError(errorText(e)); }
          }}>Import package</Btn>
        </div>
      </div>

      {error ? <ErrorNote message={error} /> : null}

      <Card title="Quick start presets" subtitle="Ready setups for a new user. Creates a server with sensible defaults in one click.">
        <div className="grid2">
          {(
            [
              { id: 'survival', name: 'Survival SMP', description: 'Friendly survival world.' },
              { id: 'creative', name: 'Creative build', description: 'Creative world for building.' },
              { id: 'minigames', name: 'Minigames', description: 'Paper server tuned for minigames.' },
            ] as const
          ).map((p) => (
            <div key={p.id} className="project-card">
              <strong>{p.name}</strong>
              <div className="small muted">{p.description}</div>
              <Btn small variant="primary" disabled={presetBusy !== null} onClick={async () => {
                setPresetBusy(p.id); setError(null);
                try {
                  const type = p.id === 'creative' ? 'vanilla' : 'paper';
                  const vres = await apiGet<{ versions: any[] }>(`/api/versions/${type}`, 60_000);
                  const latest = vres.versions?.[0];
                  if (!latest) throw new Error('No version available');
                  const mcVersion = latest.version;
                  const res = await apiPost<{ server: any }>(`/api/servers/from-preset`, { presetId: p.id, name: p.name, mcVersion, eulaAccepted: false }, 120_000);
                  toast(`${p.name} created. Install it from the server page.`, 'success');
                  await app.reloadServers();
                  if (res.server?.id) app.selectServer(res.server.id, 'overview');
                } catch (e) { setError(errorText(e)); } finally { setPresetBusy(null); }
              }}>
                {presetBusy === p.id ? 'Creating...' : 'Create server'}
              </Btn>
            </div>
          ))}
        </div>
      </Card>

      {app.servers.length === 0 ? (
        <Card>
          <p className="muted">No servers yet.</p>
        </Card>
      ) : (
        app.servers.map((s) => {
          const { server, runtime } = s;
          const running = runtime.status === 'online' || runtime.status === 'starting';
          return (
            <Card key={server.id} className="server-card">
              <div className="row between wrap gap12 align-start">
                <div className="grow">
                  <div className="row gap8 wrap">
                    <strong style={{ fontSize: 15 }}>{server.name}</strong>
                    <StatusBadge status={runtime.status} />
                    <Badge level="accent">
                      {server.type} {server.mcVersion}
                    </Badge>
                    {!server.installed ? <Badge level="warn">Not installed</Badge> : null}
                    {s.updateAvailable ? <Badge level="accent">Update available</Badge> : null}
                  </div>
                  <dl className="kv" style={{ marginTop: 10 }}>
                    <dt>Folder</dt>
                    <dd className="mono break">{server.dir}</dd>
                    {server.type !== 'bedrock' ? (
                      <>
                        <dt>Java</dt>
                        <dd className="break">
                          Java {server.javaMajor ?? '?'} — <span className="mono">{server.javaPath}</span>
                        </dd>
                        <dt>Memory</dt>
                        <dd>
                          {formatBytes(server.memoryMb * 1024 * 1024)}
                          {runtime.ramMb !== null ? ` in use: ${Math.round(runtime.ramMb)} MB` : ''}
                        </dd>
                      </>
                    ) : null}
                    <dt>Port</dt>
                    <dd>{server.port} ({server.type === 'bedrock' ? 'UDP' : 'TCP'})</dd>
                    <dt>Last backup</dt>
                    <dd>{s.latestBackupAt ? when(s.latestBackupAt) : 'No backup yet'}</dd>
                    <dt>Last started</dt>
                    <dd>{when(server.lastStartedAt)}</dd>
                  </dl>
                </div>
                <div className="col gap6">
                  <div className="row gap6 wrap">
                    {running ? (
                      <>
                        <Btn small disabled={busy !== null} onClick={() => void act(server.id, 'stop')}>
                          Stop
                        </Btn>
                        <Btn small disabled={busy !== null} onClick={() => void act(server.id, 'restart')}>
                          Restart
                        </Btn>
                      </>
                    ) : (
                      <Btn small variant="primary" disabled={busy !== null || !server.installed} onClick={() => void act(server.id, 'start')}>
                        Start
                      </Btn>
                    )}
                    <Btn small onClick={() => app.selectServer(server.id, 'overview')}>
                      Open
                    </Btn>
                  </div>
                  <div className="row gap6 wrap">
                    <Btn small variant="ghost" onClick={() => void window.noma?.openPath(server.dir)}>
                      Open folder
                    </Btn>
                    <Btn small onClick={async () => {
                      setError(null);
                      try {
                        const folder = await window.noma?.chooseFolder('Choose a folder to save the export');
                        if (!folder) return;
                        const dest = `${folder}/${server.name.replace(/[^\w.-]/g, '_')}-export.zip`;
                        await apiPost('/api/servers/' + server.id + '/export', { destPath: dest }, 5 * 60_000);
                        toast('Server exported.', 'success');
                      } catch (e) { setError(errorText(e)); }
                    }}>
                      Export
                    </Btn>
                    <Btn
                      small
                      variant="danger"
                      onClick={() => {
                        setDeleteTarget(s);
                        setDeleteFiles(false);
                        setConfirmName('');
                      }}
                    >
                      Delete
                    </Btn>
                  </div>
                </div>
              </div>
            </Card>
          );
        })
      )}

      {deleteTarget ? (
        <Modal
          title={`Delete "${deleteTarget.server.name}"?`}
          onClose={() => setDeleteTarget(null)}
          footer={
            <>
              <Btn onClick={() => setDeleteTarget(null)} disabled={busy === 'delete'}>
                Cancel
              </Btn>
              <Btn variant="danger" disabled={busy === 'delete' || confirmName.trim() !== deleteTarget.server.name} onClick={() => void confirmDelete()}>
                {busy === 'delete' ? 'Deleting...' : 'Delete server'}
              </Btn>
            </>
          }
        >
          <p style={{ marginTop: 0 }}>
            The server is removed from Noma together with its scheduled tasks and backup records. The server folder on disk is kept unless you choose to delete it.
          </p>
          <Toggle checked={deleteFiles} onChange={setDeleteFiles} label={`Also delete the server folder: ${deleteTarget.server.dir}`} />
          {deleteFiles ? (
            <div className="notice error" style={{ marginTop: 10 }}>
              This permanently deletes the world, configuration, mods, plugins and logs in that folder. Backups stored in the Noma backup folder are kept.
            </div>
          ) : (
            <div className="notice info" style={{ marginTop: 10 }}>
              Your world and server files stay on disk. You can import the folder again later.
            </div>
          )}
          <div style={{ marginTop: 12 }}>
            <label className="field">
              <span className="field-label">Type the server name to confirm: {deleteTarget.server.name}</span>
              <input className="input" value={confirmName} onChange={(e) => setConfirmName(e.target.value)} placeholder={deleteTarget.server.name} />
            </label>
          </div>
        </Modal>
      ) : null}
    </>
  );
}
