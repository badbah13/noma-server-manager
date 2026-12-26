import { useEffect, useState, type ReactNode } from 'react';
import type { AppSettings, DiscordSettingsView, JavaRuntime, ProfileInput, RuntimeInstallResult, ServerProfile } from '@noma/shared';
import { NOTIFICATION_LABELS, NOTIFICATION_TYPES, formatBytes } from '@noma/shared';
import { apiDelete, apiGet, apiPatch, apiPost, apiPut, errorText, useLoad } from '../api';
import { useApp } from '../app-context';
import { Badge, Btn, Card, CopyBtn, ErrorNote, Field, Modal, Notice, Spinner, Toggle, toast, when } from '../ui';

interface DesktopInfo {
  version: string;
  platform: string;
  arch: string;
  dataDir: string;
  daemonUrl: string | null;
  electron: string;
}

export function SettingsPage(): ReactNode {
  const app = useApp();
  const settings = app.settings;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [info, setInfo] = useState<DesktopInfo | null>(null);
  const [health, setHealth] = useState<{ ok: boolean; service: string; version: string } | null>(null);

  // Discord
  const [discord, setDiscord] = useState<DiscordSettingsView | null>(null);
  const [webhookInput, setWebhookInput] = useState('');
  const [discordBusy, setDiscordBusy] = useState(false);

  // Remote control
  const [remotePasscodeInput, setRemotePasscodeInput] = useState('');

  // Defaults
  const [maxUploadMb, setMaxUploadMb] = useState('256');
  const [diskLowMb, setDiskLowMb] = useState('2048');

  // Profiles
  const profiles = useLoad<{ profiles: ServerProfile[] }>(() => apiGet('/api/profiles'), []);
  const [profileModal, setProfileModal] = useState(false);
  const [uninstallOpen, setUninstallOpen] = useState(false);
  const [uninstallChoice, setUninstallChoice] = useState<'keep' | 'remove'>('keep');
  const [uninstallConfirm, setUninstallConfirm] = useState('');
  const [uninstallBusy, setUninstallBusy] = useState(false);
  const [pName, setPName] = useState('');
  const [pDesc, setPDesc] = useState('');
  const [pMemory, setPMemory] = useState('');
  const [pJava, setPJava] = useState('');
  const [pJvm, setPJvm] = useState('');
  const [pError, setPError] = useState<string | null>(null);

  // Theme creator
  const [themeName, setThemeName] = useState('');
  const [themeColors, setThemeColors] = useState({ background: '#0f1211', panel: '#161b19', text: '#e7eae5', accent: '#d08a4a', border: '#d6e2d917', success: '#6cae82', warning: '#d2a25a', error: '#d96d63' });
  const [themeError, setThemeError] = useState<string | null>(null);

  useEffect(() => {
    void window.noma?.info().then(setInfo).catch(() => undefined);
    void apiGet<{ ok: boolean; service: string; version: string }>('/api/health')
      .then(setHealth)
      .catch(() => setHealth(null));
    void apiGet<DiscordSettingsView>('/api/discord')
      .then(setDiscord)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!settings) return;
    setMaxUploadMb(String(Math.max(1, Math.round(settings.maxUploadBytes / (1024 * 1024)))));
    setDiskLowMb(String(settings.diskLowThresholdMb));
  }, [settings]);

  useEffect(() => {
    setRemotePasscodeInput(settings?.remotePasscode ?? '');
  }, [settings?.remotePasscode]);

  if (!settings) {
    return (
      <>
        <div className="page-head">
          <div className="page-title">Settings</div>
        </div>
        <Spinner label="Loading settings..." />
      </>
    );
  }

  const patch = async (body: Record<string, unknown>, okMessage?: string) => {
    setError(null);
    try {
      const updated = await apiPatch<AppSettings>('/api/settings', body);
      await app.refreshSettings();
      void updated;
      if (okMessage) toast(okMessage, 'success');
    } catch (e) {
      setError(errorText(e));
    }
  };

  const setTheme = async (theme: AppSettings['theme']) => {
    // Choosing a theme explicitly stops "Follow system theme" and any custom theme so the choice takes effect.
    await patch({ theme, followSystemTheme: false, activeCustomThemeId: null });
  };

  const setAccent = async (accentColor: string) => {
    await patch({ accentColor });
  };

  const activeCustomTheme = settings.activeCustomThemeId ? (settings.customThemes ?? []).find((t) => t.id === settings.activeCustomThemeId) : undefined;

  const setAnimation = async (animationIntensity: AppSettings['animationIntensity']) => {
    await patch({ animationIntensity });
  };

  const toggleNotification = async (type: keyof AppSettings['notifications'], value: boolean) => {
    await patch({ notifications: { ...settings.notifications, [type]: value } });
  };

  const installJava = async (major: number) => {
    setBusy(`java:${major}`);
    setError(null);
    try {
      const res = await apiPost<RuntimeInstallResult>('/api/java/install', { major }, 20 * 60_000);
      toast(res.message || `Java ${major} is ready.`, 'success');
      await app.reloadJava();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const saveDefaults = async () => {
    const uploadMb = Number(maxUploadMb);
    const lowMb = Number(diskLowMb);
    if (!Number.isFinite(uploadMb) || uploadMb < 1 || uploadMb > 1024) {
      setError('Upload limit must be between 1 and 1024 MB.');
      return;
    }
    if (!Number.isFinite(lowMb) || lowMb < 100 || lowMb > 100000) {
      setError('Low disk warning must be between 100 and 100000 MB.');
      return;
    }
    setBusy('defaults');
    await patch({ maxUploadBytes: Math.round(uploadMb * 1024 * 1024), diskLowThresholdMb: Math.round(lowMb) }, 'Server defaults saved.');
    setBusy(null);
  };

  const chooseBackupDir = async () => {
    const dir = await window.noma?.chooseFolder('Choose the default backup folder');
    if (dir) await patch({ defaultBackupDirectory: dir }, 'Default backup folder saved.');
  };

  const saveRemotePasscode = async () => {
    const code = remotePasscodeInput.trim();
    if (!/^[0-9]{6}$/.test(code)) {
      setError('The remote passcode must be exactly 6 digits.');
      return;
    }
    setBusy('remotePasscode');
    await patch({ remotePasscode: code }, 'Remote passcode saved.');
    setBusy(null);
  };

  const saveWebhook = async () => {
    if (!webhookInput.trim()) return;
    setDiscordBusy(true);
    setError(null);
    try {
      const res = await apiPut<DiscordSettingsView>('/api/discord', { url: webhookInput.trim() });
      setDiscord(res);
      setWebhookInput('');
      toast('Discord webhook saved (encrypted).', 'success');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setDiscordBusy(false);
    }
  };

  const testWebhook = async () => {
    setDiscordBusy(true);
    setError(null);
    try {
      const res = await apiPost<{ ok: boolean; message: string }>('/api/discord/test', {});
      toast(res.message, res.ok ? 'success' : 'error');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setDiscordBusy(false);
    }
  };

  const removeWebhook = async () => {
    setDiscordBusy(true);
    setError(null);
    try {
      const res = await apiPut<DiscordSettingsView>('/api/discord', { url: null });
      setDiscord(res);
      toast('Discord webhook removed.', 'info');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setDiscordBusy(false);
    }
  };

  const createProfile = async () => {
    setPError(null);
    try {
      const input: ProfileInput = {
        name: pName.trim(),
        description: pDesc.trim(),
        memoryMb: pMemory.trim() ? Number(pMemory) : null,
        javaPath: pJava || null,
        jvmArgs: pJvm.trim() ? pJvm.trim().split(/\s+/).filter(Boolean) : null,
      };
      const res = await apiPost<{ profile: ServerProfile }>('/api/profiles', input);
      void res;
      toast('Profile created.', 'success');
      setProfileModal(false);
      setPName('');
      setPDesc('');
      setPMemory('');
      setPJava('');
      setPJvm('');
      await profiles.reload();
    } catch (e) {
      setPError(errorText(e));
    }
  };

  const duplicateProfile = async (p: ServerProfile) => {
    setError(null);
    try {
      await apiPost(`/api/profiles/${p.id}/duplicate`, {});
      toast(`Profile "${p.name}" duplicated.`, 'success');
      await profiles.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };

  const deleteProfile = async (p: ServerProfile) => {
    setError(null);
    try {
      await apiDelete(`/api/profiles/${p.id}`);
      toast('Profile deleted.', 'info');
      await profiles.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };

  const applyProfile = async (p: ServerProfile) => {
    if (!app.selectedId) return;
    setError(null);
    try {
      await apiPost(`/api/servers/${app.selectedId}/apply-profile`, { profileId: p.id });
      toast(`Profile "${p.name}" applied to ${app.selected?.server.name}.`, 'success');
      await app.reloadServers();
    } catch (e) {
      setError(errorText(e));
    }
  };

  const runtimes: JavaRuntime[] = app.java;
  const system = app.system;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-title">Settings</div>
          <div className="page-sub">Application settings are stored on this computer in the Noma data folder.</div>
        </div>
      </div>

      {error ? <ErrorNote message={error} /> : null}

      <div className="grid2">
        <Card title="Appearance">
          <p className="small muted" style={{ marginTop: 0 }}>
            Choose a theme, accent color and animation level. Changes apply instantly and are saved.
          </p>
          <Field label="Theme">
            <select className="input" value={activeCustomTheme ? 'custom' : settings.theme} onChange={(e) => { if (e.target.value !== 'custom') void setTheme(e.target.value as AppSettings['theme']); }}>
              {activeCustomTheme ? <option value="custom">Custom: {activeCustomTheme.name}</option> : null}
              <option value="dark">Dark</option>
              <option value="light">Light</option>
              <option value="system">System</option>
              <option value="midnight">Midnight</option>
              <option value="amoled">AMOLED</option>
              <option value="high-contrast">High Contrast</option>
            </select>
          </Field>
          <Field label="Accent color">
            <div className="row gap8 wrap">
              {['copper', 'blue', 'green', 'purple', 'red', 'teal'].map((a) => (
                <Btn key={a} small className={settings.accentColor === a || (!settings.accentColor && a === 'copper') ? 'selected' : ''} onClick={() => void setAccent(a)}>
                  {a}
                </Btn>
              ))}
            </div>
          </Field>
          <Field label="Animation intensity">
            <select className="input" value={settings.animationIntensity} onChange={(e) => void setAnimation(e.target.value as AppSettings['animationIntensity'])}>
              <option value="full">Full</option>
              <option value="reduced">Reduced</option>
              <option value="off">Off</option>
              <option value="system">System</option>
            </select>
          </Field>
          <Field label="Interface font">
            <select className="input" value={settings.fontFamily ?? 'sans'} onChange={(e) => void patch({ fontFamily: e.target.value })}>
              <option value="sans">Clean sans-serif</option>
              <option value="rounded">Rounded</option>
              <option value="mono">Monospace</option>
            </select>
          </Field>
          <Field label="Console font">
            <select className="input" value={settings.consoleFontFamily ?? 'mono'} onChange={(e) => void patch({ consoleFontFamily: e.target.value })}>
              <option value="mono">Monospace (default)</option>
              <option value="sans">Sans-serif</option>
            </select>
          </Field>
          <Field label="Text size">
            <select className="input" value={settings.textScale ?? 100} onChange={(e) => void patch({ textScale: Number(e.target.value) })}>
              <option value={90}>90%</option>
              <option value={100}>100%</option>
              <option value={110}>110%</option>
              <option value={125}>125%</option>
              <option value={150}>150%</option>
            </select>
          </Field>
          <div className="col gap8">
            <div className="row between gap8">
              <span>Follow system theme</span>
              <Toggle checked={settings.followSystemTheme} onChange={(v) => void patch({ followSystemTheme: v })} />
            </div>
            <div className="row between gap8">
              <span>Reduce motion</span>
              <Toggle checked={settings.reduceMotion} onChange={(v) => void patch({ reduceMotion: v })} />
            </div>
          </div>
        </Card>

        <Card title="Theme creator" subtitle="Make your own theme with color pickers. Saved themes appear in the theme list.">
          {themeError ? <ErrorNote message={themeError} /> : null}
          <Field label="Theme name">
            <input className="input" value={themeName} onChange={(e) => setThemeName(e.target.value)} maxLength={60} placeholder="My theme" />
          </Field>
          <div className="grid2">
            {Object.entries(themeColors).map(([key, value]) => (
              <Field key={key} label={key}>
                <input type="color" value={value.slice(0, 7)} onChange={(e) => setThemeColors((c) => ({ ...c, [key]: e.target.value }))} />
              </Field>
            ))}
          </div>
          <p className="small muted">Preview: <span style={{ background: themeColors.background, color: themeColors.text, padding: '4px 8px', border: `1px solid ${themeColors.border}` }}>Sample text</span></p>
          <Btn variant="primary" onClick={() => {
            setThemeError(null);
            if (!themeName.trim()) { setThemeError('Give the theme a name.'); return; }
            const id = `custom-${Date.now()}`;
            const next = [...(settings.customThemes ?? []), { id, name: themeName.trim(), colors: themeColors }];
            void patch({ customThemes: next }, 'Theme saved.');
            setThemeName('');
          }}>
            Save theme
          </Btn>
          {(settings.customThemes ?? []).length > 0 ? (
            <div style={{ marginTop: 12 }}>
              <div className="small faint">Saved themes</div>
              {(settings.customThemes ?? []).map((t) => (
                <div key={t.id} className="row between gap8" style={{ padding: '6px 0' }}>
                  <span>{t.name}</span>
                  <div className="row gap8">
                    {settings.activeCustomThemeId === t.id
                      ? <Btn small onClick={() => void patch({ activeCustomThemeId: null }, 'Custom theme stopped.')}>Stop using</Btn>
                      : <Btn small variant="primary" onClick={() => void patch({ activeCustomThemeId: t.id }, 'Theme applied.')}>Apply</Btn>}
                    <Btn small variant="danger" onClick={() => {
                      const next = (settings.customThemes ?? []).filter((x) => x.id !== t.id);
                      void patch({ customThemes: next, ...(settings.activeCustomThemeId === t.id ? { activeCustomThemeId: null } : {}) }, 'Theme deleted.');
                    }}>Delete</Btn>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </Card>

        <Card title="Notifications" subtitle="Desktop notifications appear when Noma is open or in the background. Each type can be switched on or off.">
          <div className="col gap8">
            {NOTIFICATION_TYPES.map((t) => (
              <div key={t} className="row between gap8">
                <span>{NOTIFICATION_LABELS[t]}</span>
                <Toggle checked={settings.notifications[t] !== false} onChange={(v) => void toggleNotification(t, v)} />
              </div>
            ))}
          </div>
        </Card>
      </div>

      <Card
        title="Java"
        subtitle="Java runtimes found on this computer. A Minecraft server needs a Java version that matches its Minecraft version; Noma checks this when you create, edit or start a server."
        actions={
          <Btn small onClick={() => void app.reloadJava()}>
            Search again
          </Btn>
        }
      >
        {runtimes.length === 0 ? (
          <Notice level="warn">
            No Java runtime was found. Download one below, or install Java from adoptium.net, then press "Search again".
          </Notice>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Version</th>
                  <th>Path</th>
                  <th>Architecture</th>
                  <th>Vendor</th>
                  <th>Source</th>
                  <th>Default</th>
                </tr>
              </thead>
              <tbody>
                {runtimes.map((r) => (
                  <tr key={r.path}>
                    <td>
                      <strong>Java {r.major}</strong> <span className="small muted">({r.version})</span>
                    </td>
                    <td className="mono small break">{r.path}</td>
                    <td className="small">{r.architecture}</td>
                    <td className="small">{r.vendor}</td>
                    <td className="small">
                      <Badge>{r.source}</Badge>
                    </td>
                    <td>
                      {settings.defaultJavaPath === r.path ? (
                        <Badge level="accent">Default</Badge>
                      ) : (
                        <Btn small onClick={() => void patch({ defaultJavaPath: r.path }, `Java ${r.major} is now the default for new servers.`)}>
                          Make default
                        </Btn>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="divider" />
        <div className="row gap8 wrap">
          <span className="small muted">Download Eclipse Temurin from the official Adoptium API:</span>
          {[8, 17, 21, 25].map((m) => (
            <Btn key={m} small disabled={busy !== null} onClick={() => void installJava(m)}>
              {busy === `java:${m}` ? `Downloading Java ${m}...` : `Download Java ${m}`}
            </Btn>
          ))}
        </div>
        {settings.defaultJavaPath ? (
          <Btn small variant="ghost" style={{ marginTop: 8 }} onClick={() => void patch({ defaultJavaPath: null }, 'Default Java cleared.')}>
            Clear default Java
          </Btn>
        ) : null}
        <p className="small faint" style={{ marginBottom: 0 }}>
          The default Java is preselected in the setup wizard. Each server keeps its own Java setting, which you can change in Overview → Server settings.
        </p>
      </Card>

      <Card title="Startup &amp; recovery" subtitle="Start servers automatically when this computer turns on. Off by default. Servers can also restart themselves after a crash (set per server in Overview).">
        <div className="row between gap8" style={{ marginBottom: 8 }}>
          <span>Start servers on boot</span>
          <Toggle checked={Boolean(settings.autoStartOnBoot)} onChange={(v) => void patch({ autoStartOnBoot: v })} />
        </div>
        <p className="small muted" style={{ marginTop: 0 }}>Choose which servers start automatically.</p>
        <div className="col gap4">
          {app.servers.map((s) => {
            const checked = (settings.autoStartServerIds ?? []).includes(s.server.id);
            return (
              <label key={s.server.id} className="row gap8" style={{ cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(e) => {
                    const ids = new Set(settings.autoStartServerIds ?? []);
                    if (e.target.checked) ids.add(s.server.id);
                    else ids.delete(s.server.id);
                    void patch({ autoStartServerIds: Array.from(ids) });
                  }}
                />
                <span>{s.server.name}</span>
              </label>
            );
          })}
          {app.servers.length === 0 ? <p className="small faint">Create a server first.</p> : null}
        </div>
      </Card>

      <Card title="Server defaults" subtitle="Settings used for backups, uploads and disk warnings.">
        <div className="row gap16 wrap" style={{ alignItems: 'flex-end' }}>
          <Field label="Default backup folder" style={{ marginBottom: 0, flex: 1, minWidth: 300 }}>
            <div className="row gap8">
              <input className="input" readOnly value={settings.defaultBackupDirectory ?? 'Default Noma backup folder (in the data folder)'} title={settings.defaultBackupDirectory ?? undefined} />
              <Btn small onClick={() => void chooseBackupDir()}>
                Choose...
              </Btn>
              {settings.defaultBackupDirectory ? (
                <Btn small onClick={() => void patch({ defaultBackupDirectory: null }, 'Default backup folder reset.')}>
                  Reset
                </Btn>
              ) : null}
            </div>
          </Field>
          <Field label="Maximum upload size (MB)" style={{ marginBottom: 0, width: 180 }}>
            <input className="input" type="number" min={1} max={1024} value={maxUploadMb} onChange={(e) => setMaxUploadMb(e.target.value)} />
          </Field>
          <Field label="Low disk warning (MB free)" style={{ marginBottom: 0, width: 190 }}>
            <input className="input" type="number" min={100} max={100000} value={diskLowMb} onChange={(e) => setDiskLowMb(e.target.value)} />
          </Field>
          <Btn variant="primary" disabled={busy !== null} onClick={() => void saveDefaults()}>
            {busy === 'defaults' ? 'Saving...' : 'Save defaults'}
          </Btn>
        </div>
        <p className="small faint" style={{ marginBottom: 0 }}>
          New servers choose their memory in the setup wizard; Noma never lets a server use more than the safe limit for this computer. Each server's memory, Java and JVM arguments can be changed in
          Overview → Server settings.
        </p>
      </Card>

      <Card
        title="Server profiles"
        subtitle="Profiles store Java, memory and JVM arguments so you can apply them to a server or duplicate them for a new setup."
        actions={
          <>
            <Btn small onClick={() => void profiles.reload()}>
              Refresh
            </Btn>
            <Btn
              small
              variant="primary"
              onClick={() => {
                setPName('');
                setPDesc('');
                setPMemory('');
                setPJava('');
                setPJvm('');
                setPError(null);
                setProfileModal(true);
              }}
            >
              New profile
            </Btn>
          </>
        }
      >
        {profiles.loading && !profiles.data ? (
          <Spinner label="Loading profiles..." />
        ) : (profiles.data?.profiles.length ?? 0) === 0 ? (
          <p className="muted small" style={{ marginTop: 0 }}>
            No profiles yet. Create one for example "Production" (more memory, production JVM flags) or "Testing" (less memory).
          </p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Profile</th>
                  <th>Memory</th>
                  <th>Java</th>
                  <th>JVM arguments</th>
                  <th>Updated</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {profiles.data!.profiles.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <strong>{p.name}</strong>
                      {p.description ? <div className="small muted">{p.description}</div> : null}
                    </td>
                    <td className="small">{p.memoryMb ? formatBytes(p.memoryMb * 1024 * 1024) : <span className="faint">not set</span>}</td>
                    <td className="small break">{p.javaPath ? <span className="mono">{p.javaPath}</span> : <span className="faint">not set</span>}</td>
                    <td className="small mono">{p.jvmArgs && p.jvmArgs.length > 0 ? p.jvmArgs.join(' ') : <span className="faint">default</span>}</td>
                    <td className="small muted">{when(p.updatedAt)}</td>
                    <td>
                      <div className="actions-cell">
                        <Btn small variant="primary" disabled={!app.selectedId} title={app.selectedId ? `Apply to ${app.selected?.server.name}` : 'Select a server first'} onClick={() => void applyProfile(p)}>
                          Apply to selected server
                        </Btn>
                        <Btn small onClick={() => void duplicateProfile(p)}>
                          Duplicate
                        </Btn>
                        <Btn small variant="danger" onClick={() => void deleteProfile(p)}>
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
        {!app.selectedId ? <p className="small faint">Create a server first to apply a profile to it.</p> : null}
      </Card>

      <div className="grid2">
        <Card title="Discord notifications (optional)" subtitle="Noma sends server started, stopped, crashed, player join/leave, backup and scheduled restart events to a Discord webhook.">
          {discord?.configured ? (
            <Notice level="ok">
              <span className="small">
                Webhook saved: <span className="mono">{discord.maskedUrl}</span>. The full address is encrypted and never shown again.
              </span>
            </Notice>
          ) : (
            <p className="small muted" style={{ marginTop: 0 }}>
              No webhook is saved. Create a webhook in your Discord server settings (Integrations → Webhooks) and paste the URL here.
            </p>
          )}
          <Field label={discord?.configured ? 'Replace webhook URL' : 'Webhook URL'} hint="The URL is stored encrypted (AES-256-GCM) and is never written to logs.">
            <input
              className="input"
              type="password"
              value={webhookInput}
              onChange={(e) => setWebhookInput(e.target.value)}
              placeholder="https://discord.com/api/webhooks/..."
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <div className="row gap8 wrap">
            <Btn variant="primary" disabled={discordBusy || !webhookInput.trim()} onClick={() => void saveWebhook()}>
              Save webhook
            </Btn>
            <Btn disabled={discordBusy || !discord?.configured} onClick={() => void testWebhook()}>
              Test Webhook
            </Btn>
            {discord?.configured ? (
              <Btn variant="danger" disabled={discordBusy} onClick={() => void removeWebhook()}>
                Remove
              </Btn>
            ) : null}
          </div>
        </Card>

        <Card title="Remote control" subtitle="Access your servers from the Noma Remote phone app on the same Wi-Fi. Protected by a 6‑digit passcode.">
          <div className="row gap8 wrap" style={{ marginBottom: 8 }}>
            <span>Remote access</span>
            <Toggle checked={settings.remoteEnabled ?? false} onChange={(v) => void patch({ remoteEnabled: v })} />
          </div>
          <Field label="Passcode" hint="6 digits. Type the code, then press Save. The phone asks for this code to connect.">
            <div className="row gap8">
              <input
                className="input"
                type="text"
                inputMode="numeric"
                value={remotePasscodeInput}
                onChange={(e) => setRemotePasscodeInput(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
                maxLength={6}
                placeholder="123456"
                autoComplete="off"
              />
              <Btn variant="primary" small disabled={busy === 'remotePasscode' || !/^[0-9]{6}$/.test(remotePasscodeInput.trim())} onClick={() => void saveRemotePasscode()}>
                Save
              </Btn>
            </div>
          </Field>
          {settings.remoteLockedUntil > Date.now() && (
            <Notice level="warn">
              <span>Too many wrong attempts. Try again in {Math.ceil((settings.remoteLockedUntil - Date.now()) / 1000)} seconds.</span>
            </Notice>
          )}
          <div className="row gap8 wrap" style={{ marginTop: 8 }}>
            <span>Phone connects to:</span>
            <span className="mono" style={{ flex: 1 }}>{settings.remoteIp || '—'}:{settings.remotePort ?? 8765}</span>
          </div>
          <p className="small faint">Only works on the same Wi-Fi network. If the phone cannot connect, allow port {settings.remotePort ?? 8765} (TCP) in Windows Firewall for private networks.</p>
        </Card>

        <Card title="Application & security" subtitle="Local service and data folder information.">
          <dl className="kv">
            <dt>Noma version</dt>
            <dd>{info?.version ?? system?.appVersion ?? '—'}</dd>
            <dt>Local service</dt>
            <dd>
              {health ? (
                <Badge level="ok">Running on this computer only (loopback), port {info?.daemonUrl?.split(':').pop() ?? '—'}</Badge>
              ) : (
                <Badge level="warn">Not reachable</Badge>
              )}
            </dd>
            <dt>Authentication</dt>
            <dd className="small">Every local API call needs the random access token stored in daemon.json (readable only by your user account) and sent as a Bearer header.</dd>
            <dt>Data folder</dt>
            <dd className="mono break">{info?.dataDir ?? system?.dataDir ?? '—'}</dd>
            <dt>System</dt>
            <dd className="small">
              {system ? `${system.platform} ${system.osRelease} · ${system.arch} · ${system.cpuCount} CPU cores · ${formatBytes(system.totalMemoryMb * 1024 * 1024)} RAM` : '—'}
            </dd>
            <dt>Secrets</dt>
            <dd className="small">Discord webhook and agent tokens are encrypted at rest. Passwords (web app) are stored as scrypt hashes, never in plain text.</dd>
          </dl>
          <div className="row gap8 wrap" style={{ marginTop: 10 }}>
            <Btn small onClick={() => void window.noma?.openPath(`${info?.dataDir ?? system?.dataDir ?? ''}/logs/application`)}>
              Open application logs
            </Btn>
            <Btn small onClick={() => void window.noma?.openPath(info?.dataDir ?? system?.dataDir ?? '')}>
              Open data folder
            </Btn>
            <Btn small onClick={() => void app.navigate('health')}>
              Run diagnostics
            </Btn>
            <CopyBtn
              label="Copy system information"
              text={`Noma Server Manager ${info?.version ?? system?.appVersion ?? ''}\nElectron ${info?.electron ?? ''}\n${system ? `${system.platform} ${system.osRelease} ${system.arch}, ${system.cpuCount} cores, ${system.totalMemoryMb} MB RAM` : ''}\nData folder: ${info?.dataDir ?? system?.dataDir ?? ''}`}
            />
          </div>
          <p className="small faint" style={{ marginBottom: 0 }}>
            The local service listens on 127.0.0.1 only. It is not reachable from other computers. Remote management uses the separate Noma agent with its own token and optional TLS.
          </p>
        </Card>
      </div>

      <Card title="Uninstall Noma" subtitle="Removes Noma Server Manager from this computer. Choose what happens to your servers, worlds and settings.">
        <p className="small muted" style={{ marginTop: 0 }}>
          Noma is installed in the normal Windows program list. You can also uninstall it from Windows Settings. This button runs the same designed uninstall flow here.
        </p>
        <Btn variant="danger" onClick={() => { setUninstallOpen(true); setUninstallChoice('keep'); setUninstallConfirm(''); }}>
          Uninstall Noma...
        </Btn>
      </Card>

      {uninstallOpen ? (
        <Modal
          title="Uninstall Noma Server Manager"
          onClose={() => (uninstallBusy ? undefined : setUninstallOpen(false))}
          width={560}
          footer={
            <>
              <Btn onClick={() => setUninstallOpen(false)} disabled={uninstallBusy}>
                Cancel
              </Btn>
              <Btn
                variant="danger"
                disabled={uninstallBusy || uninstallConfirm.trim().toUpperCase() !== 'UNINSTALL'}
                onClick={async () => {
                  setUninstallBusy(true);
                  setError(null);
                  try {
                    await apiPost('/api/uninstall', { removeAllData: uninstallChoice === 'remove' }, 5 * 60_000);
                    toast(uninstallChoice === 'remove' ? 'Noma data removed. Close this window and uninstall the app from Windows.' : 'Noma data kept. Close this window and uninstall the app from Windows.', 'info');
                    setUninstallOpen(false);
                    window.close();
                  } catch (e) {
                    setError(errorText(e));
                  } finally {
                    setUninstallBusy(false);
                  }
                }}
              >
                {uninstallBusy ? 'Working...' : 'Uninstall'}
              </Btn>
            </>
          }
        >
          <p style={{ marginTop: 0 }}>Choose what Noma removes:</p>
          <label className="row gap8" style={{ cursor: 'pointer', marginBottom: 8 }}>
            <input type="radio" name="uninstallChoice" checked={uninstallChoice === 'keep'} onChange={() => setUninstallChoice('keep')} />
            <span><strong>Keep my servers, worlds and settings</strong> — only the program files are removed. You can reinstall and use them again.</span>
          </label>
          <label className="row gap8" style={{ cursor: 'pointer', marginBottom: 12 }}>
            <input type="radio" name="uninstallChoice" checked={uninstallChoice === 'remove'} onChange={() => setUninstallChoice('remove')} />
            <span><strong>Remove everything</strong> — program files, servers, worlds, backups, settings and logs are deleted.</span>
          </label>
          <Notice level={uninstallChoice === 'remove' ? 'error' : 'warn'}>
            <span className="small">
              {uninstallChoice === 'remove'
                ? 'This permanently deletes all server worlds, backups and settings. It cannot be undone.'
                : 'The program is removed but your worlds and settings stay in the data folder.'}
            </span>
          </Notice>
          <p className="small muted">What will be removed:</p>
          <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
            <li>Noma program files</li>
            <li>Running servers will be stopped</li>
            {uninstallChoice === 'remove' ? (
              <>
                <li>All server folders, worlds and configurations</li>
                <li>Backups and logs</li>
                <li>Settings and secrets</li>
              </>
            ) : (
              <li>Your data folder is kept</li>
            )}
          </ul>
          <div style={{ marginTop: 12 }}>
            <label className="field">
              <span className="field-label">Type UNINSTALL to confirm</span>
              <input className="input" value={uninstallConfirm} onChange={(e) => setUninstallConfirm(e.target.value)} placeholder="UNINSTALL" />
            </label>
          </div>
        </Modal>
      ) : null}

      {profileModal ? (
        <Modal
          title="New profile"
          onClose={() => setProfileModal(false)}
          footer={
            <>
              <Btn onClick={() => setProfileModal(false)}>Cancel</Btn>
              <Btn variant="primary" disabled={pName.trim() === ''} onClick={() => void createProfile()}>
                Create profile
              </Btn>
            </>
          }
        >
          {pError ? <ErrorNote message={pError} /> : null}
          <Field label="Profile name">
            <input className="input" value={pName} onChange={(e) => setPName(e.target.value)} maxLength={60} placeholder="For example: Production" autoFocus />
          </Field>
          <Field label="Description (optional)">
            <input className="input" value={pDesc} onChange={(e) => setPDesc(e.target.value)} maxLength={200} />
          </Field>
          <Field label="Memory in MB (optional)" hint="For example 4096 for 4 GB. Leave empty to keep the server's own memory.">
            <input className="input" type="number" min={256} step={256} value={pMemory} onChange={(e) => setPMemory(e.target.value)} placeholder="4096" />
          </Field>
          <Field label="Java runtime (optional)">
            <select className="input" value={pJava} onChange={(e) => setPJava(e.target.value)}>
              <option value="">Keep the server's Java</option>
              {runtimes.map((r) => (
                <option key={r.path} value={r.path}>
                  Java {r.major} ({r.version}) — {r.path}
                </option>
              ))}
            </select>
          </Field>
          <Field label="JVM arguments (optional)" hint="Separate arguments with spaces, for example: -XX:+UseG1GC -XX:MaxGCPauseMillis=200. Invalid arguments are rejected.">
            <input className="input mono" value={pJvm} onChange={(e) => setPJvm(e.target.value)} placeholder="-XX:+UseG1GC" />
          </Field>
        </Modal>
      ) : null}
    </>
  );
}
