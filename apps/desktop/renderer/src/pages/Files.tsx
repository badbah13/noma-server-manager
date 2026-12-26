import { useMemo, useState, type ReactNode } from 'react';
import type { DirectoryListing, FileContent } from '@noma/shared';
import { formatBytes } from '@noma/shared';
import { apiDelete, apiGet, apiPost, apiPut, errorText, useLoad } from '../api';
import { useApp } from '../app-context';
import { Badge, Btn, Card, Empty, ErrorNote, Field, Modal, Notice, Spinner, toast, when } from '../ui';
import { Icon } from '../icons';

function joinRel(base: string, name: string): string {
  return base ? `${base}/${name}` : name;
}

export function FilesPage(): ReactNode {
  const app = useApp();
  const selected = app.selected!;
  const server = selected.server;
  const [relPath, setRelPath] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [folderModal, setFolderModal] = useState(false);
  const [folderName, setFolderName] = useState('');
  const [renameTarget, setRenameTarget] = useState<{ path: string; name: string; isDirectory: boolean } | null>(null);
  const [renameTo, setRenameTo] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<{ path: string; name: string; isDirectory: boolean } | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [editTarget, setEditTarget] = useState<{ path: string; content: string; editable: boolean; binary: boolean; sizeBytes: number } | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const listing = useLoad<DirectoryListing>(() => apiGet(`/api/servers/${server.id}/files?path=${encodeURIComponent(relPath)}`), [server.id, relPath, server.installed]);

  const entries = useMemo(() => {
    const list = [...(listing.data?.entries ?? [])];
    list.sort((a, b) => (a.isDirectory === b.isDirectory ? a.name.localeCompare(b.name) : a.isDirectory ? -1 : 1));
    return list;
  }, [listing.data]);

  const crumbs = relPath ? relPath.split('/') : [];

  const openEntry = async (name: string, isDirectory: boolean) => {
    setError(null);
    const path = joinRel(relPath, name);
    if (isDirectory) {
      setRelPath(path);
      return;
    }
    setBusy(`open:${path}`);
    try {
      const res = await apiGet<FileContent>(`/api/servers/${server.id}/files/content?path=${encodeURIComponent(path)}`);
      if (res.editable && res.content !== null) {
        setEditTarget({ path, content: res.content, editable: true, binary: false, sizeBytes: res.sizeBytes });
      } else {
        setEditTarget({ path, content: '', editable: false, binary: res.binary, sizeBytes: res.sizeBytes });
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const upload = async () => {
    const filePath = await window.noma?.chooseFile('Choose a file to upload');
    if (!filePath) return;
    const fileName = filePath.split(/[\\/]/).pop() ?? '';
    if (!fileName) return;
    setBusy('upload');
    setError(null);
    try {
      const res = await window.noma.uploadFile(server.id, relPath, fileName, filePath);
      if (!res.ok) throw new Error(res.error.message + (res.error.hint ? ` (${res.error.hint})` : ''));
      toast(`Uploaded ${fileName}.`, 'success');
      await listing.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const createFolder = async () => {
    setBusy('folder');
    setError(null);
    try {
      await apiPost(`/api/servers/${server.id}/files/folder`, { path: relPath, name: folderName.trim() });
      toast('Folder created.', 'success');
      setFolderModal(false);
      setFolderName('');
      await listing.reload();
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
      await apiPost(`/api/servers/${server.id}/files/rename`, { path: renameTarget.path, newName: renameTo.trim() });
      toast('Renamed.', 'success');
      setRenameTarget(null);
      await listing.reload();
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
      await apiDelete(`/api/servers/${server.id}/files?path=${encodeURIComponent(deleteTarget.path)}&confirm=true`);
      toast('Deleted.', 'info');
      setDeleteTarget(null);
      setDeleteConfirm('');
      await listing.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const saveEdit = async () => {
    if (!editTarget) return;
    setSavingEdit(true);
    setError(null);
    try {
      await apiPut(`/api/servers/${server.id}/files/content`, { path: editTarget.path, content: editTarget.content });
      toast(`${editTarget.path} saved.`, 'success');
      setEditTarget(null);
      await listing.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSavingEdit(false);
    }
  };

  const download = async (name: string) => {
    const path = joinRel(relPath, name);
    setError(null);
    const res = await window.noma?.downloadToFile(`/api/servers/${server.id}/files/download?path=${encodeURIComponent(path)}`, name);
    if (res?.ok) toast(`Saved to ${res.path}`, 'success');
    else if (res && !res.canceled) setError(res.message ?? 'The download failed.');
  };

  const openFolderOnDisk = () => {
    const target = relPath ? `${server.dir}/${relPath}` : server.dir;
    void window.noma?.openPath(target);
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-title">Files</div>
          <div className="page-sub">
            Browse and edit files inside this server folder only: <span className="mono">{server.dir}</span>. Paths outside the folder, including <span className="mono">..</span> and absolute
            paths, are rejected by the manager.
          </div>
        </div>
        <div className="row gap8 wrap">
          <Btn small onClick={() => void listing.reload()} disabled={listing.loading}>
            Refresh
          </Btn>
          <Btn small onClick={openFolderOnDisk}>
            Open folder on disk
          </Btn>
          <Btn small onClick={() => void upload()} disabled={busy !== null}>
            {busy === 'upload' ? 'Uploading...' : 'Upload file'}
          </Btn>
          <Btn
            small
            variant="primary"
            onClick={() => {
              setFolderName('');
              setFolderModal(true);
            }}
          >
            New folder
          </Btn>
        </div>
      </div>

      {error ? <ErrorNote message={error} /> : null}
      {listing.error ? <ErrorNote message={listing.error} onRetry={() => void listing.reload()} /> : null}

      <Card>
        <div className="row between wrap gap8" style={{ marginBottom: 10 }}>
          <div className="breadcrumbs" aria-label="Current folder">
            <button className={`crumb ${relPath === '' ? 'current' : ''}`} onClick={() => setRelPath('')}>
              Server folder
            </button>
            {crumbs.map((c, i) => {
              const sub = crumbs.slice(0, i + 1).join('/');
              const isLast = i === crumbs.length - 1;
              return (
                <span key={sub} className="row gap6">
                  <span className="faint">/</span>
                  <button className={`crumb ${isLast ? 'current' : ''}`} onClick={() => setRelPath(sub)}>
                    {c}
                  </button>
                </span>
              );
            })}
          </div>
          <span className="small faint">{entries.length} items</span>
        </div>

        {listing.loading && !listing.data ? (
          <Spinner label="Reading folder..." />
        ) : entries.length === 0 ? (
          <Empty title="This folder is empty">
            <p>Upload a file or create a folder here.</p>
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Size</th>
                  <th>Modified</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((e) => {
                  const path = joinRel(relPath, e.name);
                  return (
                    <tr key={e.name}>
                      <td>
                        <button className="crumb" style={{ color: 'var(--text)', fontWeight: e.isDirectory ? 500 : 400 }} onClick={() => void openEntry(e.name, e.isDirectory)} title={e.isDirectory ? 'Open folder' : 'Open file'}>
                          <span className="file-open">
                            {e.isDirectory ? <Icon.ChevronRight /> : <Icon.Files />}
                            {e.name}
                          </span>
                        </button>
                      </td>
                      <td className="small muted">{e.isDirectory ? '—' : formatBytes(e.sizeBytes ?? 0)}</td>
                      <td className="small muted">{when(e.modifiedAt)}</td>
                      <td>
                        <div className="actions-cell">
                          {!e.isDirectory ? (
                            <>
                              <Btn small disabled={busy !== null} onClick={() => void openEntry(e.name, false)}>
                                Edit
                              </Btn>
                              <Btn small onClick={() => void download(e.name)}>
                                Download
                              </Btn>
                            </>
                          ) : null}
                          <Btn
                            small
                            onClick={() => {
                              setRenameTarget({ path, name: e.name, isDirectory: e.isDirectory });
                              setRenameTo(e.name);
                              setError(null);
                            }}
                          >
                            Rename
                          </Btn>
                          <Btn
                            small
                            variant="danger"
                            onClick={() => {
                              setDeleteTarget({ path, name: e.name, isDirectory: e.isDirectory });
                              setDeleteConfirm('');
                              setError(null);
                            }}
                          >
                            Delete
                          </Btn>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {folderModal ? (
        <Modal
          title="New folder"
          onClose={() => setFolderModal(false)}
          footer={
            <>
              <Btn onClick={() => setFolderModal(false)} disabled={busy === 'folder'}>
                Cancel
              </Btn>
              <Btn variant="primary" onClick={() => void createFolder()} disabled={busy === 'folder' || folderName.trim() === ''}>
                {busy === 'folder' ? 'Creating...' : 'Create folder'}
              </Btn>
            </>
          }
        >
          <Field label="Folder name" hint={`Created in: ${relPath || 'server folder'}`}>
            <input className="input" value={folderName} onChange={(e) => setFolderName(e.target.value)} maxLength={120} autoFocus />
          </Field>
          <p className="small faint">Characters like / \\ : * ? " &lt; &gt; | are not allowed in file names.</p>
        </Modal>
      ) : null}

      {renameTarget ? (
        <Modal
          title={`Rename ${renameTarget.isDirectory ? 'folder' : 'file'} "${renameTarget.name}"`}
          onClose={() => setRenameTarget(null)}
          footer={
            <>
              <Btn onClick={() => setRenameTarget(null)} disabled={busy === 'rename'}>
                Cancel
              </Btn>
              <Btn variant="primary" onClick={() => void rename()} disabled={busy === 'rename' || renameTo.trim() === '' || renameTo.trim() === renameTarget.name}>
                {busy === 'rename' ? 'Renaming...' : 'Rename'}
              </Btn>
            </>
          }
        >
          <Field label="New name">
            <input className="input" value={renameTo} onChange={(e) => setRenameTo(e.target.value)} maxLength={120} autoFocus />
          </Field>
          {renameTarget.isDirectory ? <Notice level="warn">Renaming a folder that the server uses (for example a world or a plugin folder) can break the server. Stop the server first.</Notice> : null}
        </Modal>
      ) : null}

      {deleteTarget ? (
        <Modal
          title={`Delete ${deleteTarget.isDirectory ? 'folder' : 'file'} "${deleteTarget.name}"?`}
          onClose={() => setDeleteTarget(null)}
          footer={
            <>
              <Btn onClick={() => setDeleteTarget(null)} disabled={busy === 'delete'}>
                Cancel
              </Btn>
              <Btn
                variant="danger"
                onClick={() => void remove()}
                disabled={busy === 'delete' || (deleteTarget.isDirectory && deleteConfirm.trim() !== deleteTarget.name)}
              >
                {busy === 'delete' ? 'Deleting...' : 'Delete permanently'}
              </Btn>
            </>
          }
        >
          <p style={{ marginTop: 0 }} className="break">
            This permanently deletes <span className="mono">{deleteTarget.path}</span>
            {deleteTarget.isDirectory ? ' and everything inside it' : ''} from the server folder. This cannot be undone. Create a backup first if you are not sure.
          </p>
          {deleteTarget.isDirectory ? (
            <Field label={`Type the folder name to confirm: ${deleteTarget.name}`}>
              <input className="input" value={deleteConfirm} onChange={(e) => setDeleteConfirm(e.target.value)} placeholder={deleteTarget.name} />
            </Field>
          ) : null}
        </Modal>
      ) : null}

      {editTarget ? (
        <Modal
          title={editTarget.path}
          onClose={() => setEditTarget(null)}
          width={860}
          footer={
            <>
              <Btn onClick={() => setEditTarget(null)} disabled={savingEdit}>
                Close
              </Btn>
              {editTarget.editable ? (
                <>
                  <Btn onClick={() => void window.noma?.copy(editTarget.content)}>Copy</Btn>
                  <Btn variant="primary" onClick={() => void saveEdit()} disabled={savingEdit}>
                    {savingEdit ? 'Saving...' : 'Save file'}
                  </Btn>
                </>
              ) : null}
            </>
          }
        >
          {editTarget.editable ? (
            <>
              <textarea
                className="input"
                style={{ width: '100%', minHeight: 420, fontFamily: 'var(--mono)', fontSize: 12.5, lineHeight: 1.5 }}
                value={editTarget.content}
                onChange={(e) => setEditTarget({ ...editTarget, content: e.target.value })}
                spellCheck={false}
                wrap="off"
              />
              <p className="small faint" style={{ marginBottom: 0 }}>
                {formatBytes(editTarget.sizeBytes)} · Saved directly to the server folder. Files the server reads at startup need a server restart.
              </p>
            </>
          ) : (
            <Notice level="info">
              <span className="small">
                {editTarget.binary
                  ? `This is a binary file (${formatBytes(editTarget.sizeBytes)}). It cannot be edited as text. Download it to open it with another program.`
                  : `This file is too large to edit in the text editor (${formatBytes(editTarget.sizeBytes)}). Use the raw server.properties editor for server.properties, or edit the file on disk.`}
              </span>
            </Notice>
          )}
        </Modal>
      ) : null}

      <p className="small faint">
        The Noma folder <span className="mono">.noma</span> is protected and cannot be read, changed or deleted here. <Badge>Server folder only</Badge>
      </p>
    </>
  );
}
