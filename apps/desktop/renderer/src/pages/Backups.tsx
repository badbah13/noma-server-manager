import { useEffect, useState, type ReactNode } from 'react';
import type { AutoBackupConfig, BackupRecord, BackupRestoreResult, ServerRecord } from '@noma/shared';
import { SERVER_TYPE_LABELS, formatBytes } from '@noma/shared';
import { apiDelete, apiGet, apiPatch, apiPost, errorText, useLoad, useNomaEvent } from '../api';
import { useApp } from '../app-context';
import { Badge, Btn, Card, Empty, ErrorNote, Field, Modal, Notice, Spinner, Toggle, toast, when } from '../ui';

export function BackupsPage(): ReactNode {
  const app = useApp();
  const selected = app.selected!;
  const server = selected.server;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [restoreTarget, setRestoreTarget] = useState<BackupRecord | null>(null);
  const [confirmText, setConfirmText] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<BackupRecord | null>(null);
  const [auto, setAuto] = useState<AutoBackupConfig>(server.autoBackup);
  const [autoDirty, setAutoDirty] = useState(false);

  const backups = useLoad<{ backups: BackupRecord[] }>(() => apiGet(`/api/servers/${server.id}/backups`, 60_000), [server.id, app.tick]);
  useNomaEvent((event) => {
    if (event.type === 'backups' && event.data.serverId === server.id) void backups.reload();
  });

  useEffect(() => {
    if (!autoDirty) setAuto(server.autoBackup);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server.autoBackup]);

  const createBackup = async () => {
    setBusy('create');
    setError(null);
    try {
      const res = await apiPost<{ backup: BackupRecord }>(`/api/servers/${server.id}/backups`, { name: name.trim() || undefined, note: note.trim() || undefined }, 20 * 60_000);
      toast(`Backup "${res.backup.name}" created (${formatBytes(res.backup.sizeBytes)}).`, 'success');
      setName('');
      setNote('');
      await backups.reload();
      await app.reloadServers();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const restore = async () => {
    if (!restoreTarget) return;
    setBusy('restore');
    setError(null);
    try {
      const res = await apiPost<BackupRestoreResult>(`/api/servers/${server.id}/backups/${restoreTarget.id}/restore`, { confirm: true }, 30 * 60_000);
      toast(`Backup restored. A safety backup of the previous state was saved first.`, 'success');
      setRestoreTarget(null);
      setConfirmText('');
      await backups.reload();
      await app.reloadServers();
      void res;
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
      await apiDelete(`/api/servers/${server.id}/backups/${deleteTarget.id}`, {}, 60_000);
      toast('Backup deleted.', 'info');
      setDeleteTarget(null);
      await backups.reload();
      await app.reloadServers();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const download = async (b: BackupRecord) => {
    setError(null);
    const res = await window.noma?.downloadToFile(`/api/servers/${server.id}/backups/${b.id}/download`, b.fileName);
    if (!res) return;
    if (res.ok) toast(`Saved to ${res.path}`, 'success');
    else if (!res.canceled) setError(res.message ?? 'The download failed.');
  };

  const saveAuto = async () => {
    setBusy('auto');
    setError(null);
    try {
      const updated = await apiPatch<{ server: ServerRecord }>(`/api/servers/${server.id}`, { autoBackup: auto });
      void updated;
      setAutoDirty(false);
      toast(auto.enabled ? 'Automatic backups saved.' : 'Automatic backups turned off.', 'success');
      await app.reloadServers();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const list = backups.data?.backups ?? [];

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-title">Backups</div>
          <div className="page-sub">
            {server.type === 'bedrock'
              ? 'A backup is a zip archive of the server files (worlds and configuration). Logs, caches and session locks are left out.'
              : 'A backup is a zip archive of the server files (worlds, configuration, mods, plugins). Logs, caches and session locks are left out.'}
          </div>
        </div>
        <Btn small onClick={() => void backups.reload()} disabled={backups.loading}>
          Refresh
        </Btn>
      </div>

      {error ? <ErrorNote message={error} /> : null}
      {backups.error ? <ErrorNote message={backups.error} onRetry={() => void backups.reload()} /> : null}

      <Card title="Create a backup now" subtitle="If the server is running, Noma turns saving off during the copy and turns it back on afterwards, so the world files stay consistent.">
        <div className="row gap8 wrap" style={{ alignItems: 'flex-end' }}>
          <Field label="Backup name (optional)" style={{ marginBottom: 0, minWidth: 220 }}>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="For example: Before 1.22 update" />
          </Field>
          <Field label="Note (optional)" style={{ marginBottom: 0, minWidth: 260 }}>
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="What changed?" />
          </Field>
          <Btn variant="primary" disabled={busy !== null} onClick={() => void createBackup()}>
            {busy === 'create' ? 'Creating backup...' : 'Create Backup'}
          </Btn>
        </div>
      </Card>

      <Card title="Automatic backups" subtitle="Noma creates these backups on a timer while the server manager is running. Old backups are removed when the limit is reached.">
        <div className="row gap16 wrap" style={{ alignItems: 'flex-end' }}>
          <Toggle
            checked={auto.enabled}
            onChange={(v) => {
              setAuto((a) => ({ ...a, enabled: v }));
              setAutoDirty(true);
            }}
            label="Enable automatic backups"
          />
          <Field label="How often" style={{ marginBottom: 0, minWidth: 150 }}>
            <select
              className="input"
              value={auto.everyHours}
              disabled={!auto.enabled}
              onChange={(e) => {
                setAuto((a) => ({ ...a, everyHours: Number(e.target.value) }));
                setAutoDirty(true);
              }}
            >
              <option value={6}>Every 6 hours</option>
              <option value={12}>Every 12 hours</option>
              <option value={24}>Every day</option>
              <option value={168}>Every week</option>
            </select>
          </Field>
          <Field label="Keep at most" style={{ marginBottom: 0, minWidth: 130 }}>
            <input
              className="input"
              type="number"
              min={1}
              max={100}
              value={auto.maxBackups}
              disabled={!auto.enabled}
              onChange={(e) => {
                setAuto((a) => ({ ...a, maxBackups: Math.max(1, Math.min(100, Number(e.target.value) || 1)) }));
                setAutoDirty(true);
              }}
            />
          </Field>
          <Field label="Backup folder" style={{ marginBottom: 0, flex: 1, minWidth: 260 }}>
            <div className="row gap8">
              <input className="input" readOnly value={auto.directory ?? app.settings?.defaultBackupDirectory ?? 'Default Noma backup folder'} title={auto.directory ?? undefined} />
              <Btn
                small
                onClick={() => {
                  void window.noma?.chooseFolder('Choose backup folder').then((dir) => {
                    if (dir) {
                      setAuto((a) => ({ ...a, directory: dir }));
                      setAutoDirty(true);
                    }
                  });
                }}
              >
                Choose...
              </Btn>
              <Btn
                small
                onClick={() => {
                  setAuto((a) => ({ ...a, directory: null }));
                  setAutoDirty(true);
                }}
              >
                Default
              </Btn>
            </div>
          </Field>
          <Btn variant="primary" disabled={!autoDirty || busy !== null} onClick={() => void saveAuto()}>
            {busy === 'auto' ? 'Saving...' : 'Save settings'}
          </Btn>
        </div>
        {auto.enabled && auto.everyHours === 168 ? <p className="small faint" style={{ marginBottom: 0 }}>Weekly backups run every 7 days from the moment you save this setting.</p> : null}
      </Card>

      <Card title={`Existing backups (${list.length})`}>
        {backups.loading && !backups.data ? (
          <Spinner label="Reading backup list..." />
        ) : list.length === 0 ? (
          <Empty title="No backups yet">
            <p>Create your first backup before you change a Minecraft version, install mods or invite new players.</p>
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Backup</th>
                  <th>Date</th>
                  <th>Size</th>
                  <th>Minecraft</th>
                  <th>Type</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {list.map((b) => (
                  <tr key={b.id}>
                    <td>
                      <strong>{b.name}</strong>
                      {b.note ? <div className="small muted">{b.note}</div> : null}
                      <div className="small faint mono">{b.fileName}</div>
                    </td>
                    <td className="small" style={{ whiteSpace: 'nowrap' }}>
                      {when(b.createdAt)}
                    </td>
                    <td className="small">{formatBytes(b.sizeBytes)}</td>
                    <td className="small">{b.mcVersion}</td>
                    <td>
                      <Badge>{SERVER_TYPE_LABELS[b.serverType] ?? b.serverType}</Badge>
                    </td>
                    <td>
                      <div className="actions-cell">
                        <Btn
                          small
                          variant="primary"
                          onClick={() => {
                            setRestoreTarget(b);
                            setConfirmText('');
                            setError(null);
                          }}
                        >
                          Restore
                        </Btn>
                        <Btn small onClick={() => void download(b)}>
                          Download
                        </Btn>
                        <Btn small variant="danger" onClick={() => setDeleteTarget(b)}>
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
        <p className="small faint" style={{ marginBottom: 0 }}>
          Each archive has a SHA-256 checksum in its metadata. Restore verifies the archive before it changes any file.
        </p>
      </Card>

      {restoreTarget ? (
        <Modal
          title={`Restore "${restoreTarget.name}"?`}
          onClose={() => (busy === 'restore' ? undefined : setRestoreTarget(null))}
          footer={
            <>
              <Btn onClick={() => setRestoreTarget(null)} disabled={busy === 'restore'}>
                Cancel
              </Btn>
              <Btn variant="danger" disabled={busy === 'restore' || confirmText.trim() !== 'RESTORE'} onClick={() => void restore()}>
                {busy === 'restore' ? 'Restoring...' : 'Stop server, back up & restore'}
              </Btn>
            </>
          }
        >
          <Notice level="warn">
            Restoring replaces the current server files (worlds, configuration, mods, plugins) with the files from this backup. The current state is saved as a safety backup first, so you can undo this
            restore.
          </Notice>
          <dl className="kv">
            <dt>Backup</dt>
            <dd>{restoreTarget.name}</dd>
            <dt>Created</dt>
            <dd>{when(restoreTarget.createdAt)}</dd>
            <dt>Size</dt>
            <dd>{formatBytes(restoreTarget.sizeBytes)}</dd>
            <dt>Minecraft</dt>
            <dd>
              {restoreTarget.mcVersion} · {SERVER_TYPE_LABELS[restoreTarget.serverType]}
            </dd>
          </dl>
          <ol className="small muted" style={{ margin: '8px 0 12px', paddingLeft: 18 }}>
            <li>The server is stopped gracefully if it is running.</li>
            <li>Noma creates a safety backup of the current server files.</li>
            <li>The archive checksum and contents are verified, then the files are restored.</li>
            <li>The server is started again if it was running before.</li>
          </ol>
          <Field label='Type RESTORE to confirm'>
            <input className="input" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} placeholder="RESTORE" />
          </Field>
        </Modal>
      ) : null}

      {deleteTarget ? (
        <Modal
          title={`Delete backup "${deleteTarget.name}"?`}
          onClose={() => setDeleteTarget(null)}
          footer={
            <>
              <Btn onClick={() => setDeleteTarget(null)} disabled={busy === 'delete'}>
                Cancel
              </Btn>
              <Btn variant="danger" onClick={() => void remove()} disabled={busy === 'delete'}>
                {busy === 'delete' ? 'Deleting...' : 'Delete backup file'}
              </Btn>
            </>
          }
        >
          <p style={{ marginTop: 0 }}>
            This deletes the archive file <span className="mono">{deleteTarget.fileName}</span> ({formatBytes(deleteTarget.sizeBytes)}) from the backup folder. This cannot be undone.
          </p>
        </Modal>
      ) : null}
    </>
  );
}
