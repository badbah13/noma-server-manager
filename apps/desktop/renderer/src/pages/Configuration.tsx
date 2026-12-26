import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { FileContent, JsonConfigFile, PropertiesView, PropertyDefinition } from '@noma/shared';
import { apiGet, apiPost, apiPut, errorText, useLoad } from '../api';
import { useApp } from '../app-context';
import { Badge, Btn, Card, ErrorNote, Notice, Spinner, Tabs, Toggle, toast } from '../ui';

type Tab = 'basic' | 'gameplay' | 'world' | 'network' | 'advanced' | 'raw' | 'files';
type PropertiesResponse = PropertiesView & { eulaAccepted?: boolean };

const GROUPS: Array<{ id: Tab; label: string }> = [
  { id: 'basic', label: 'Basic' },
  { id: 'gameplay', label: 'Gameplay' },
  { id: 'world', label: 'World' },
  { id: 'network', label: 'Network' },
  { id: 'advanced', label: 'Advanced' },
  { id: 'raw', label: 'Raw server.properties' },
  { id: 'files', label: 'Lists (whitelist, ops, bans)' },
];

const CONFIG_FILES: Array<{ file: JsonConfigFile['file']; label: string; hint: string }> = [
  { file: 'whitelist.json', label: 'whitelist.json', hint: 'Players allowed to join when the whitelist is on.' },
  { file: 'ops.json', label: 'ops.json', hint: 'Server operators and their permission level.' },
  { file: 'banned-players.json', label: 'banned-players.json', hint: 'Banned players with reason and expiry.' },
  { file: 'banned-ips.json', label: 'banned-ips.json', hint: 'Banned IP addresses.' },
];

const GROUP_KEYS: Record<string, string[]> = {
  basic: ['motd', 'online-mode', 'white-list', 'enforce-whitelist', 'enable-status', 'hide-online-players'],
  gameplay: ['difficulty', 'gamemode', 'force-gamemode', 'pvp', 'hardcore', 'allow-flight', 'spawn-protection', 'enable-command-block', 'player-idle-timeout'],
  world: ['level-name', 'level-seed', 'level-type', 'allow-nether', 'view-distance', 'simulation-distance', 'max-world-size', 'generate-structures', 'spawn-monsters', 'spawn-animals', 'spawn-npcs'],
  network: ['server-port', 'server-ip', 'max-players', 'network-compression-threshold', 'enable-query', 'query.port', 'enable-rcon', 'rcon.port', 'max-tick-time', 'rate-limit', 'prevent-proxy-connections'],
  advanced: [
    'enable-jmx-monitoring',
    'sync-chunk-writes',
    'region-file-compression',
    'pause-when-empty-seconds',
    'use-native-transport',
    'max-entity-collisions',
    'entity-broadcast-range-percentage',
    'max-chained-neighbor-updates',
    'require-resource-pack',
    'resource-pack',
    'resource-pack-prompt',
    'initial-enabled-packs',
  ],
};

export function ConfigPage(): ReactNode {
  const app = useApp();
  const selected = app.selected!;
  const server = selected.server;
  const [tab, setTab] = useState<Tab>('basic');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const props = useLoad<PropertiesResponse>(() => apiGet(`/api/servers/${server.id}/config/properties`), [server.id, server.installed]);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [rawText, setRawText] = useState<string | null>(null);
  const [rawLoaded, setRawLoaded] = useState(false);
  const [rawSaving, setRawSaving] = useState(false);

  const [file, setFile] = useState<JsonConfigFile['file']>('whitelist.json');
  const [fileContent, setFileContent] = useState<string>('[]');
  const [fileExists, setFileExists] = useState<boolean>(true);
  const [fileLoading, setFileLoading] = useState(false);
  const [fileSaving, setFileSaving] = useState(false);

  useEffect(() => {
    setEdits({});
    setRawText(null);
    setRawLoaded(false);
    setError(null);
  }, [server.id]);

  const loadRaw = async () => {
    setError(null);
    try {
      const res = await apiGet<FileContent>(`/api/servers/${server.id}/files/content?path=${encodeURIComponent('server.properties')}`);
      setRawText(res.editable ? (res.content ?? '') : (props.data?.raw ?? ''));
    } catch {
      setRawText(props.data?.raw ?? '');
    } finally {
      setRawLoaded(true);
    }
  };

  useEffect(() => {
    if (tab === 'raw' && !rawLoaded) void loadRaw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, rawLoaded]);

  const loadFile = async (which: JsonConfigFile['file']) => {
    setFile(which);
    setFileLoading(true);
    setError(null);
    try {
      const res = await apiGet<JsonConfigFile>(`/api/servers/${server.id}/config/file?file=${encodeURIComponent(which)}`);
      setFileExists(res.exists);
      setFileContent(res.exists ? res.content : '[]');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setFileLoading(false);
    }
  };

  useEffect(() => {
    if (tab === 'files') void loadFile(file);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, server.id]);

  const currentValues = useMemo(() => {
    const base: Record<string, string> = { ...(props.data?.values ?? {}) };
    for (const [k, v] of Object.entries(edits)) base[k] = v;
    return base;
  }, [props.data, edits]);

  const changedKeys = Object.keys(edits).filter((k) => edits[k] !== (props.data?.values[k] ?? ''));

  const invalidKey = useMemo(() => {
    for (const key of changedKeys) {
      const def = (props.data?.definitions ?? []).find((d) => d.key === key);
      const value = edits[key] ?? '';
      if (!def) continue;
      if (def.type === 'number') {
        const n = Number(value);
        if (value.trim() === '' || !Number.isFinite(n)) return `${def.label} must be a number.`;
        if (def.min !== undefined && n < def.min) return `${def.label} must be at least ${def.min}.`;
        if (def.max !== undefined && n > def.max) return `${def.label} must be at most ${def.max}.`;
      }
    }
    return null;
  }, [changedKeys, edits, props.data]);

  const saveProperties = async () => {
    if (changedKeys.length === 0 || invalidKey) return;
    setSaving(true);
    setError(null);
    try {
      const changes: Record<string, string> = {};
      for (const k of changedKeys) changes[k] = edits[k] ?? '';
      await apiPut(`/api/servers/${server.id}/config/properties`, { changes });
      toast(`${changedKeys.length} setting${changedKeys.length === 1 ? '' : 's'} saved to server.properties.`, 'success');
      setEdits({});
      await props.reload();
      setRawLoaded(false);
      await app.reloadServers();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  const saveRaw = async () => {
    if (rawText === null) return;
    setRawSaving(true);
    setError(null);
    try {
      await apiPut(`/api/servers/${server.id}/files/content`, { path: 'server.properties', content: rawText });
      toast('server.properties saved.', 'success');
      setRawLoaded(false);
      await props.reload();
      await app.reloadServers();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setRawSaving(false);
    }
  };

  const saveJsonFile = async () => {
    setFileSaving(true);
    setError(null);
    try {
      JSON.parse(fileContent);
    } catch {
      setError(`${file} is not valid JSON. Fix the brackets, quotes and commas before saving.`);
      setFileSaving(false);
      return;
    }
    try {
      await apiPut(`/api/servers/${server.id}/config/file`, { file, content: fileContent });
      toast(`${file} saved.`, 'success');
      setFileExists(true);
      setFileLoading(true);
      try {
        const res = await apiGet<JsonConfigFile>(`/api/servers/${server.id}/config/file?file=${encodeURIComponent(file)}`);
        setFileExists(res.exists);
        setFileContent(res.exists ? res.content : '[]');
      } finally {
        setFileLoading(false);
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setFileSaving(false);
    }
  };

  const renderProp = (def: PropertyDefinition): ReactNode => {
    const key = def.key;
    const value = currentValues[key] ?? '';
    const changed = (edits[key] ?? props.data?.values[key] ?? '') !== (props.data?.values[key] ?? '');
    const setValue = (v: string) => setEdits((prev) => ({ ...prev, [key]: v }));
    const sensitive = key === 'online-mode' && value === 'false';
    return (
      <div key={key} className="prop-row">
        <div className="prop-label">
          {def.label}
          {def.restartRequired ? (
            <Badge level="warn" title="Restart the server to apply this change">
              restart
            </Badge>
          ) : null}
          {changed ? <Badge level="accent">edited</Badge> : null}
        </div>
        {def.description ? <div className="prop-desc">{def.description}</div> : null}
        {def.type === 'boolean' ? (
          <Toggle checked={value === 'true'} onChange={(v) => setValue(v ? 'true' : 'false')} label={value === 'true' ? 'On (true)' : 'Off (false)'} />
        ) : def.type === 'enum' ? (
          <select className="input" value={value} onChange={(e) => setValue(e.target.value)}>
            {(def.options ?? []).map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
            {def.options && !def.options.includes(value) ? <option value={value}>{value} (current)</option> : null}
          </select>
        ) : def.type === 'number' ? (
          <input className="input" type="number" value={value} min={def.min} max={def.max} onChange={(e) => setValue(e.target.value)} />
        ) : (
          <input className="input" value={value} onChange={(e) => setValue(e.target.value)} />
        )}
        {sensitive ? <div className="small" style={{ color: 'var(--yellow)', marginTop: 4 }}>Warning: anyone can join with any name when online mode is off. Use the whitelist or keep online mode on.</div> : null}
        {key === 'server-port' && String(value) !== String(props.data?.values['server-port'] ?? '') ? (
          <div className="small" style={{ color: 'var(--yellow)', marginTop: 4 }}>The port change takes effect after a server restart. Open the new port on your firewall or router too.</div>
        ) : null}
      </div>
    );
  };

  const defs = props.data?.definitions ?? [];
  const tabDefs: PropertyDefinition[] =
    tab === 'raw' || tab === 'files'
      ? []
      : server.type === 'bedrock'
        ? defs.filter((d) => d.group === tab)
        : (GROUP_KEYS[tab] ?? []).map((k) => defs.find((d) => d.key === k)).filter((d): d is PropertyDefinition => Boolean(d));
  const unknownKeys = props.data?.unknownKeys ?? [];

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-title">Configuration</div>
          <div className="page-sub">
            Edit <span className="mono">server.properties</span> with a friendly form, or use the raw editor. Unknown and custom properties are always preserved.
          </div>
        </div>
        {tab !== 'raw' && tab !== 'files' && changedKeys.length > 0 ? (
          <div className="row gap8">
            <Btn onClick={() => setEdits({})} disabled={saving}>
              Discard changes
            </Btn>
            <Btn variant="primary" onClick={() => void saveProperties()} disabled={saving || invalidKey !== null}>
              {saving ? 'Saving...' : `Save ${changedKeys.length} change${changedKeys.length === 1 ? '' : 's'}`}
            </Btn>
          </div>
        ) : null}
      </div>

      {error ? <ErrorNote message={error} /> : null}
      {props.error ? <ErrorNote message={props.error} onRetry={() => void props.reload()} /> : null}
      {invalidKey ? <ErrorNote message={invalidKey} /> : null}

      {props.data && props.data.eulaAccepted === false ? (
        <Notice level="warn">
          <div className="row between wrap gap8">
            <span>The EULA is not accepted. The server cannot start until you accept it.</span>
            <Btn
              small
              variant="primary"
              onClick={() => {
                void apiPost(`/api/servers/${server.id}/eula`, { accepted: true })
                  .then(async () => {
                    toast('EULA accepted.', 'success');
                    await props.reload();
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

      <Tabs tabs={GROUPS} active={tab} onChange={(t) => setTab(t)} />

      {tab !== 'raw' && tab !== 'files' ? (
        <Card title={GROUPS.find((g) => g.id === tab)?.label} subtitle="Changes are written to server.properties when you press Save. Settings marked 'restart' need a server restart.">
          {props.loading && !props.data ? (
            <Spinner label="Reading server.properties..." />
          ) : !props.data ? (
            <Notice level="warn">server.properties could not be read.</Notice>
          ) : tabDefs.length === 0 ? (
            <Notice level="info">
              <span className="small">This Minecraft version does not use any settings of this group. Use the raw editor to see every property of this server.</span>
            </Notice>
          ) : (
            <div className="properties-grid">{tabDefs.map((d) => renderProp(d))}</div>
          )}
          {props.data && tab === 'basic' && currentValues['white-list'] !== 'true' && currentValues['online-mode'] === 'false' ? (
            <Notice level="warn">
              <span className="small">Online mode is off and the whitelist is off. Anyone who knows your address can join with any name.</span>
            </Notice>
          ) : null}
          {unknownKeys.length > 0 && tab === 'advanced' ? (
            <Notice level="info">
              <span className="small">
                {unknownKeys.length} propert{unknownKeys.length === 1 ? 'y is' : 'ies are'} not known to this Noma version (for example from a plugin or a newer Minecraft version):{' '}
                <span className="mono">{unknownKeys.slice(0, 12).join(', ')}</span>. They are kept unchanged in the file and can be edited in the raw editor.
              </span>
            </Notice>
          ) : null}
        </Card>
      ) : null}

      {tab === 'raw' ? (
        <Card
          title="Raw server.properties editor"
          subtitle="Edit the file exactly as it is. Lines starting with # are comments. Unknown properties stay untouched."
          actions={
            <>
              <Btn small onClick={() => void loadRaw()}>
                Reload from disk
              </Btn>
              <Btn small variant="primary" onClick={() => void saveRaw()} disabled={rawSaving || rawText === null || rawText === (props.data?.raw ?? rawText)}>
                {rawSaving ? 'Saving...' : 'Save raw file'}
              </Btn>
            </>
          }
        >
          {rawText === null ? (
            <Spinner label="Reading server.properties..." />
          ) : (
            <>
              <textarea
                className="input"
                style={{ width: '100%', minHeight: 420, fontFamily: 'var(--mono)', fontSize: 12.5, lineHeight: 1.5 }}
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                spellCheck={false}
                wrap="off"
              />
              <p className="small faint">The file is validated before saving. Comments and properties Noma does not know are kept as they are. Changes need a server restart.</p>
            </>
          )}
        </Card>
      ) : null}

      {tab === 'files' ? (
        <Card
          title="Server lists"
          subtitle="These JSON files are read and written by Minecraft itself. You can also manage whitelist and bans from the Players page while the server runs."
          actions={
            <>
              <Btn small onClick={() => void loadFile(file)} disabled={fileLoading}>
                Reload
              </Btn>
              <Btn small variant="primary" onClick={() => void saveJsonFile()} disabled={fileSaving || fileLoading}>
                {fileSaving ? 'Saving...' : 'Save file'}
              </Btn>
            </>
          }
        >
          <Tabs tabs={CONFIG_FILES.map((f) => ({ id: f.file, label: f.label }))} active={file} onChange={(f) => void loadFile(f)} />
          <p className="small muted" style={{ marginTop: 0 }}>
            {CONFIG_FILES.find((f) => f.file === file)?.hint}
          </p>
          {!fileExists && !fileLoading ? (
            <Notice level="info">
              <span className="small">{file} does not exist yet. Save the template below to create it (or let Minecraft create it).</span>
            </Notice>
          ) : null}
          {fileLoading ? (
            <Spinner label={`Reading ${file}...`} />
          ) : (
            <textarea
              className="input"
              style={{ width: '100%', minHeight: 300, fontFamily: 'var(--mono)', fontSize: 12.5, lineHeight: 1.5 }}
              value={fileContent}
              onChange={(e) => setFileContent(e.target.value)}
              spellCheck={false}
            />
          )}
          <p className="small faint" style={{ marginBottom: 0 }}>
            The file is checked as JSON before saving and validated again on the server side.
          </p>
        </Card>
      ) : null}

      {props.data ? (
        <p className="small faint">
          File: <span className="mono">{props.data.path}</span>
          {unknownKeys.length > 0 ? ` · ${unknownKeys.length} custom or unknown keys kept safe` : ''}
        </p>
      ) : null}
    </>
  );
}
