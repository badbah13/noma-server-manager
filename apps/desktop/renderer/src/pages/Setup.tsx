import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type {
  ImportDetection,
  ImportInput,
  JavaRuntime,
  ServerCreateInput,
  ServerRecord,
  ServerType,
  SystemInfo,
  VersionDescriptor,
} from '@noma/shared';
import { SERVER_TYPE_LABELS } from '@noma/shared';
import { apiGet, apiPost, errorText, onEvent } from '../api';
import { Badge, Btn, Card, ErrorNote, Field, Notice, Spinner, StatusBadge, toast } from '../ui';

interface SetupProps {
  mode: 'onboarding' | 'create' | 'import';
  onDone: (serverId: string) => void;
  onCancel: () => void;
  onSkip: () => void;
  onImported: () => void;
}

type Step = 'welcome' | 'edition' | 'java' | 'software' | 'version' | 'name' | 'location' | 'memory' | 'eula' | 'install';

const SOFTWARE: Array<{ id: ServerType; title: string; sub: string }> = [
  { id: 'paper', title: 'Paper', sub: 'Fast and popular. Supports plugins.' },
  { id: 'purpur', title: 'Purpur', sub: 'Paper with extra configuration options.' },
  { id: 'vanilla', title: 'Vanilla', sub: 'The official Minecraft server.' },
  { id: 'fabric', title: 'Fabric', sub: 'Lightweight modding platform.' },
  { id: 'forge', title: 'Forge', sub: 'Classic modding platform.' },
  { id: 'neoforge', title: 'NeoForge', sub: 'Modern fork of Forge.' },
];

const STEP_LABELS: Partial<Record<Step, string>> = {
  welcome: 'Welcome',
  edition: 'Edition',
  java: 'Java',
  software: 'Software',
  version: 'Version',
  name: 'Name',
  location: 'Location',
  memory: 'Memory',
  eula: 'EULA',
  install: 'Install',
};

function safeMaxMemory(totalMb: number): number {
  const seventyFive = Math.floor((totalMb * 0.75) / 256) * 256;
  return Math.max(512, Math.min(seventyFive, totalMb - 768));
}

function gb(mb: number): string {
  return mb >= 1024 ? `${Math.round((mb / 1024) * 10) / 10} GB` : `${mb} MB`;
}

const PRESET_MEMORY = [1024, 2048, 4096, 6144, 8192, 12288];

export function Setup(props: SetupProps): ReactNode {
  const [flow, setFlow] = useState<'create' | 'import' | null>(props.mode === 'onboarding' ? null : props.mode === 'import' ? 'import' : 'create');
  const [step, setStep] = useState<Step>(props.mode === 'onboarding' ? 'welcome' : props.mode === 'import' ? 'welcome' : 'edition');

  // Java
  const [runtimes, setRuntimes] = useState<JavaRuntime[]>([]);
  const [system, setSystem] = useState<SystemInfo | null>(null);
  const [javaLoading, setJavaLoading] = useState(false);
  const [javaError, setJavaError] = useState<string | null>(null);
  const [javaPath, setJavaPath] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<number | null>(null);

  // Server choices
  const [edition, setEdition] = useState<'java' | 'bedrock'>('java');
  const [type, setType] = useState<ServerType>('paper');
  const [versions, setVersions] = useState<VersionDescriptor[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const [versionFilter, setVersionFilter] = useState('');
  const [mcVersion, setMcVersion] = useState<string | null>(null);
  const [name, setName] = useState('My SMP');
  const [port, setPort] = useState('25565');
  const [customDir, setCustomDir] = useState('');
  const [memoryMb, setMemoryMb] = useState(2048);
  const [eulaChecked, setEulaChecked] = useState(false);

  // Install
  const [installPhase, setInstallPhase] = useState<'form' | 'creating' | 'installing' | 'failed'>('form');
  const [installMessage, setInstallMessage] = useState('');
  const [installPercent, setInstallPercent] = useState<number | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const createdIdRef = useRef<string | null>(null);

  // Import
  const [importPath, setImportPath] = useState<string | null>(null);
  const [importDetection, setImportDetection] = useState<ImportDetection | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importName, setImportName] = useState('');
  const [importMemory, setImportMemory] = useState(2048);
  const [importing, setImporting] = useState(false);

  const loadJava = async () => {
    setJavaLoading(true);
    setJavaError(null);
    try {
      const res = await apiGet<{ runtimes: JavaRuntime[]; system: SystemInfo }>('/api/java', 90_000);
      setRuntimes(res.runtimes);
      setSystem(res.system);
      let preferred: string | null = null;
      try {
        const s = await apiGet<{ defaultJavaPath: string | null }>('/api/settings');
        if (s.defaultJavaPath && res.runtimes.some((r) => r.path === s.defaultJavaPath)) preferred = s.defaultJavaPath;
      } catch {
        // Settings are optional here.
      }
      setJavaPath((prev) => prev ?? preferred ?? res.runtimes[0]?.path ?? null);
      const max = safeMaxMemory(res.system.totalMemoryMb);
      setMemoryMb((prev) => Math.min(Math.max(prev, 512), max));
      setImportMemory((prev) => Math.min(Math.max(prev, 512), max));
    } catch (e) {
      setJavaError(errorText(e));
    } finally {
      setJavaLoading(false);
    }
  };

  useEffect(() => {
    if (flow && runtimes.length === 0 && !javaLoading && !system) void loadJava();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flow]);

  // Load versions when entering the version step or changing the software type.
  useEffect(() => {
    if (step !== 'version') return;
    let cancelled = false;
    setVersionsLoading(true);
    setVersionsError(null);
    setVersions([]);
    apiGet<{ type: ServerType; versions: VersionDescriptor[] }>(`/api/versions/${type}`, 60_000)
      .then((res) => {
        if (cancelled) return;
        setVersions(res.versions);
        setMcVersion((prev) => (prev && res.versions.some((v) => v.version === prev) ? prev : (res.versions[0]?.version ?? null)));
      })
      .catch((e: unknown) => {
        if (!cancelled) setVersionsError(errorText(e));
      })
      .finally(() => {
        if (!cancelled) setVersionsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [step, type]);

  // Listen to install progress events.
  useEffect(() => {
    if (installPhase !== 'installing' || !createdIdRef.current) return;
    const unsubscribe = onEvent((event) => {
      if (event.type === 'server:install' && event.data.serverId === createdIdRef.current) {
        setInstallMessage(event.data.message);
        setInstallPercent(event.data.percent);
      }
    });
    return unsubscribe;
  }, [installPhase]);

  const requiredJavaText = (v: string): string => {
    const parts = v.split('.').map(Number);
    if (parts[0] === 1) {
      if ((parts[1] ?? 0) <= 16) return 'Java 8';
      if ((parts[1] ?? 0) === 17) return 'Java 16+';
      if ((parts[1] ?? 0) <= 20 && ((parts[2] ?? 0) <= 4 || parts.length < 3)) return 'Java 17+';
      return 'Java 21+';
    }
    return 'Java 25';
  };

  const downloadJava = async (major: number) => {
    setDownloading(major);
    setJavaError(null);
    try {
      const res = await apiPost<{ runtime: JavaRuntime }>('/api/java/install', { major }, 20 * 60_000);
      toast(`Java ${res.runtime.major} downloaded and ready.`, 'success');
      const list = await apiGet<{ runtimes: JavaRuntime[]; system: SystemInfo }>('/api/java', 90_000);
      setRuntimes(list.runtimes);
      setJavaPath(res.runtime.path);
    } catch (e) {
      setJavaError(errorText(e));
    } finally {
      setDownloading(null);
    }
  };

  const chooseCustomDir = async () => {
    const dir = await window.noma?.chooseFolder('Choose a folder for the server');
    if (dir) setCustomDir(dir);
  };

  const startInstall = async () => {
    setInstallPhase('creating');
    setInstallError(null);
    setInstallMessage('Creating the server...');
    try {
      if (edition === 'java' && !javaPath) throw new Error('Choose a Java runtime first.');
      if (!mcVersion) throw new Error('Choose a Minecraft version first.');
      const input: ServerCreateInput = {
        name: name.trim(),
        type,
        mcVersion,
        dir: customDir.trim(),
        javaPath: edition === 'bedrock' ? '' : (javaPath ?? ''),
        memoryMb,
        port: Number(port),
        eulaAccepted: edition === 'bedrock' ? true : eulaChecked,
      };
      const created = await apiPost<{ server: ServerRecord }>('/api/servers', input, 120_000);
      createdIdRef.current = created.server.id;
      setInstallPhase('installing');
      setInstallMessage('Starting the installation...');
      setInstallPercent(null);
      await apiPost(`/api/servers/${created.server.id}/install`, {}, 45 * 60_000);
      toast(`"${created.server.name}" is installed and ready.`, 'success');
      props.onDone(created.server.id);
    } catch (e) {
      setInstallError(errorText(e));
      setInstallPhase('failed');
    }
  };

  const inspectImport = async (dir?: string) => {
    const target = dir ?? (await window.noma?.chooseFolder('Choose the existing server folder (or its server.jar)'));
    if (!target) return;
    setImportPath(target);
    setImportBusy(true);
    setImportError(null);
    setImportDetection(null);
    try {
      const det = await apiPost<ImportDetection>('/api/import/inspect', { path: target }, 90_000);
      setImportDetection(det);
      const base = target.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
      if (!importName) setImportName(base.replace(/\.jar$/i, '') || 'Imported server');
    } catch (e) {
      setImportError(errorText(e));
    } finally {
      setImportBusy(false);
    }
  };

  const runImport = async () => {
    if (!importPath) return;
    setImporting(true);
    setImportError(null);
    try {
      if (!javaPath) throw new Error('Choose a Java runtime first.');
      const input: ImportInput = { path: importPath, name: importName.trim() || undefined, javaPath, memoryMb: importMemory };
      const res = await apiPost<{ server: ServerRecord }>('/api/import', input, 5 * 60_000);
      toast(`Imported "${res.server.name}".`, 'success');
      props.onImported();
      props.onDone(res.server.id);
    } catch (e) {
      setImportError(errorText(e));
    } finally {
      setImporting(false);
    }
  };

  // ------------------------------------------------------------------ header

  const createSteps: Step[] = edition === 'bedrock' ? ['edition', 'version', 'name', 'location', 'install'] : ['edition', 'java', 'software', 'version', 'name', 'location', 'memory', 'eula', 'install'];
  const stepIndex = flow === 'create' ? createSteps.indexOf(step) : -1;
  const maxMem = system ? safeMaxMemory(system.totalMemoryMb) : 8192;

  const filteredVersions = useMemo(() => {
    const q = versionFilter.trim().toLowerCase();
    return q ? versions.filter((v) => v.version.toLowerCase().includes(q)) : versions;
  }, [versions, versionFilter]);

  // ------------------------------------------------------------------ import flow

  if (flow === 'import') {
    return (
      <div className="content" style={{ height: '100vh', overflowY: 'auto' }}>
        <div className="wizard">
          <div className="wizard-head">
            <div className="brand-mark">N</div>
            <div>
              <div className="page-title">Import an existing server</div>
              <div className="page-sub">Noma detects the software, version, mods, plugins and world without changing any files.</div>
            </div>
          </div>
          {importError ? <ErrorNote message={importError} /> : null}
          <Card title="1. Choose the server folder" subtitle="Select the folder that contains server.jar, or select the server jar itself.">
            <div className="row gap8 wrap">
              <Btn variant="primary" onClick={() => void inspectImport()} disabled={importBusy}>
                Choose folder...
              </Btn>
              {importPath ? <span className="mono break muted">{importPath}</span> : null}
              {importBusy ? <Spinner label="Inspecting server files..." /> : null}
            </div>
            {importDetection ? (
              <div style={{ marginTop: 14 }}>
                <div className="divider" />
                <div className="card-title" style={{ marginBottom: 8 }}>
                  Detected Server
                </div>
                {!importDetection.valid ? (
                  <Notice level="warn">
                    Noma could not fully detect this server. You can still import the folder and set it up manually in the files and settings pages.
                  </Notice>
                ) : null}
                <dl className="kv">
                  <dt>Type</dt>
                  <dd>{importDetection.type ? SERVER_TYPE_LABELS[importDetection.type] : 'Unknown'}</dd>
                  <dt>Minecraft</dt>
                  <dd>{importDetection.mcVersion ?? 'Unknown'}</dd>
                  {importDetection.loaderVersion ? (
                    <>
                      <dt>Loader</dt>
                      <dd>{importDetection.loaderVersion}</dd>
                    </>
                  ) : null}
                  <dt>Mods / Plugins</dt>
                  <dd>
                    {importDetection.mods} mods, {importDetection.plugins} plugins
                  </dd>
                  <dt>World</dt>
                  <dd>{importDetection.world ?? 'none found (a new world will be created)'}</dd>
                  <dt>Java required</dt>
                  <dd>{importDetection.javaMajorRequired ? `Java ${importDetection.javaMajorRequired}` : 'Unknown'}</dd>
                  <dt>Port</dt>
                  <dd>{importDetection.port}</dd>
                  <dt>EULA</dt>
                  <dd>{importDetection.eula ? 'Accepted in the existing files' : 'Not accepted yet'}</dd>
                </dl>
                {importDetection.notes.length > 0 ? (
                  <ul className="small muted" style={{ margin: '10px 0 0', paddingLeft: 18 }}>
                    {importDetection.notes.map((n, i) => (
                      <li key={i}>{n}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </Card>

          {importDetection ? (
            <Card title="2. Import options">
              {javaError ? <ErrorNote message={javaError} onRetry={() => void loadJava()} /> : null}
              {javaLoading && runtimes.length === 0 ? <Spinner label="Detecting Java runtimes..." /> : null}
              <Field label="Server name">
                <input className="input" value={importName} onChange={(e) => setImportName(e.target.value)} maxLength={48} />
              </Field>
              <Field label="Java runtime" hint="Pick a Java version that matches the Minecraft version of this server (see 'Java required' above).">
                <select className="input" value={javaPath ?? ''} onChange={(e) => setJavaPath(e.target.value || null)}>
                  <option value="">Choose... ({runtimes.length} found)</option>
                  {runtimes.map((r) => (
                    <option key={r.path} value={r.path}>
                      Java {r.major} ({r.version}, {r.architecture}) — {r.path}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={`Memory: ${gb(importMemory)}`} hint={`This computer has ${system ? gb(system.totalMemoryMb) : '?'} RAM. Maximum allowed: ${gb(maxMem)}.`}>
                <input type="range" min={512} max={maxMem} step={256} value={importMemory} onChange={(e) => setImportMemory(Number(e.target.value))} style={{ width: '100%' }} />
              </Field>
              <div className="row gap8 wrap">
                <Btn variant="primary" onClick={() => void runImport()} disabled={importing || !javaPath || !importDetection}>
                  {importing ? 'Importing...' : 'Import server'}
                </Btn>
                <Btn onClick={() => void inspectImport()} disabled={importing}>
                  Choose another folder
                </Btn>
              </div>
              <p className="small faint" style={{ marginTop: 10 }}>
                Importing adds the folder to Noma. Your existing files stay where they are and are not changed.
              </p>
            </Card>
          ) : null}

          <div className="wizard-foot">
            <Btn variant="ghost" onClick={() => (props.mode === 'onboarding' ? setFlow(null) : props.onCancel())} disabled={importing}>
              Back
            </Btn>
            {props.mode === 'onboarding' ? <Btn variant="ghost" onClick={props.onSkip}>Skip setup</Btn> : null}
          </div>
        </div>
      </div>
    );
  }

  // ------------------------------------------------------------------ welcome step

  if (step === 'welcome' || !flow) {
    return (
      <div className="content" style={{ height: '100vh', overflowY: 'auto' }}>
        <div className="wizard">
          <div className="wizard-head">
            <div className="brand-mark" style={{ width: 40, height: 40, fontSize: 19 }}>
              N
            </div>
            <div>
              <div className="page-title">Noma Server Manager</div>
              <div className="page-sub">Manage your Minecraft servers without complicated commands.</div>
            </div>
          </div>
          <Card>
            <p style={{ marginTop: 0 }}>
              Noma installs the server software, detects Java, writes the configuration and starts your server with one click. Everything runs on this computer.
            </p>
            <div className="project-card" style={{ marginTop: 10 }}>
              <div className="check-title">External access with Bore.pub</div>
              <div className="small muted">After you create a server, open External access to enable Bore.pub: a free public tunnel with no account and no signup. Port forwarding and Playit.gg are also available.</div>
            </div>
            <div className="choices">
              <button
                className="choice"
                onClick={() => {
                  setFlow('create');
                  setStep('edition');
                }}
              >
                <span className="choice-title">Create server</span>
                <span className="choice-sub">Choose a version and software, Noma installs it for you.</span>
              </button>
              <button
                className="choice"
                onClick={() => {
                  setFlow('import');
                  setStep('welcome');
                }}
              >
                <span className="choice-title">Import existing server</span>
                <span className="choice-sub">Add a server folder you already have. Nothing is changed.</span>
              </button>
              <button className="choice" onClick={props.onSkip}>
                <span className="choice-title">Skip</span>
                <span className="choice-sub">Open the dashboard. You can create a server at any time.</span>
              </button>
            </div>
          </Card>
          <p className="small faint">
            Noma Server Manager is not an official Minecraft product. It is not approved by or associated with Mojang or Microsoft. You must accept the Minecraft EULA to run a
            server.
          </p>
        </div>
      </div>
    );
  }

  // ------------------------------------------------------------------ create flow

  return (
    <div className="content" style={{ height: '100vh', overflowY: 'auto' }}>
      <div className="wizard">
        <div className="wizard-head">
          <div className="brand-mark">N</div>
          <div className="grow">
            <div className="page-title">Create a Minecraft server</div>
            <div className="page-sub">Follow the steps. You can change everything later.</div>
          </div>
          {props.mode !== 'onboarding' ? (
            <Btn variant="ghost" onClick={props.onCancel} disabled={installPhase === 'installing' || installPhase === 'creating'}>
              Cancel
            </Btn>
          ) : null}
        </div>

        <div className="steps">
          {createSteps.map((s, i) => (
            <div key={s} className={`step ${s === step ? 'active' : i < stepIndex ? 'done' : ''}`}>
              {i + 1}. {STEP_LABELS[s]}
            </div>
          ))}
        </div>

        {step === 'edition' ? (
          <Card title={`Step ${stepIndex + 1} — Edition`} subtitle="Choose whether you want a Java Edition or Bedrock Edition server.">
            <div className="choices">
              <button className={`choice ${edition === 'java' ? 'active' : ''}`} onClick={() => { setEdition('java'); setType('paper'); setPort('25565'); }}>
                <span className="choice-title">Java Edition</span>
                <span className="choice-sub">Vanilla, Paper, Purpur, Fabric, Forge, NeoForge and more. Uses TCP port 25565 by default.</span>
              </button>
              <button className={`choice ${edition === 'bedrock' ? 'active' : ''}`} onClick={() => { setEdition('bedrock'); setType('bedrock'); setPort('19132'); }}>
                <span className="choice-title">Bedrock Edition</span>
                <span className="choice-sub">Official Bedrock Dedicated Server. Uses UDP port 19132 by default.</span>
              </button>
            </div>
            <div className="wizard-foot">
              <Btn variant="ghost" onClick={() => setStep('welcome')}>
                Back
              </Btn>
              <Btn variant="primary" onClick={() => setStep(edition === 'bedrock' ? 'version' : 'java')}>
                Continue
              </Btn>
            </div>
          </Card>
        ) : null}

        {step === 'java' ? (
          <Card title={`Step ${stepIndex + 1} — Java`} subtitle="Noma found these Java installations on your computer. Pick one for the server.">
            {javaError ? <ErrorNote message={javaError} onRetry={() => void loadJava()} /> : null}
            {javaLoading && runtimes.length === 0 ? (
              <Spinner label="Looking for Java on this computer..." />
            ) : runtimes.length === 0 ? (
              <Notice level="warn">
                Java was not found. Minecraft servers need Java. Download a free Eclipse Temurin runtime below, or install Java from adoptium.net and press "Search again".
              </Notice>
            ) : (
              <div className="choices">
                {runtimes.map((r) => (
                  <button key={r.path} className={`choice ${javaPath === r.path ? 'active' : ''}`} onClick={() => setJavaPath(r.path)}>
                    <span className="choice-title">Java {r.major}</span>
                    <span className="choice-sub">
                      {r.version} · {r.architecture} · {r.vendor}
                    </span>
                    <span className="choice-sub spec break" style={{ fontFamily: 'var(--mono)', fontSize: 11 }}>
                      {r.path}
                    </span>
                  </button>
                ))}
              </div>
            )}

            <div className="divider" />
            <div className="row gap8 wrap">
              <span className="small muted">Java missing or need another version?</span>
              {[8, 17, 21, 25].map((m) => (
                <Btn key={m} small onClick={() => void downloadJava(m)} disabled={downloading !== null}>
                  {downloading === m ? `Downloading Java ${m}...` : `Download Java ${m}`}
                </Btn>
              ))}
              <Btn small variant="ghost" onClick={() => void loadJava()} disabled={javaLoading || downloading !== null}>
                Search again
              </Btn>
              <Btn small variant="ghost" onClick={() => void window.noma?.openExternal('https://adoptium.net/temurin/releases/')}>
                Open adoptium.net
              </Btn>
            </div>
            {downloading !== null ? (
              <p className="small muted" style={{ marginTop: 8 }}>
                Downloading Eclipse Temurin Java {downloading} from the official Adoptium API and checking its SHA-256 checksum. This can take a minute...
              </p>
            ) : null}

            <div className="wizard-foot">
              <Btn variant="ghost" onClick={() => setStep('welcome')}>
                Back
              </Btn>
              <Btn variant="primary" onClick={() => setStep('software')} disabled={!javaPath}>
                Continue
              </Btn>
            </div>
          </Card>
        ) : null}

        {step === 'software' ? (
          <Card title={`Step ${stepIndex + 1} — Server software`} subtitle="Choose what kind of server you want to run.">
            <div className="choices">
              {SOFTWARE.map((s) => (
                <button key={s.id} className={`choice ${type === s.id ? 'active' : ''}`} onClick={() => setType(s.id)}>
                  <span className="choice-title">{s.title}</span>
                  <span className="choice-sub">{s.sub}</span>
                </button>
              ))}
            </div>
            {type === 'paper' || type === 'purpur' ? (
              <Notice level="info">
                <span className="small">Paper and Purpur support plugins. You can install plugins from the Plugins page after the server is created.</span>
              </Notice>
            ) : null}
            {type === 'fabric' || type === 'forge' || type === 'neoforge' ? (
              <Notice level="info">
                <span className="small">This is a modded server. You can browse and install mods from the Mods page after the server is created.</span>
              </Notice>
            ) : null}
            <div className="wizard-foot">
              <Btn variant="ghost" onClick={() => setStep('java')}>
                Back
              </Btn>
              <Btn variant="primary" onClick={() => setStep('version')}>
                Continue
              </Btn>
            </div>
          </Card>
        ) : null}

        {step === 'version' ? (
          <Card title={`Step ${stepIndex + 1} — Minecraft version (${SERVER_TYPE_LABELS[type]})`} subtitle="Versions come from the official download service. Only versions this software supports are shown.">
            {versionsError ? <ErrorNote message={versionsError} onRetry={() => setType((t) => t)} /> : null}
            {versionsLoading ? (
              <Spinner label={`Loading ${SERVER_TYPE_LABELS[type]} versions...`} />
            ) : versions.length === 0 && !versionsError ? (
              <Notice level="warn">The service did not list any versions for this software.</Notice>
            ) : (
              <>
                <input className="input" placeholder="Search versions (for example 1.21)" value={versionFilter} onChange={(e) => setVersionFilter(e.target.value)} style={{ marginBottom: 10 }} />
                <div className="choices" style={{ maxHeight: 320, overflowY: 'auto', paddingRight: 4 }}>
                  {filteredVersions.slice(0, 60).map((v) => (
                    <button key={v.version} className={`choice ${mcVersion === v.version ? 'active' : ''}`} onClick={() => setMcVersion(v.version)}>
                      <span className="choice-title">
                        {v.version} {v.latest ? <Badge level="accent">Latest</Badge> : null}
                      </span>
                      <span className="choice-sub">
                        {edition === 'bedrock' ? 'Bedrock Dedicated Server' : requiredJavaText(v.version)}
                        {v.loaderVersion ? ` · loader ${v.loaderVersion}` : ''}
                      </span>
                    </button>
                  ))}
                </div>
                {filteredVersions.length > 60 ? <p className="small faint">Showing 60 of {filteredVersions.length}. Type to search for more.</p> : null}
              </>
            )}
            <div className="wizard-foot">
              <Btn variant="ghost" onClick={() => setStep(edition === 'bedrock' ? 'edition' : 'software')}>
                Back
              </Btn>
              <Btn variant="primary" onClick={() => setStep('name')} disabled={!mcVersion || versionsLoading}>
                Continue
              </Btn>
            </div>
          </Card>
        ) : null}

        {step === 'name' ? (
          <Card title={`Step ${stepIndex + 1} — Server name`} subtitle="This name is shown in Noma and as the server MOTD (the text players see in their server list).">
            <Field label="Server name" hint="For example: Badre's SMP">
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={48} placeholder="My SMP" autoFocus />
            </Field>
            <Field label="Server port" hint={edition === 'bedrock' ? 'Default is 19132 (UDP). Only change this if another program already uses 19132.' : 'Default is 25565. Only change this if another program already uses 25565.'}>
              <input className="input" value={port} onChange={(e) => setPort(e.target.value.replace(/[^0-9]/g, ''))} inputMode="numeric" style={{ maxWidth: 160 }} />
            </Field>
            <div className="row gap8 wrap">
              <Badge level="accent">{SERVER_TYPE_LABELS[type]}</Badge>
              <Badge>{mcVersion}</Badge>
              {edition !== 'bedrock' && javaPath ? <Badge>{runtimes.find((r) => r.path === javaPath)?.major ? `Java ${runtimes.find((r) => r.path === javaPath)!.major}` : 'Java selected'}</Badge> : null}
            </div>
            <div className="wizard-foot">
              <Btn variant="ghost" onClick={() => setStep('version')}>
                Back
              </Btn>
              <Btn variant="primary" onClick={() => setStep('location')} disabled={name.trim().length === 0 || !/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535}>
                Continue
              </Btn>
            </div>
          </Card>
        ) : null}

        {step === 'location' ? (
          <Card title={`Step ${stepIndex + 1} — Server location`} subtitle="Where should Noma store the server files?">
            <div className="choices">
              <button className={`choice ${customDir === '' ? 'active' : ''}`} onClick={() => setCustomDir('')}>
                <span className="choice-title">App data folder</span>
                <span className="choice-sub">Recommended. Noma manages a folder for every server.</span>
              </button>
              <button className={`choice ${customDir !== '' ? 'active' : ''}`} onClick={() => void chooseCustomDir()}>
                <span className="choice-title">Custom folder</span>
                <span className="choice-sub">{customDir ? customDir : 'Choose an empty folder on any drive.'}</span>
              </button>
            </div>
            {customDir ? (
              <p className="small muted break" style={{ marginTop: 10 }}>
                The folder must be empty. Existing servers can be added with "Import existing server".
              </p>
            ) : null}
            <div className="wizard-foot">
              <Btn variant="ghost" onClick={() => setStep('name')}>
                Back
              </Btn>
              <Btn variant="primary" onClick={() => setStep(edition === 'bedrock' ? 'install' : 'memory')}>
                Continue
              </Btn>
            </div>
          </Card>
        ) : null}

        {step === 'memory' ? (
          <Card title={`Step ${stepIndex + 1} — Memory`} subtitle="How much RAM should the server be allowed to use?">
            <p style={{ marginTop: 0 }}>
              <strong>{gb(memoryMb)}</strong> for the server.{' '}
              <span className="muted">
                This computer has {system ? gb(system.totalMemoryMb) : 'unknown'} RAM and Noma allows up to {gb(maxMem)} so Windows and other programs still have memory.
              </span>
            </p>
            <input type="range" min={512} max={maxMem} step={256} value={memoryMb} onChange={(e) => setMemoryMb(Number(e.target.value))} style={{ width: '100%' }} aria-label="Server memory" />
            <div className="row gap8 wrap" style={{ marginTop: 10 }}>
              {PRESET_MEMORY.map((mb) => (
                <Btn key={mb} small variant={memoryMb === mb ? 'primary' : 'default'} disabled={mb > maxMem} onClick={() => setMemoryMb(mb)}>
                  {gb(mb)}
                </Btn>
              ))}
            </div>
            <p className="small faint" style={{ marginTop: 10 }}>
              4 GB is enough for a small SMP with a few players. Modded servers usually need 4–6 GB.
            </p>
            <div className="wizard-foot">
              <Btn variant="ghost" onClick={() => setStep('location')}>
                Back
              </Btn>
              <Btn variant="primary" onClick={() => setStep('eula')}>
                Continue
              </Btn>
            </div>
          </Card>
        ) : null}

        {step === 'eula' ? (
          <Card title={`Step ${stepIndex + 1} — Minecraft EULA`} subtitle="Minecraft servers require you to accept Mojang's End User License Agreement.">
            <p style={{ marginTop: 0 }}>
              To run a Minecraft server, Mojang requires every server owner to agree to the{' '}
              <button className="crumb" onClick={() => void window.noma?.openExternal('https://aka.ms/MinecraftEULA')}>
                Minecraft End User License Agreement (EULA)
              </button>
              . Noma will write <span className="mono">eula=true</span> to <span className="mono">eula.txt</span> only when you confirm below.
            </p>
            <label className="checkbox-row">
              <input type="checkbox" checked={eulaChecked} onChange={(e) => setEulaChecked(e.target.checked)} />
              <span>
                I have read and agree to the Minecraft EULA. I understand that I am responsible for how this server is used.
              </span>
            </label>
            <div className="wizard-foot">
              <Btn variant="ghost" onClick={() => setStep('memory')}>
                Back
              </Btn>
              <div className="row gap8 wrap">
                <Btn
                  onClick={() => {
                    setEulaChecked(false);
                    setStep('install');
                  }}
                  title="Create the server without accepting the EULA. You must accept it before the server can start."
                >
                  Continue without accepting
                </Btn>
                <Btn
                  variant="primary"
                  disabled={!eulaChecked}
                  onClick={() => {
                    setStep('install');
                  }}
                >
                  Accept and continue
                </Btn>
              </div>
            </div>
          </Card>
        ) : null}

        {step === 'install' ? (
          <Card title={`Step ${stepIndex + 1} — Review and install`}>
            <dl className="kv">
              <dt>Name</dt>
              <dd>{name.trim() || 'My SMP'}</dd>
              <dt>Edition</dt>
              <dd>{edition === 'bedrock' ? 'Minecraft Bedrock' : 'Minecraft Java'}</dd>
              <dt>Software</dt>
              <dd>
                {SERVER_TYPE_LABELS[type]} {mcVersion}
              </dd>
              {edition !== 'bedrock' ? (
                <>
                  <dt>Java</dt>
                  <dd className="break">{javaPath ?? '—'}</dd>
                </>
              ) : null}
              {edition !== 'bedrock' ? (
                <>
                  <dt>Memory</dt>
                  <dd>{gb(memoryMb)}</dd>
                </>
              ) : null}
              <dt>Port</dt>
              <dd>{port} {edition === 'bedrock' ? '(UDP)' : '(TCP)'}</dd>
              <dt>Folder</dt>
              <dd className="break">{customDir || 'Default app data folder'}</dd>
              {edition !== 'bedrock' ? (
                <>
                  <dt>EULA</dt>
                  <dd>{eulaChecked ? 'Accepted' : 'Not accepted (the server cannot start until you accept it)'}</dd>
                </>
              ) : null}
            </dl>

            {installPhase === 'failed' ? (
              <>
                <ErrorNote message={installError ?? 'The installation failed.'} />
                {createdIdRef.current ? (
                  <Notice level="warn">
                    The server entry was created but not installed. You can continue to the server page and press "Install" to try again.
                  </Notice>
                ) : null}
              </>
            ) : null}

            {installPhase === 'creating' || installPhase === 'installing' ? (
              <div style={{ marginTop: 14 }}>
                <div className="row between gap8">
                  <span className="small">{installMessage || 'Working...'}</span>
                  <span className="small muted">{installPercent === null ? '' : `${installPercent}%`}</span>
                </div>
                <div style={{ height: 8, background: 'var(--panel3)', borderRadius: 999, overflow: 'hidden', marginTop: 8 }}>
                  <div style={{ height: '100%', width: `${installPercent ?? 15}%`, background: 'var(--accent)', transition: 'width 0.3s' }} />
                </div>
                <p className="small faint" style={{ marginTop: 8 }}>
                  Downloading the server software and checking its checksum. The first start of a new version can take a few extra minutes.
                </p>
              </div>
            ) : null}

            {installPhase === 'form' ? (
              <Notice level="info">
                <span className="small">Noma downloads the server software over HTTPS, verifies the checksum when the source provides one, and never replaces an existing installation on failure.</span>
              </Notice>
            ) : null}

            <div className="wizard-foot">
              <Btn variant="ghost" onClick={() => (installPhase === 'failed' && createdIdRef.current ? props.onDone(createdIdRef.current) : setStep(edition === 'bedrock' ? 'location' : 'eula'))}>
                {installPhase === 'failed' && createdIdRef.current ? 'Open server page' : 'Back'}
              </Btn>
              {installPhase === 'form' ? (
                <Btn variant="primary" onClick={() => void startInstall()}>
                  Create &amp; install
                </Btn>
              ) : installPhase === 'failed' && createdIdRef.current ? (
                <Btn variant="primary" onClick={() => void startInstallWithExisting()}>
                  Try install again
                </Btn>
              ) : null}
            </div>
          </Card>
        ) : null}

        {props.mode === 'onboarding' && step === 'java' ? (
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <Btn variant="ghost" onClick={props.onSkip} disabled={installPhase !== 'form'}>
              Skip setup
            </Btn>
          </div>
        ) : null}
      </div>
    </div>
  );

  async function startInstallWithExisting(): Promise<void> {
    const id = createdIdRef.current;
    if (!id) return;
    setInstallPhase('installing');
    setInstallError(null);
    setInstallMessage('Starting the installation...');
    setInstallPercent(null);
    try {
      await apiPost(`/api/servers/${id}/install`, {}, 45 * 60_000);
      props.onDone(id);
    } catch (e) {
      setInstallError(errorText(e));
      setInstallPhase('failed');
    }
  }
}
