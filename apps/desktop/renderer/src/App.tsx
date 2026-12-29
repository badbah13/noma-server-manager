import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { AppRepairState, AppSettings, AppUpdateInterval, AppUpdateState, JavaRuntime, LegalGateState, NomaEvent, ServerSummary, SystemInfo } from '@noma/shared';
import { apiGet, apiPatch, errorText, onEvent } from './api';
import { AppCtx, SERVER_PAGES, SERVER_PAGE_IDS, type AppContextValue, type Page } from './app-context';
import { Btn, ErrorNote, Modal, Spinner, StatusBadge, ToastHost, toast } from './ui';
import { Icon, type IconName } from './icons';
import { Setup } from './pages/Setup';
import { DashboardPage } from './pages/Dashboard';
import { ServersPage } from './pages/Servers';
import { SettingsPage } from './pages/Settings';
import { OverviewPage } from './pages/Overview';
import { ConsolePage } from './pages/Console';
import { PlayersPage } from './pages/Players';
import { ConfigPage } from './pages/Configuration';
import { ContentPage } from './pages/Content';
import { BackupsPage } from './pages/Backups';
import { SchedulesPage } from './pages/Schedules';
import { MonitoringPage } from './pages/Monitoring';
import { HealthPage } from './pages/Health';
import { FilesPage } from './pages/Files';
import { WorldsPage } from './pages/Worlds';
import { NetworkPage } from './pages/Network';
import { ExternalAccessPage } from './pages/ExternalAccess';
import { UpdateNotice } from './update-notice';
import { LegalGateScreen } from './legal';

const PAGE_ICONS: Record<Page, IconName> = {
  dashboard: 'Dashboard',
  servers: 'Server',
  settings: 'Settings',
  overview: 'Overview',
  console: 'Console',
  players: 'Players',
  config: 'Config',
  mods: 'Mods',
  plugins: 'Plugins',
  backups: 'Backups',
  schedules: 'Schedules',
  monitoring: 'Monitoring',
  health: 'Health',
  files: 'Files',
  worlds: 'Worlds',
  network: 'Network',
  external: 'Network',
};

const PAGE_TITLES: Record<Page, string> = {
  dashboard: 'Dashboard',
  servers: 'Servers',
  settings: 'Settings',
  overview: 'Server overview',
  console: 'Console',
  players: 'Players',
  config: 'Configuration',
  mods: 'Mods',
  plugins: 'Plugins',
  backups: 'Backups',
  schedules: 'Schedules',
  monitoring: 'Monitoring',
  health: 'Health & diagnostics',
  files: 'Files',
  worlds: 'Worlds',
  network: 'Network & sharing',
  external: 'External access',
};

type WizardMode = 'onboarding' | 'create' | 'import' | null;

const EMPTY_EXTERNAL_ACCESS: ServerSummary['externalAccess'] = {
  method: null,
  connected: false,
  address: null,
  isPublic: false,
  source: null,
};

/** Fills in fields that an older daemon may not send, so the interface never crashes on missing data. */
function normalizeSummary(summary: ServerSummary): ServerSummary {
  const runtime = summary.runtime ?? ({} as ServerSummary['runtime']);
  return {
    ...summary,
    runtime: {
      ...runtime,
      playersOnline: Array.isArray(runtime.playersOnline) ? runtime.playersOnline : [],
      playersMax: typeof runtime.playersMax === 'number' ? runtime.playersMax : 0,
    },
    externalAccess: summary.externalAccess ?? EMPTY_EXTERNAL_ACCESS,
  };
}

export function App(): ReactNode {
  const [servers, setServers] = useState<ServerSummary[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [system, setSystem] = useState<SystemInfo | null>(null);
  const [java, setJava] = useState<JavaRuntime[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [page, setPage] = useState<Page>('dashboard');
  const [loading, setLoading] = useState(true);
  const [fatal, setFatal] = useState<string | null>(null);
  const [wizardMode, setWizardMode] = useState<WizardMode>(null);
  const [tick, setTick] = useState(0);
  const [tourOpen, setTourOpen] = useState(false);
  const [tourStep, setTourStep] = useState(0);
  const [updateState, setUpdateState] = useState<AppUpdateState | null>(null);
  const [repairState, setRepairState] = useState<AppRepairState | null>(null);
  const [legalState, setLegalState] = useState<LegalGateState | null>(null);
  const [legalError, setLegalError] = useState<string | null>(null);

  const refreshServers = useCallback(async () => {
    try {
      const res = await apiGet<{ servers: ServerSummary[] }>('/api/servers');
      const list = (res.servers ?? []).map(normalizeSummary);
      setServers(list);
      setSelectedId((prev) => {
        if (prev && list.some((s) => s.server.id === prev)) return prev;
        return list[0]?.server.id ?? null;
      });
    } catch (e) {
      toast(errorText(e), 'error');
    }
  }, []);

  const refreshSettings = useCallback(async () => {
    try {
      setSettings(await apiGet<AppSettings>('/api/settings'));
    } catch {
      // Keep the previous settings.
    }
  }, []);

  const refreshJava = useCallback(async () => {
    try {
      const res = await apiGet<{ runtimes: JavaRuntime[] }>('/api/java', 90_000);
      setJava(res.runtimes);
    } catch {
      // Java detection errors are shown on the settings page.
    }
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setFatal(null);
    try {
      const [serversRes, settingsRes, systemRes] = await Promise.all([
        apiGet<{ servers: ServerSummary[] }>('/api/servers'),
        apiGet<AppSettings>('/api/settings'),
        apiGet<SystemInfo>('/api/system'),
      ]);
      const list = (serversRes.servers ?? []).map(normalizeSummary);
      setServers(list);
      setSettings(settingsRes);
      setSystem(systemRes);
      if (!settingsRes.tourCompleted) setTourOpen(true);
      const initial = settingsRes.lastServerId && list.some((s) => s.server.id === settingsRes.lastServerId) ? settingsRes.lastServerId : (list[0]?.server.id ?? null);
      setSelectedId(initial);
      if (list.length === 0 && !settingsRes.setupCompleted) setWizardMode('onboarding');
    } catch (e) {
      setFatal(errorText(e));
    } finally {
      setLoading(false);
    }
    void refreshJava();
  }, [refreshJava]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // The React tree mounted successfully: the fatal fallback is no longer needed.
  useEffect(() => {
    window.__nomaReady?.();
  }, []);

  // App update state comes from the desktop main process; it is local and never blocks loading.
  useEffect(() => {
    let alive = true;
    const api = window.noma;
    if (api?.getUpdateState) {
      void api
        .getUpdateState()
        .then((state) => {
          if (alive) setUpdateState(state);
        })
        .catch(() => undefined);
    }
    const unsubscribe = api?.onUpdateState ? api.onUpdateState((state) => setUpdateState(state)) : undefined;
    return () => {
      alive = false;
      unsubscribe?.();
    };
  }, []);

  // Repair state also comes from the desktop main process. It shows progress and the final result.
  useEffect(() => {
    let alive = true;
    const api = window.noma;
    if (api?.getRepairState) {
      void api
        .getRepairState()
        .then((state) => {
          if (alive && state) setRepairState(state);
        })
        .catch(() => undefined);
    }
    const unsubscribe = api?.onRepairState ? api.onRepairState((state) => setRepairState(state)) : undefined;
    return () => {
      alive = false;
      unsubscribe?.();
    };
  }, []);

  // Terms and Privacy gate. It lives in the interface only, so the local service and the phone
  // remote still work while the screen is shown.
  useEffect(() => {
    let alive = true;
    const api = window.noma;
    if (api?.getLegalState) {
      void api
        .getLegalState()
        .then((state) => {
          if (!alive) return;
          setLegalState(state);
          setLegalError(null);
        })
        .catch((e) => {
          if (alive) setLegalError(errorText(e));
        });
    } else if (alive) {
      setLegalError('The desktop bridge is not available, so the Terms of Use and Privacy Policy cannot be loaded.');
    }
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const unsubscribe = onEvent((event: NomaEvent) => {
      switch (event.type) {
        case 'server:status': {
          const rt = event.data;
          setServers((prev) => prev.map((s) => (s.server.id === rt.serverId ? { ...s, runtime: rt } : s)));
          break;
        }
        case 'daemon:reconnected':
          // The local service was replaced: reload all real state instead of showing stale data.
          void loadAll();
          setTick((t) => t + 1);
          break;
        case 'servers':
          void refreshServers();
          break;
        case 'server:install':
          void refreshServers();
          break;
        case 'settings':
          setSettings(event.data);
          break;
        case 'external': {
          setTick((t) => t + 1);
          const reason = event.data && typeof event.data === 'object' ? (event.data as { reason?: string }).reason : undefined;
          if (reason === 'tunnel' || reason === 'config' || reason === 'public_ip' || reason === 'shutdown') {
            void refreshServers();
          }
          break;
        }
        case 'backups':
        case 'mods':
        case 'plugins':
        case 'schedules':
          setTick((t) => t + 1);
          break;
        default:
          break;
      }
    });
    return unsubscribe;
  }, [refreshServers, loadAll]);

  useEffect(() => {
    const s = settings;
    let theme: string = s?.theme ?? 'dark';
    if (s?.followSystemTheme || theme === 'system') {
      theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    if (theme === 'system') theme = 'dark';
    const custom = s?.activeCustomThemeId ? (s.customThemes ?? []).find((t) => t.id === s.activeCustomThemeId) : undefined;
    const root = document.documentElement;
    const customVars = ['--bg', '--bg2', '--panel', '--panel2', '--panel3', '--border', '--border2', '--line', '--line2', '--text', '--muted', '--faint', '--accent', '--accent-2', '--accent-soft', '--green', '--green-soft', '--yellow', '--yellow-soft', '--ok', '--warn', '--red', '--red-soft', '--primary-bg', '--primary-hover', '--primary-text'];
    if (custom) {
      const c = custom.colors;
      const hex = (value: string) => value.slice(0, 7);
      const rgb = (value: string) => ({ r: parseInt(value.slice(1, 3), 16), g: parseInt(value.slice(3, 5), 16), b: parseInt(value.slice(5, 7), 16) });
      const toHex = (r: number, g: number, b: number) => '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
      const mix = (a: string, b: string, t: number) => { const x = rgb(a); const y = rgb(b); return toHex(x.r + (y.r - x.r) * t, x.g + (y.g - x.g) * t, x.b + (y.b - x.b) * t); };
      const bg = rgb(hex(c.background));
      const darkBg = 0.2126 * bg.r + 0.7152 * bg.g + 0.0722 * bg.b < 128;
      theme = darkBg ? 'dark' : 'light';
      const accent = hex(c.accent);
      const accentRgb = rgb(accent);
      const onAccent = 0.2126 * accentRgb.r + 0.7152 * accentRgb.g + 0.0722 * accentRgb.b < 140 ? '#ffffff' : '#0b0e0d';
      const vars: Record<string, string> = {
        '--bg': hex(c.background), '--bg2': mix(c.background, c.text, 0.04),
        '--panel': hex(c.panel), '--panel2': mix(c.panel, c.text, 0.06), '--panel3': mix(c.panel, c.text, 0.12),
        '--border': mix(c.background, c.text, 0.18), '--border2': mix(c.background, c.text, 0.32),
        '--line': mix(c.background, c.text, 0.2), '--line2': mix(c.background, c.text, 0.34),
        '--text': hex(c.text), '--muted': mix(c.text, c.background, 0.35), '--faint': mix(c.text, c.background, 0.5),
        '--accent': accent, '--accent-2': mix(c.accent, c.background, 0.2), '--accent-soft': accent + '22',
        '--green': hex(c.success), '--green-soft': hex(c.success) + '1f', '--yellow': hex(c.warning), '--yellow-soft': hex(c.warning) + '1f',
        '--ok': hex(c.success), '--warn': hex(c.warning), '--red': hex(c.error), '--red-soft': hex(c.error) + '1f',
        '--primary-bg': accent, '--primary-hover': mix(c.accent, '#ffffff', 0.15), '--primary-text': onAccent,
      };
      for (const [key, value] of Object.entries(vars)) root.style.setProperty(key, value);
    } else {
      for (const key of customVars) root.style.removeProperty(key);
    }
    root.dataset.theme = theme;
    root.dataset.accent = custom ? 'custom' : (s?.accentColor ?? 'copper');
    const reduce = Boolean(s?.reduceMotion || window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const motion = s?.animationIntensity ?? 'full';
    root.dataset.motion = reduce && motion !== 'off' ? 'reduced' : motion;
    const font = s?.fontFamily ?? 'sans';
    const consoleFont = s?.consoleFontFamily ?? 'mono';
    root.style.setProperty('--font-ui', font === 'rounded' ? '"Nunito", "Segoe UI Rounded", system-ui, sans-serif' : font === 'mono' ? '"IBM Plex Mono", Consolas, monospace' : '"IBM Plex Sans", "Segoe UI", system-ui, sans-serif');
    root.style.setProperty('--font-console', consoleFont === 'sans' ? '"IBM Plex Sans", "Segoe UI", system-ui, sans-serif' : '"IBM Plex Mono", Consolas, monospace');
    const scale = s?.textScale ?? 100;
    root.style.fontSize = `${scale}%`;
  }, [settings?.theme, settings?.accentColor, settings?.animationIntensity, settings?.reduceMotion, settings?.followSystemTheme, settings?.customThemes, settings?.activeCustomThemeId]);

  const selected = useMemo(() => servers.find((s) => s.server.id === selectedId) ?? null, [servers, selectedId]);

  const selectServer = useCallback((id: string | null, targetPage?: Page) => {
    setSelectedId(id);
    if (targetPage) setPage(targetPage);
    if (id) {
      void apiPatch<AppSettings>('/api/settings', { lastServerId: id })
        .then((s) => setSettings(s))
        .catch(() => undefined);
    }
  }, []);

  const navigate = useCallback((next: Page) => setPage(next), []);

  const openWizard = useCallback((mode: 'create' | 'import') => setWizardMode(mode), []);

  const toggleTheme = useCallback(() => {
    const next = settings?.theme === 'light' ? 'dark' : 'light';
    void apiPatch<AppSettings>('/api/settings', { theme: next, followSystemTheme: false })
      .then((s) => setSettings(s))
      .catch((e: unknown) => toast(errorText(e), 'error'));
  }, [settings?.theme]);

  const skipOnboarding = useCallback(() => {
    setWizardMode(null);
    void apiPatch<AppSettings>('/api/settings', { setupCompleted: true })
      .then((s) => setSettings(s))
      .catch(() => undefined);
  }, []);

  const onWizardDone = useCallback(
    async (id: string) => {
      setWizardMode(null);
      await refreshServers();
      selectServer(id, 'overview');
      void apiPatch<AppSettings>('/api/settings', { setupCompleted: true }).then((s) => setSettings(s)).catch(() => undefined);
    },
    [refreshServers, selectServer],
  );

  const setUpdateInterval = useCallback(async (interval: AppUpdateInterval) => {
    try {
      setUpdateState(await window.noma.setUpdateInterval(interval));
    } catch (e) {
      toast(errorText(e), 'error');
    }
  }, []);

  const checkForUpdatesNow = useCallback(async () => {
    try {
      const next = await window.noma.checkForUpdatesNow();
      setUpdateState(next);
      return next;
    } catch (e) {
      toast(errorText(e), 'error');
      return null;
    }
  }, []);

  const startRepair = useCallback(async () => {
    try {
      const next = await window.noma.startRepair();
      if (next) setRepairState(next);
      return next;
    } catch (e) {
      toast(errorText(e), 'error');
      return null;
    }
  }, []);

  const acceptLegal = useCallback(async () => {
    const next = await window.noma.acceptLegal();
    setLegalState(next);
  }, []);

  const ctx: AppContextValue = {
    servers,
    selectedId,
    selected,
    selectServer,
    reloadServers: refreshServers,
    page,
    navigate,
    settings,
    system,
    java,
    reloadJava: refreshJava,
    refreshSettings,
    openWizard,
    tick,
    updateState,
    setUpdateInterval,
    checkForUpdatesNow,
    repairState,
    startRepair,
  };

  if (!legalState) {
    return (
      <div className="splash">
        <div className="splash-box">
          <div className="brand-mark">N</div>
          <h2>Noma Server Manager</h2>
          <p className="muted">Checking Terms of Use and Privacy Policy...</p>
          {legalError ? <ErrorNote message={legalError} onRetry={() => window.location.reload()} /> : <Spinner />}
        </div>
      </div>
    );
  }

  if (legalState.needsAcceptance) {
    return <LegalGateScreen state={legalState} onAccept={acceptLegal} />;
  }

  if (loading) {
    return (
      <div className="splash">
        <div className="splash-box">
          <div className="brand-mark">N</div>
          <h2>Noma Server Manager</h2>
          <p className="muted">Starting the local server service and loading your servers...</p>
          <Spinner />
        </div>
      </div>
    );
  }

  if (fatal) {
    return (
      <div className="splash">
        <div className="splash-box">
          <div className="brand-mark">N</div>
          <h2>Noma Server Manager could not connect to its local service</h2>
          <p className="muted">The interface is loaded, but the local server service did not answer yet. Your data is safe.</p>
          <ErrorNote message={fatal} onRetry={() => void loadAll()} />
          <p className="small faint">
            Press Retry to try again. If it still fails, open the logs from Settings or run <span className="mono">noma diagnostics</span> in a terminal.
          </p>
        </div>
      </div>
    );
  }

  if (wizardMode) {
    return (
      <>
        <Setup mode={wizardMode} onDone={(id) => void onWizardDone(id)} onCancel={() => setWizardMode(null)} onSkip={skipOnboarding} onImported={() => void refreshServers()} />
        <ToastHost />
      </>
    );
  }

  const isServerPage = SERVER_PAGE_IDS.has(page);
  const showServerPage = isServerPage && selected !== null;
  const isBedrockSelected = selected?.server.type === 'bedrock';
  const visibleServerPages = isBedrockSelected ? SERVER_PAGES.filter((p) => p.id !== 'mods' && p.id !== 'plugins') : SERVER_PAGES;

  function renderPage(): ReactNode {
    if (showServerPage && isBedrockSelected && (page === 'mods' || page === 'plugins')) {
      return <OverviewPage />;
    }
    if (showServerPage) {
      switch (page) {
        case 'overview':
          return <OverviewPage />;
        case 'console':
          return <ConsolePage />;
        case 'players':
          return <PlayersPage />;
        case 'config':
          return <ConfigPage />;
        case 'mods':
          return <ContentPage kind="mod" />;
        case 'plugins':
          return <ContentPage kind="plugin" />;
        case 'backups':
          return <BackupsPage />;
        case 'schedules':
          return <SchedulesPage />;
        case 'monitoring':
          return <MonitoringPage />;
        case 'health':
          return <HealthPage />;
        case 'files':
          return <FilesPage />;
        case 'worlds':
          return <WorldsPage />;
        case 'network':
          return <NetworkPage />;
        case 'external':
          return <ExternalAccessPage />;
        default:
          break;
      }
    }
    switch (page) {
      case 'servers':
        return <ServersPage />;
      case 'settings':
        return <SettingsPage />;
      default:
        return <DashboardPage />;
    }
  }

  const tourSteps = [
    { title: 'Servers', body: 'Create, import and manage your Minecraft servers from the Servers page.' },
    { title: 'Console', body: 'Watch live server output and send commands from the Console page.' },
    { title: 'External access', body: 'Let players join from the internet with port forwarding or a tunnel.' },
    { title: 'Backups', body: 'Protect your world with one-click backups and restore.' },
  ];

  function finishTour(): void {
    setTourOpen(false);
    void apiPatch<AppSettings>('/api/settings', { tourCompleted: true })
      .then((s) => setSettings(s))
      .catch(() => undefined);
  }

  return (
    <AppCtx.Provider value={ctx}>
      <div className="app">
        <aside className="sidebar">
          <div className="brand">
            <div className="brand-mark">N</div>
            <div>
              <div className="brand-name">Noma</div>
              <div className="brand-sub">Server Manager</div>
            </div>
          </div>

          <div className="nav-list">
            <button className={`nav-item ${page === 'dashboard' ? 'active' : ''}`} onClick={() => navigate('dashboard')}>
              <Icon.Dashboard />
              <span>Dashboard</span>
            </button>
            <button className={`nav-item ${page === 'servers' ? 'active' : ''}`} onClick={() => navigate('servers')}>
              <Icon.Server />
              <span>Servers ({servers.length})</span>
            </button>
          </div>

          {selected ? (
            <>
              <div className="nav-section">Selected server</div>
              <div className="side-server">
                <span className={`sblock ${selected.runtime.status}`} />
                <div className="grow">
                  <div className="side-server-name">{selected.server.name}</div>
                  <div className="side-server-meta">
                    {selected.server.type} {selected.server.mcVersion} :{selected.server.port}
                  </div>
                </div>
              </div>
              <div className="nav-list">
                {visibleServerPages.map((p) => {
                  const PageIcon = Icon[PAGE_ICONS[p.id]];
                  return (
                    <button key={p.id} className={`nav-item ${page === p.id ? 'active' : ''}`} onClick={() => navigate(p.id)}>
                      <PageIcon />
                      <span>{p.label}</span>
                    </button>
                  );
                })}
              </div>
            </>
          ) : (
            <>
              <div className="nav-section">Servers</div>
              <div className="small faint" style={{ padding: '0 10px 8px' }}>
                No server selected yet. Create a server to see console, backups, players and more.
              </div>
            </>
          )}

          <div className="sidebar-footer">
            <button className={`nav-item ${page === 'settings' ? 'active' : ''}`} onClick={() => navigate('settings')}>
              <Icon.Settings />
              <span>Settings</span>
            </button>
            <button className="nav-item" onClick={toggleTheme} title="Switch between dark and light theme">
              {settings?.theme === 'light' ? <Icon.Moon /> : <Icon.Sun />}
              <span>{settings?.theme === 'light' ? 'Dark mode' : 'Light mode'}</span>
            </button>
            <div className="sidebar-foot-note">Local data only</div>
          </div>
        </aside>

        <div className="main">
          <header className="topbar">
            {servers.length > 0 && selected ? (
              <div className="topbar-context">
                <div className="topbar-server">
                  <select
                    value={selectedId ?? ''}
                    onChange={(e) => {
                      const id = e.target.value;
                      selectServer(id, isServerPage ? (page as Page) : 'overview');
                    }}
                    aria-label="Selected server"
                  >
                    {servers.map((s) => (
                      <option key={s.server.id} value={s.server.id}>
                        {s.server.name}
                      </option>
                    ))}
                  </select>
                </div>
                <StatusBadge status={selected.runtime.status} />
                <span className="mono">
                  {selected.server.type} {selected.server.mcVersion} · :{selected.server.port}
                </span>
              </div>
            ) : (
              <div className="topbar-context">Noma Server Manager</div>
            )}
            <span className="grow" />
            <Btn small variant="primary" onClick={() => openWizard('create')}>
              <Icon.Plus />
              New server
            </Btn>
          </header>
          <main className="content">
            {updateState?.update ? <UpdateNotice update={updateState.update} currentVersion={updateState.currentVersion} /> : null}
            {renderPage()}
          </main>
        </div>
      </div>
      {tourOpen && !wizardMode ? (
        <Modal
          title={`Welcome to Noma — ${tourSteps[tourStep].title}`}
          onClose={finishTour}
          footer={
            <>
              <Btn onClick={finishTour}>Skip tour</Btn>
              {tourStep < tourSteps.length - 1 ? (
                <Btn variant="primary" onClick={() => setTourStep((s) => s + 1)}>
                  Next
                </Btn>
              ) : (
                <Btn variant="primary" onClick={finishTour}>
                  Finish
                </Btn>
              )}
            </>
          }
        >
          <p className="small muted" style={{ marginTop: 0 }}>{tourSteps[tourStep].body}</p>
          <p className="small faint">Step {tourStep + 1} of {tourSteps.length}</p>
        </Modal>
      ) : null}
      <ToastHost />
    </AppCtx.Provider>
  );
}
