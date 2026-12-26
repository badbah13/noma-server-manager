import { useState, type ReactNode } from 'react';
import type { ContentSearchResult, ContentVersion, ModRecord, PluginRecord } from '@noma/shared';
import { SERVER_TYPE_LABELS, formatBytes, isModdedType, isPluginType } from '@noma/shared';
import { apiGet, apiPost, errorText, useLoad } from '../api';
import { useApp } from '../app-context';
import { Badge, Btn, Card, Empty, ErrorNote, Modal, Notice, Spinner, Tabs, when } from '../ui';
import { toast } from '../ui';

type ContentItem = ModRecord | PluginRecord;
type Tab = 'installed' | 'browse' | 'updates';

interface ContentUpdateRow {
  fileName: string;
  name: string;
  currentVersion: string;
  version: ContentVersion;
}

export function ContentPage(props: { kind: 'mod' | 'plugin' }): ReactNode {
  const app = useApp();
  const selected = app.selected!;
  const server = selected.server;
  const isMod = props.kind === 'mod';
  const label = isMod ? 'Mods' : 'Plugins';
  const segment = isMod ? 'mods' : 'plugins';
  const supported = isMod ? isModdedType(server.type) : isPluginType(server.type);

  const [tab, setTab] = useState<Tab>('installed');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [info, setInfo] = useState<ContentItem | null>(null);
  const [removeTarget, setRemoveTarget] = useState<ContentItem | null>(null);

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ContentSearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [project, setProject] = useState<ContentSearchResult | null>(null);
  const [versions, setVersions] = useState<ContentVersion[] | null>(null);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [installing, setInstalling] = useState<string | null>(null);

  const [updates, setUpdates] = useState<ContentUpdateRow[] | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [applyTarget, setApplyTarget] = useState<ContentUpdateRow | null>(null);

  // Modpacks (mods only)
  const [modpackQuery, setModpackQuery] = useState('');
  const [modpackResults, setModpackResults] = useState<any[] | null>(null);
  const [modpackSearching, setModpackSearching] = useState(false);
  const [modpackProject, setModpackProject] = useState<any | null>(null);
  const [modpackVersions, setModpackVersions] = useState<any[] | null>(null);
  const [modpackVersionsLoading, setModpackVersionsLoading] = useState(false);
  const [modpackInstalling, setModpackInstalling] = useState<string | null>(null);

  // The list endpoint rescans the server folder and emits a change event on every call, so this page refreshes explicitly
  // (Refresh button and after each action) instead of listening to those events. That avoids a reload loop.
  const installed = useLoad<{ items: ContentItem[] }>(() => (supported ? apiGet(`/api/servers/${server.id}/${segment}`) : Promise.resolve({ items: [] })), [server.id, segment, supported]);

  if (!supported) {
    const other = isMod ? 'Plugins' : 'Mods';
    const isBedrock = server.type === 'bedrock';
    return (
      <>
        <div className="page-head">
          <div>
            <div className="page-title">{label}</div>
            <div className="page-sub">{SERVER_TYPE_LABELS[server.type]} server</div>
          </div>
        </div>
        <Card title={`${label} are not available for ${SERVER_TYPE_LABELS[server.type]} servers`}>
          <p style={{ marginTop: 0 }}>
            {isBedrock
              ? 'Minecraft Bedrock Dedicated Server does not load Java mods or plugins. Add Bedrock add-ons and behavior packs in the Files page.'
              : isMod
                ? 'Mods are loaded by Fabric, Forge and NeoForge servers. This server runs ' + SERVER_TYPE_LABELS[server.type] + ', which uses plugins instead.'
                : 'Plugins are loaded by Paper and Purpur servers. This server runs ' + SERVER_TYPE_LABELS[server.type] + ', which uses mods instead.'}
          </p>
          {isBedrock ? (
            <Btn variant="primary" onClick={() => app.navigate('files')}>
              Open Files
            </Btn>
          ) : (
            <Btn variant="primary" onClick={() => app.navigate(isMod ? 'plugins' : 'mods')}>
              Open {other}
            </Btn>
          )}
        </Card>
      </>
    );
  }

  const items = installed.data?.items ?? [];

  const doToggle = async (item: ContentItem, enabled: boolean) => {
    setBusy(`toggle:${item.fileName}`);
    setError(null);
    try {
      const res = await apiPost<{ message: string }>(`/api/servers/${server.id}/${segment}/toggle`, { fileName: item.fileName, enabled });
      toast(res.message, 'success');
      await installed.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const doRemove = async () => {
    if (!removeTarget) return;
    setBusy('remove');
    setError(null);
    try {
      const res = await apiPost<{ message: string }>(`/api/servers/${server.id}/${segment}/remove`, { fileName: removeTarget.fileName });
      toast(res.message, 'success');
      setRemoveTarget(null);
      await installed.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const search = async () => {
    setSearching(true);
    setError(null);
    setResults(null);
    try {
      const res = await apiGet<{ results: ContentSearchResult[] }>(`/api/servers/${server.id}/${segment}/search?q=${encodeURIComponent(query.trim())}`, 60_000);
      setResults(res.results);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSearching(false);
    }
  };

  const openProject = async (p: ContentSearchResult) => {
    setProject(p);
    setVersions(null);
    setVersionsLoading(true);
    setError(null);
    try {
      const res = await apiGet<{ versions: ContentVersion[] }>(`/api/servers/${server.id}/${segment}/projects/${encodeURIComponent(p.projectId)}/versions`, 60_000);
      setVersions(res.versions);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setVersionsLoading(false);
    }
  };

  const installVersion = async (v: ContentVersion) => {
    setInstalling(v.versionId);
    setError(null);
    try {
      const res = await apiPost<{ message: string }>(`/api/servers/${server.id}/${segment}/install`, { versionId: v.versionId }, 10 * 60_000);
      toast(res.message, 'success');
      setProject(null);
      setVersions(null);
      setTab('installed');
      await installed.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setInstalling(null);
    }
  };

  const checkUpdates = async () => {
    setCheckingUpdates(true);
    setError(null);
    try {
      const res = await apiGet<{ updates: ContentUpdateRow[] }>(`/api/servers/${server.id}/${segment}/updates`, 90_000);
      setUpdates(res.updates);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setCheckingUpdates(false);
    }
  };

  const applyUpdate = async () => {
    if (!applyTarget) return;
    setBusy('update');
    setError(null);
    try {
      const res = await apiPost<{ message: string }>(`/api/servers/${server.id}/updates/apply`, { kind: props.kind, id: `${props.kind}:${applyTarget.fileName}` }, 30 * 60_000);
      toast(res.message, 'success');
      setApplyTarget(null);
      setUpdates((prev) => (prev ? prev.filter((u) => u.fileName !== applyTarget.fileName) : prev));
      await installed.reload();
      await app.reloadServers();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const mcKey = (item: ContentItem): string => ('apiVersion' in item ? (item.apiVersion ? `API ${item.apiVersion}` : '—') : item.mcVersions.slice(0, 3).join(', ') || '—');

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-title">{label}</div>
          <div className="page-sub">
            {SERVER_TYPE_LABELS[server.type]} {server.mcVersion} · installed {isMod ? 'mods' : 'plugins'} come from the real server folder. New downloads come from Modrinth and are checked by hash.
          </div>
        </div>
        <div className="row gap8 wrap">
          <Btn small onClick={() => void installed.reload()} disabled={installed.loading}>
            Refresh
          </Btn>
          <Btn small variant="ghost" onClick={() => void window.noma?.openPath(`${server.dir}/${isMod ? 'mods' : 'plugins'}`)}>
            Open folder
          </Btn>
        </div>
      </div>

      {error ? <ErrorNote message={error} /> : null}
      {installed.error ? <ErrorNote message={installed.error} onRetry={() => void installed.reload()} /> : null}

      <Tabs
        tabs={[
          { id: 'installed', label: `Installed (${items.length})` },
          { id: 'browse', label: 'Browse Modrinth' },
          { id: 'updates', label: 'Updates' },
          ...(isMod ? [{ id: 'modpacks', label: 'Modpacks' }] : []),
        ]}
        active={tab}
        onChange={(t) => setTab(t)}
      />

      {tab === 'installed' ? (
        <Card
          title={`Installed ${label.toLowerCase()}`}
          subtitle="Disable renames the file to .disabled so the server skips it (restart the server to apply). Remove deletes the file from the server folder."
        >
          {installed.loading && !installed.data ? (
            <Spinner label="Scanning server files..." />
          ) : items.length === 0 ? (
            <Empty title={`No ${label.toLowerCase()} installed yet`}>
              <p>Use the "Browse Modrinth" tab to find {label.toLowerCase()} that work with {SERVER_TYPE_LABELS[server.type]} {server.mcVersion}.</p>
            </Empty>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Version</th>
                    <th>Minecraft</th>
                    <th>{isMod ? 'Loaders' : 'API'}</th>
                    <th>Status</th>
                    <th>Size</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => (
                    <tr key={item.fileName}>
                      <td>
                        <strong>{item.name}</strong>
                        <div className="small faint mono">{item.fileName}</div>
                      </td>
                      <td className="mono small">{item.version}</td>
                      <td className="small">{mcKey(item)}</td>
                      <td className="small">{'loaders' in item ? item.loaders.slice(0, 3).join(', ') || '—' : '—'}</td>
                      <td>
                        <div className="row gap6 wrap">
                          {item.enabled ? <Badge level="ok">Enabled</Badge> : <Badge>Disabled</Badge>}
                          {item.compatible === false ? (
                            <Badge level="warn" title={item.issues.join('; ')}>
                              Check compatibility
                            </Badge>
                          ) : item.compatible === true ? (
                            <Badge level="ok">Compatible</Badge>
                          ) : null}
                          {item.source === 'modrinth' ? <Badge level="accent">Modrinth</Badge> : null}
                        </div>
                        {item.issues.length > 0 ? <div className="small" style={{ color: 'var(--yellow)' }}>{item.issues[0]}</div> : null}
                      </td>
                      <td className="small muted">{formatBytes(item.sizeBytes)}</td>
                      <td>
                        <div className="actions-cell">
                          <Btn small disabled={busy !== null} onClick={() => void doToggle(item, !item.enabled)}>
                            {item.enabled ? 'Disable' : 'Enable'}
                          </Btn>
                          <Btn small onClick={() => setInfo(item)}>
                            Info
                          </Btn>
                          <Btn small variant="danger" onClick={() => setRemoveTarget(item)}>
                            Remove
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
      ) : null}

      {tab === 'browse' ? (
        <Card title="Browse Modrinth" subtitle={`Results are filtered for ${SERVER_TYPE_LABELS[server.type]} ${server.mcVersion}. Files are verified by SHA-256/SHA-512 before they are placed in the server folder.`}>
          <div className="row gap8 wrap" style={{ marginBottom: 12 }}>
            <input
              className="input"
              style={{ maxWidth: 340 }}
              placeholder={`Search ${label.toLowerCase()} on Modrinth...`}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void search()}
            />
            <Btn variant="primary" onClick={() => void search()} disabled={searching}>
              {searching ? 'Searching...' : 'Search'}
            </Btn>
          </div>
          {results === null && !searching ? (
            <p className="small muted" style={{ marginTop: 0 }}>
              Enter a name (for example "Lithium", "EssentialsX" or "Chunky") and press Search. Noma only installs a file when you choose a version and confirm.
            </p>
          ) : results && results.length === 0 ? (
            <Empty title="No matching projects found">
              <p>Try a different name, or check the Mods/Plugins tab of the other server type.</p>
            </Empty>
          ) : results ? (
            <div className="grid2">
              {results.map((r) => (
                <div key={r.projectId} className="project-card">
                  <div className="row between gap8">
                    <div>
                      <strong>{r.title}</strong>
                      <div className="small muted">
                        by {r.author} · {r.downloads.toLocaleString()} downloads
                      </div>
                    </div>
                    <Btn small onClick={() => void openProject(r)}>
                      Choose version
                    </Btn>
                  </div>
                  <div className="small muted">{r.description}</div>
                  {r.categories.length > 0 ? (
                    <div className="row gap6 wrap">
                      {r.categories.slice(0, 4).map((c) => (
                        <Badge key={c}>{c}</Badge>
                      ))}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </Card>
      ) : null}

      {tab === 'modpacks' && isMod ? (
        <Card title="Modpacks" subtitle="Install a full modpack from Modrinth. The modpack's Minecraft version and loader must match this server.">
          <div className="row gap8 wrap" style={{ marginBottom: 12 }}>
            <input className="input" style={{ maxWidth: 340 }} placeholder="Search modpacks on Modrinth..." value={modpackQuery} onChange={(e) => setModpackQuery(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void (async () => {
              setModpackSearching(true); setModpackResults(null); setError(null);
              try { const res = await apiGet<{ results: any[] }>(`/api/modpacks/search?q=${encodeURIComponent(modpackQuery.trim())}`, 60_000); setModpackResults(res.results); } catch (e) { setError(errorText(e)); } finally { setModpackSearching(false); }
            })()} />
            <Btn variant="primary" disabled={modpackSearching} onClick={async () => {
              setModpackSearching(true); setModpackResults(null); setError(null);
              try { const res = await apiGet<{ results: any[] }>(`/api/modpacks/search?q=${encodeURIComponent(modpackQuery.trim())}`, 60_000); setModpackResults(res.results); } catch (e) { setError(errorText(e)); } finally { setModpackSearching(false); }
            }}>{modpackSearching ? 'Searching...' : 'Search'}</Btn>
          </div>
          {modpackResults === null && !modpackSearching ? <p className="small muted" style={{ marginTop: 0 }}>Search for a modpack, then choose a version to install. Files are verified by hash.</p> : null}
          {modpackResults && modpackResults.length === 0 ? <Empty title="No modpacks found"><p>Try a different name.</p></Empty> : null}
          {modpackResults && modpackResults.length > 0 ? (
            <div className="grid2">
              {modpackResults.map((r) => (
                <div key={r.projectId} className="project-card">
                  <div className="row between gap8">
                    <div>
                      <strong>{r.title}</strong>
                      <div className="small muted">by {r.author} · {r.downloads.toLocaleString()} downloads</div>
                    </div>
                    <Btn small onClick={async () => {
                      setModpackProject(r); setModpackVersions(null); setModpackVersionsLoading(true); setError(null);
                      try {
                        const res = await apiGet<{ versions: any[] }>(`/api/modpacks/${encodeURIComponent(r.projectId)}/versions`, 60_000);
                        setModpackVersions(res.versions);
                      } catch (e) { setError(errorText(e)); } finally { setModpackVersionsLoading(false); }
                    }}>Choose version</Btn>
                  </div>
                  <div className="small muted">{r.description}</div>
                </div>
              ))}
            </div>
          ) : null}
        </Card>
      ) : null}

      {tab === 'updates' ? (
        <Card
          title="Content updates"
          subtitle="Noma compares installed files with Modrinth by their hash. An update stops the server if needed and always creates a safety backup first."
          actions={
            <Btn small onClick={() => void checkUpdates()} disabled={checkingUpdates}>
              {checkingUpdates ? 'Checking...' : 'Check for updates'}
            </Btn>
          }
        >
          {updates === null ? (
            <p className="small muted" style={{ marginTop: 0 }}>
              Press "Check for updates" to ask Modrinth whether newer compatible files exist for the installed {label.toLowerCase()}. Files installed from other sources are skipped.
            </p>
          ) : updates.length === 0 ? (
            <Notice level="ok">
              <span className="small">No updates were found for the installed {label.toLowerCase()}.</span>
            </Notice>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Installed</th>
                    <th>Available</th>
                    <th>File</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {updates.map((u) => (
                    <tr key={u.fileName}>
                      <td>
                        <strong>{u.name}</strong>
                      </td>
                      <td className="mono small">{u.currentVersion}</td>
                      <td className="mono small">{u.version.versionNumber}</td>
                      <td className="mono small break">{u.version.fileName}</td>
                      <td>
                        <Btn small variant="primary" onClick={() => setApplyTarget(u)}>
                          Backup &amp; update
                        </Btn>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : null}

      {info ? (
        <Modal title={info.name} onClose={() => setInfo(null)} width={640} footer={<Btn onClick={() => setInfo(null)}>Close</Btn>}>
          <dl className="kv">
            <dt>File</dt>
            <dd className="mono break">{info.fileName}</dd>
            <dt>Version</dt>
            <dd>{info.version}</dd>
            <dt>Minecraft</dt>
            <dd>{info.mcVersions.join(', ') || 'not declared'}</dd>
            {'modId' in info ? (
              <>
                <dt>Mod ID</dt>
                <dd>{info.modId ?? '—'}</dd>
              </>
            ) : null}
            {'apiVersion' in info ? (
              <>
                <dt>Plugin API</dt>
                <dd>{info.apiVersion ?? '—'}</dd>
              </>
            ) : null}
            {'loaders' in info ? (
              <>
                <dt>Loaders</dt>
                <dd>{info.loaders.join(', ') || '—'}</dd>
              </>
            ) : null}
            <dt>Authors</dt>
            <dd>{info.authors.join(', ') || '—'}</dd>
            <dt>Size</dt>
            <dd>{formatBytes(info.sizeBytes)}</dd>
            <dt>Modified</dt>
            <dd>{when(info.modifiedAt)}</dd>
            <dt>Status</dt>
            <dd>
              {info.enabled ? 'Enabled' : 'Disabled'}
              {info.compatible === false ? ' · possible compatibility problem' : ''}
            </dd>
            <dt>Source</dt>
            <dd>{info.source}</dd>
            <dt>Description</dt>
            <dd>{info.description ?? '—'}</dd>
            {info.issues.length > 0 ? (
              <>
                <dt>Issues</dt>
                <dd>
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {info.issues.map((i, n) => (
                      <li key={n}>{i}</li>
                    ))}
                  </ul>
                </dd>
              </>
            ) : null}
          </dl>
          {info.projectId ? (
            <Btn small onClick={() => void window.noma?.openExternal(`https://modrinth.com/${props.kind === 'mod' ? 'mod' : 'plugin'}/${info.projectId}`)}>
              Open project page
            </Btn>
          ) : null}
        </Modal>
      ) : null}

      {removeTarget ? (
        <Modal
          title={`Remove ${removeTarget.name}?`}
          onClose={() => setRemoveTarget(null)}
          footer={
            <>
              <Btn onClick={() => setRemoveTarget(null)} disabled={busy === 'remove'}>
                Cancel
              </Btn>
              <Btn variant="danger" onClick={() => void doRemove()} disabled={busy === 'remove'}>
                {busy === 'remove' ? 'Removing...' : 'Remove file'}
              </Btn>
            </>
          }
        >
          <p style={{ marginTop: 0 }}>
            This deletes <span className="mono">{removeTarget.fileName}</span> from the server folder. The server must be restarted to unload it. Create a backup first if you may want it back.
          </p>
        </Modal>
      ) : null}

      {project ? (
        <Modal title={`${project.title} — choose a version`} onClose={() => setProject(null)} width={680} footer={<Btn onClick={() => setProject(null)}>Close</Btn>}>
          {error ? <ErrorNote message={error} /> : null}
          {versionsLoading ? (
            <Spinner label="Loading compatible versions..." />
          ) : !versions || versions.length === 0 ? (
            <Notice level="warn">
              <span className="small">No version of this project supports {SERVER_TYPE_LABELS[server.type]} {server.mcVersion}.</span>
            </Notice>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Version</th>
                    <th>Type</th>
                    <th>Published</th>
                    <th>File</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {versions.slice(0, 30).map((v) => (
                    <tr key={v.versionId}>
                      <td>
                        <strong>{v.versionNumber}</strong>
                        <div className="small muted mono">{v.name}</div>
                      </td>
                      <td>
                        <Badge level={v.versionType === 'release' ? 'ok' : 'warn'}>{v.versionType}</Badge>
                      </td>
                      <td className="small muted" style={{ whiteSpace: 'nowrap' }}>
                        {when(v.datePublished)}
                      </td>
                      <td className="small mono break">
                        {v.fileName}
                        <div className="faint">{formatBytes(v.sizeBytes)}</div>
                      </td>
                      <td>
                        <Btn small variant="primary" disabled={installing !== null} onClick={() => void installVersion(v)}>
                          {installing === v.versionId ? 'Installing...' : 'Install'}
                        </Btn>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="small faint">Noma installs only the file for the version you choose. Existing files with the same name are replaced only after the new file passes its hash check.</p>
        </Modal>
      ) : null}

      {modpackProject && (modpackVersions || modpackVersionsLoading) ? (
        <Modal title={`${modpackProject.title} — choose a modpack version`} onClose={() => { setModpackProject(null); setModpackVersions(null); }} width={720} footer={<Btn onClick={() => { setModpackProject(null); setModpackVersions(null); }}>Close</Btn>}>
          {modpackVersionsLoading ? <Spinner label="Loading versions..." /> : null}
          {modpackVersions && modpackVersions.length === 0 ? <Notice level="warn"><span className="small">No versions found.</span></Notice> : null}
          {modpackVersions && modpackVersions.length > 0 ? (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Version</th><th>Minecraft</th><th>Loader</th><th>File</th><th /></tr></thead>
                <tbody>
                  {modpackVersions.slice(0, 20).map((v: any) => (
                    <tr key={v.versionId}>
                      <td><strong>{v.versionNumber}</strong><div className="small muted mono">{v.name}</div></td>
                      <td className="small">{v.gameVersions.join(', ')}</td>
                      <td className="small">{v.loaders.join(', ')}</td>
                      <td className="small mono break">{v.fileName}</td>
                      <td>
                        <Btn small variant="primary" disabled={modpackInstalling !== null} onClick={async () => {
                          setModpackInstalling(v.versionId); setError(null);
                          try {
                            const res = await apiPost<{ installed: boolean; message: string }>(`/api/servers/${server.id}/modpacks/install`, { downloadUrl: v.downloadUrl, sha512: v.sha512 }, 30 * 60_000);
                            toast(res.message, 'success');
                            setModpackProject(null); setModpackVersions(null);
                            await installed.reload();
                          } catch (e) { setError(errorText(e)); } finally { setModpackInstalling(null); }
                        }}>
                          {modpackInstalling === v.versionId ? 'Installing...' : 'Install'}
                        </Btn>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </Modal>
      ) : null}

      {applyTarget ? (
        <Modal
          title={`Backup & update ${applyTarget.name}`}
          onClose={() => (busy === 'update' ? undefined : setApplyTarget(null))}
          footer={
            <>
              <Btn onClick={() => setApplyTarget(null)} disabled={busy === 'update'}>
                Cancel
              </Btn>
              <Btn variant="primary" onClick={() => void applyUpdate()} disabled={busy === 'update'}>
                {busy === 'update' ? 'Updating...' : 'Create backup & update'}
              </Btn>
            </>
          }
        >
          <p style={{ marginTop: 0 }}>Noma stops the server if it is running, creates a safety backup, then replaces the old file with the new verified file and starts the server again if it was running.</p>
          <dl className="kv">
            <dt>Installed</dt>
            <dd className="mono">{applyTarget.currentVersion}</dd>
            <dt>Available</dt>
            <dd className="mono">{applyTarget.version.versionNumber}</dd>
            <dt>New file</dt>
            <dd className="mono break">{applyTarget.version.fileName}</dd>
          </dl>
        </Modal>
      ) : null}
    </>
  );
}
