import { useState, type ReactNode } from 'react';
import type { BackupRecord, WorldInfo } from '@noma/shared';
import { formatBytes } from '@noma/shared';
import { apiDelete, apiGet, apiPost, errorText, useLoad, useNomaEvent } from '../api';
import { useApp } from '../app-context';
import { Badge, Btn, Card, Empty, ErrorNote, Field, Modal, Notice, Spinner, toast, when } from '../ui';

const KIND_LABELS: Record<WorldInfo['kind'], string> = { world: 'Overworld', nether: 'Nether', end: 'The End', custom: 'Custom world' };

export function WorldsPage(): ReactNode {
  const app = useApp();
  const selected = app.selected!;
  const server = selected.server;
  const isBedrock = server.type === 'bedrock';
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<WorldInfo | null>(null);
  const [renameTo, setRenameTo] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<WorldInfo | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [replaceTarget, setReplaceTarget] = useState<WorldInfo | null>(null);

  const worlds = useLoad<{ worlds: WorldInfo[] }>(() => apiGet(`/api/servers/${server.id}/worlds`), [server.id, server.installed, server.mcVersion]);
  useNomaEvent((event) => {
    if (event.type === 'backups' && event.data.serverId === server.id) void worlds.reload();
  });

  const list = worlds.data?.worlds ?? [];

  const backup = async (w: WorldInfo) => {
    setBusy(`backup:${w.folder}`);
    setError(null);
    try {
      const res = await apiPost<{ backup: BackupRecord }>(`/api/servers/${server.id}/backups`, { name: `Before changing ${w.name}`, note: `Backup made from the Worlds page for world ${w.folder}` }, 20 * 60_000);
      toast(`Backup "${res.backup.name}" created (${formatBytes(res.backup.sizeBytes)}).`, 'success');
      await app.reloadServers();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const rename = async () => {
    if (!renameTarget) return;
    setBusy('rename');
    setError(null);
    try {
      const res = await apiPost<{ worlds: WorldInfo[] }>(`/api/servers/${server.id}/worlds/${encodeURIComponent(renameTarget.folder)}/rename`, { newName: renameTo.trim() });
      worlds.setData(res);
      toast('World renamed.', 'success');
      setRenameTarget(null);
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
      const res = await apiDelete<{ worlds: WorldInfo[] }>(`/api/servers/${server.id}/worlds/${encodeURIComponent(deleteTarget.folder)}?confirm=true`);
      worlds.setData(res);
      toast('World deleted.', 'info');
      setDeleteTarget(null);
      setDeleteConfirm('');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const replace = async () => {
    if (!replaceTarget) return;
    setBusy('replace');
    setError(null);
    try {
      const archive = await window.noma?.chooseFile('Choose a world archive (.zip)', [{ name: 'Zip archives', extensions: ['zip'] }]);
      if (!archive) {
        setBusy(null);
        return;
      }
      const res = await window.noma.uploadWorldArchive(server.id, replaceTarget.folder, archive);
      if (!res.ok) throw new Error(res.error.message + (res.error.hint ? ` (${res.error.hint})` : ''));
      toast(`World "${replaceTarget.name}" replaced. A safety backup was created first.`, 'success');
      setReplaceTarget(null);
      await worlds.reload();
      await app.reloadServers();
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
          <div className="page-title">Worlds</div>
          <div className="page-sub">
            {isBedrock
              ? 'Worlds are detected from the worlds folder under the real server folder (level-name in server.properties sets the main world). Sizes are measured from the files on disk.'
              : 'Worlds are detected from the real server folder and server.properties (level-name). Sizes are measured from the files on disk.'}
          </div>
        </div>
        <Btn small onClick={() => void worlds.reload()} disabled={worlds.loading}>
          Refresh
        </Btn>
      </div>

      {error ? <ErrorNote message={error} /> : null}
      {worlds.error ? <ErrorNote message={worlds.error} onRetry={() => void worlds.reload()} /> : null}

      <Card title="Detected worlds" subtitle="Stop the server before you rename, replace or delete a world.">
        {worlds.loading && !worlds.data ? (
          <Spinner label="Looking for worlds..." />
        ) : list.length === 0 ? (
          <Empty title="No worlds found">
            <p>Start the server once. Minecraft creates the world on the first start.</p>
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>World</th>
                  <th>Folder</th>
                  <th>Kind</th>
                  <th>Size</th>
                  <th>Last modified</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {list.map((w) => (
                  <tr key={w.folder}>
                    <td>
                      <strong>{w.name}</strong> {!w.exists ? <Badge level="warn">missing</Badge> : null}
                    </td>
                    <td className="mono small">{w.folder}</td>
                    <td>
                      <Badge level={w.kind === 'world' ? 'accent' : 'info'}>{isBedrock && w.kind === 'world' ? 'Main world' : KIND_LABELS[w.kind]}</Badge>
                    </td>
                    <td className="small">{w.sizeBytes === null ? '—' : formatBytes(w.sizeBytes)}</td>
                    <td className="small muted">{when(w.lastModified)}</td>
                    <td>
                      <div className="actions-cell">
                        <Btn small disabled={busy !== null || !w.exists} onClick={() => void backup(w)}>
                          {busy === `backup:${w.folder}` ? 'Backing up...' : 'Backup'}
                        </Btn>
                        <Btn small disabled={!w.exists} onClick={() => void window.noma?.openPath(`${server.dir}/${isBedrock ? `worlds/${w.folder}` : w.folder}`)}>
                          Open folder
                        </Btn>
                        <Btn
                          small
                          disabled={!w.exists}
                          onClick={() => {
                            setRenameTarget(w);
                            setRenameTo(w.folder);
                            setError(null);
                          }}
                        >
                          Rename
                        </Btn>
                        <Btn
                          small
                          disabled={!w.exists}
                          onClick={() => {
                            setReplaceTarget(w);
                            setError(null);
                          }}
                        >
                          Replace
                        </Btn>
                        <Btn
                          small
                          variant="danger"
                          disabled={!w.exists}
                          onClick={() => {
                            setDeleteTarget(w);
                            setDeleteConfirm('');
                            setError(null);
                          }}
                        >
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

      <Notice level="info">
        <span className="small">
          "Backup" saves the whole server (all worlds and configuration{isBedrock ? '' : ', mods and plugins'}) as one archive. To change only one world, use "Replace" with a zip archive that contains the world folder contents (level.dat
          at the top of the archive). Noma saves a safety backup before it replaces a world.
        </span>
      </Notice>

      {renameTarget ? (
        <Modal
          title={`Rename world "${renameTarget.name}"`}
          onClose={() => setRenameTarget(null)}
          footer={
            <>
              <Btn onClick={() => setRenameTarget(null)} disabled={busy === 'rename'}>
                Cancel
              </Btn>
              <Btn variant="primary" onClick={() => void rename()} disabled={busy === 'rename' || renameTo.trim() === '' || renameTo.trim() === renameTarget.folder}>
                {busy === 'rename' ? 'Renaming...' : 'Rename world'}
              </Btn>
            </>
          }
        >
          {error ? <ErrorNote message={error} /> : null}
          <Notice level="warn">
            {isBedrock
              ? 'This renames the folder inside the worlds folder. For the main world it also updates "level-name" in server.properties.'
              : renameTarget.kind === 'world'
                ? 'The Overworld folder is set by "level-name" in server.properties. Renaming it here updates the setting too. A renamed Nether or End folder no longer matches the Overworld, so Minecraft creates a new one.'
                : 'Minecraft finds the Nether and End by the Overworld name ("world_nether", "world_the_end"). Renaming these folders usually makes Minecraft create new dimensions.'}
          </Notice>
          <p className="small muted">Stop the server before renaming a world.</p>
          <Field label="New folder name">
            <input className="input" value={renameTo} onChange={(e) => setRenameTo(e.target.value)} maxLength={80} autoFocus />
          </Field>
        </Modal>
      ) : null}

      {deleteTarget ? (
        <Modal
          title={`Delete world "${deleteTarget.name}"?`}
          onClose={() => setDeleteTarget(null)}
          footer={
            <>
              <Btn onClick={() => setDeleteTarget(null)} disabled={busy === 'delete'}>
                Cancel
              </Btn>
              <Btn variant="danger" onClick={() => void remove()} disabled={busy === 'delete' || deleteConfirm.trim() !== deleteTarget.name}>
                {busy === 'delete' ? 'Deleting...' : 'Delete world permanently'}
              </Btn>
            </>
          }
        >
          {error ? <ErrorNote message={error} /> : null}
          <Notice level="error">
            This permanently deletes the folder <span className="mono">{deleteTarget.folder}</span> ({deleteTarget.sizeBytes === null ? 'unknown size' : formatBytes(deleteTarget.sizeBytes)}) and every player, build and
            setting in it. This cannot be undone. Back it up first if you may want it again.
          </Notice>
          <Field label={`Type the world name to confirm: ${deleteTarget.name}`}>
            <input className="input" value={deleteConfirm} onChange={(e) => setDeleteConfirm(e.target.value)} placeholder={deleteTarget.name} />
          </Field>
        </Modal>
      ) : null}

      {replaceTarget ? (
        <Modal
          title={`Replace world "${replaceTarget.name}"`}
          onClose={() => (busy === 'replace' ? undefined : setReplaceTarget(null))}
          footer={
            <>
              <Btn onClick={() => setReplaceTarget(null)} disabled={busy === 'replace'}>
                Cancel
              </Btn>
              <Btn variant="primary" onClick={() => void replace()} disabled={busy === 'replace'}>
                {busy === 'replace' ? 'Uploading and replacing...' : 'Choose archive & replace'}
              </Btn>
            </>
          }
        >
          {error ? <ErrorNote message={error} /> : null}
          <Notice level="warn">
            The current contents of <span className="mono">{replaceTarget.folder}</span> are replaced by the archive you choose. Noma stops the server, creates a safety backup first, checks the zip
            archive and starts the server again if it was running.
          </Notice>
          <p className="small muted">The archive must be a .zip file. Files inside it are written into the world folder. Path traversal and unsafe entries are rejected.</p>
        </Modal>
      ) : null}
    </>
  );
}
