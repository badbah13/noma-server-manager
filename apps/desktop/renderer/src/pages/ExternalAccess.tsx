import { useEffect, useState, type ReactNode } from 'react';
import type { AppSettings, ConnectivityTestResult, ExternalAccessMethod, ExternalAccessView, FirewallStatus } from '@noma/shared';
import { formatDuration } from '@noma/shared';
import { apiGet, apiPatch, apiPost, errorText, useLoad, useNomaEvent } from '../api';
import { useApp } from '../app-context';
import { Badge, Btn, Card, CopyBtn, ErrorNote, Field, Modal, Notice, Spinner, StatusBlock, TestResult, Toggle, toast, when } from '../ui';

const METHOD_OPTIONS: Array<{ id: ExternalAccessMethod; title: string; detail: string }> = [
  { id: 'port_forwarding', title: 'Port forwarding', detail: 'Open a port on your router and forward it to this computer. Works when you have a real public IPv4 address and router access.' },
  { id: 'tunnel', title: 'Bore.pub (recommended tunnel)', detail: 'Free public tunnel, no account, no signup, one click. Noma downloads and manages the Bore client itself. TCP only, so it works for Java servers. It does not work for Bedrock.' },
  { id: 'relay', title: 'Noma Relay (optional)', detail: 'Optional Noma-operated relay. TCP only. Never mandatory. The Minecraft server stays local; only the Minecraft TCP port is forwarded.' },
];

function firewallTone(state: FirewallStatus['state']): 'ok' | 'warn' | 'info' | 'error' {
  if (state === 'allowed') return 'ok';
  if (state === 'may_be_blocked') return 'warn';
  return 'info';
}

function firewallLabel(state: FirewallStatus['state']): string {
  if (state === 'allowed') return 'Allowed';
  if (state === 'may_be_blocked') return 'May be blocked';
  if (state === 'not_detected') return 'Not detected';
  return 'Not supported on this system';
}

function tunnelLabel(state: string): string {
  switch (state) {
    case 'connected':
      return 'Connected';
    case 'connecting':
      return 'Connecting';
    case 'reconnecting':
      return 'Reconnecting';
    case 'error':
      return 'Error';
    default:
      return 'Disconnected';
  }
}

export function ExternalAccessPage(): ReactNode {
  const app = useApp();
  const selected = app.selected!;
  const server = selected.server;
  const isBedrock = server.type === 'bedrock';
  const protoLabel = isBedrock ? 'UDP' : 'TCP';
  const runtime = selected.runtime;
  const path = `/api/servers/${server.id}/external-access`;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [lastTest, setLastTest] = useState<ConnectivityTestResult | null>(null);
  const [ruleConfirm, setRuleConfirm] = useState(false);
  const [rotateConfirm, setRotateConfirm] = useState(false);
  const [tick, setTick] = useState(0);
  const [domain, setDomain] = useState('');
  const [relayUrl, setRelayUrl] = useState('');
  const [boreStatus, setBoreStatus] = useState<{ state: string; progress: number | null; error: string | null; info: { version: string } | null } | null>(null);
  const [boreBusy, setBoreBusy] = useState(false);
  const [removeConfirm, setRemoveConfirm] = useState(false);

  // Connectivity service settings (app-wide).
  const settings = app.settings;
  const [providersText, setProvidersText] = useState('');
  const [probeUrl, setProbeUrl] = useState('');
  const [defaultRelayUrl, setDefaultRelayUrl] = useState('');
  const [intervalMinutes, setIntervalMinutes] = useState('15');
  const [savingServices, setSavingServices] = useState(false);

  const view = useLoad<ExternalAccessView>(() => apiGet(path, 40_000), [server.id, tick], { pollMs: 5000 });

  useNomaEvent((event) => {
    if (event.type === 'external' || event.type === 'server:status') setTick((t) => t + 1);
  });

  useEffect(() => {
    if (view.data) {
      setDomain(view.data.config.customDomain ?? '');
      setRelayUrl(view.data.config.relayUrl ?? '');
    }
  }, [view.data?.config.customDomain, view.data?.config.relayUrl]);

  // Load bore download status on mount and when tick changes
  useEffect(() => {
    async function loadBoreStatus() {
      try {
        const res = await apiGet<{ state: string; progress: number | null; error: string | null; info: { version: string } | null }>(`/api/servers/${server.id}/external-access/bore-download/status`, 10_000);
        setBoreStatus({
          state: res.state,
          progress: res.progress,
          error: res.error,
          info: res.info ?? null,n        });
      } catch {
        // keep previous state if API fails
      }
    }
    loadBoreStatus();
    // Poll while downloading so progress updates live
    if (boreStatus?.state === 'downloading') {
      const interval = setInterval(loadBoreStatus, 3000);
      return () => clearInterval(interval);
    }
  }, [tick, boreStatus?.state]);

  useEffect(() => {
    if (!settings) return;
    setProvidersText(settings.publicIpProviders.join('\n'));
    setProbeUrl(settings.connectivityProbeUrl ?? '');
    setDefaultRelayUrl(settings.tunnelRelayUrl ?? '');
    setIntervalMinutes(String(settings.ipCheckIntervalMinutes));
  }, [settings]);

  const apply = (next: ExternalAccessView) => {
    view.setData(next);
  };

  const patchConfig = async (body: Record<string, unknown>) => {
    setError(null);
    try {
      apply(await apiPatch<ExternalAccessView>(path, body));
    } catch (e) {
      setError(errorText(e));
    }
  };

  const action = async (name: 'connect' | 'disconnect' | 'reconnect' | 'rotate' | 'public-ip' | 'firewall/check') => {
    setBusy(name);
    setError(null);
    try {
      const next = await apiPost<ExternalAccessView>(`${path}/${name}`, {}, name === 'connect' || name === 'reconnect' ? 30_000 : 30_000);
      apply(next);
      if (name === 'disconnect') toast('External access disconnected.', 'info');
      if (name === 'rotate') toast('New tunnel credentials were created. Connect again to use them.', 'success');
    } catch (e) {
      setError(errorText(e));
      // Read the real tunnel state (failed state, reason) so the card shows it at once.
      try {
        await view.reload();
      } catch {
        // keep the error text
      }
    } finally {
      setBusy(null);
    }
  };

  const runTest = async () => {
    setTesting(true);
    setError(null);
    try {
      const result = await apiPost<ConnectivityTestResult>(`${path}/test`, {}, 40_000);
      setLastTest(result);
      await view.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setTesting(false);
    }
  };

  const createRule = async () => {
    setBusy('firewall/rule');
    setError(null);
    try {
      apply(await apiPost<ExternalAccessView>(`${path}/firewall/rule`, { confirm: true }));
      toast('Firewall rule created.', 'success');
      setRuleConfirm(false);
    } catch (e) {
      setError(errorText(e));
      setRuleConfirm(false);
    } finally {
      setBusy(null);
    }
  };

  const saveServices = async () => {
    setSavingServices(true);
    setError(null);
    try {
      const providers = providersText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      await apiPatch<AppSettings>('/api/settings', {
        publicIpProviders: providers,
        connectivityProbeUrl: probeUrl.trim() || null,
        tunnelRelayUrl: defaultRelayUrl.trim() || null,
        ipCheckIntervalMinutes: Number(intervalMinutes),
      });
      await app.refreshSettings();
      apply(await apiPost<ExternalAccessView>(`${path}/public-ip`, {}, 20_000));
      toast('Connectivity services saved.', 'success');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSavingServices(false);
    }
  };

  // Bore download status helpers
  const loadBoreStatus = async () => {
    try {
      const res = await apiGet<{ state: string; progress: number | null; error: string | null; info: { version: string } | null }>(`/api/servers/${server.id}/external-access/bore-download/status`, 10_000);
      setBoreStatus({
        state: res.state,
        progress: res.progress,
        error: res.error,
        info: res.info ?? null,
      });
    } catch {
      // keep previous state if API fails (do not reset to not-installed)
    }
  };
  useEffect(() => {
    // Re-check the real bore.exe status on every view refresh (the view polls every 5 seconds),
    // because Windows Security or antivirus can remove or lock bore.exe after the download.
    loadBoreStatus();
  }, [view.data, server.id]);

  const downloadBore = async () => {
    setBoreBusy(true);
    setError(null);
    try {
      const res = await apiPost<{ state: string; progress: number | null; error: string | null; info: { version: string } | null }>(`/api/servers/${server.id}/external-access/bore-download/download`, {}, 120_000);
      setBoreStatus({
        state: res.state,
        progress: res.progress,
        error: res.error,
        info: res.info ?? null,
      });
      if (res.state === 'failed' && res.error) {
        setError(res.error);
      }
      await loadBoreStatus();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBoreBusy(false);
    }
  };
  const removeBore = async () => {
    if (!confirm('Remove the downloaded Bore client? This deletes the bore.exe file from your computer.')) return;
    setBoreBusy(true);
    setError(null);
    try {
      await apiPost(`/api/servers/${server.id}/external-access/bore-download/remove`, {}, 10_000);
      await loadBoreStatus();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBoreBusy(false);
    }
  };

  const info = view.data;
  const method = info?.config.method ?? null;
  const tunnel = info?.tunnel;
  const tunnelActive = method === 'tunnel' || method === 'relay';
  const result = lastTest ?? info?.connectivity ?? null;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-title">External access</div>
          <div className="page-sub">Make your server accessible to players outside your network. Every status here comes from a real check or a real connection.</div>
        </div>
        <div className="page-actions">
          <Btn small onClick={() => void view.reload()} disabled={view.loading}>
            Refresh
          </Btn>
        </div>
      </div>

      {error ? <ErrorNote message={error} /> : null}
      {view.error ? <ErrorNote message={view.error} onRetry={() => void view.reload()} /> : null}

      {!info ? (
        view.loading ? (
          <Spinner label="Reading external access status..." />
        ) : null
      ) : (
        <>
          <Card>
            <div className="row between wrap gap12">
              <div className="row gap12">
                <StatusBlock status={info.connected ? 'online' : 'stopped'} />
                <div>
                  <div className="small faint">External access</div>
                  <div className="server-title" style={{ fontSize: 20 }}>
                    {info.statusLine}
                  </div>
                  <div className="small muted">
                    {method ? `Method: ${METHOD_OPTIONS.find((m) => m.id === method)?.title ?? method}` : 'No method selected yet'}
                    {info.serverPort ? ` · Minecraft ${protoLabel} port ${info.serverPort}` : ''}
                  </div>
                </div>
              </div>
              <div className="col gap6" style={{ alignItems: 'flex-end' }}>
                {info.address ? (
                  <>
                    <div className="small faint">Players connect using</div>
                    <div className="row gap8 wrap">
                      <span className="mono" style={{ fontSize: 17 }}>
                        {info.address.display}
                      </span>
                      <CopyBtn text={info.address.display} label="Copy address" />
                    </div>
                    <Badge level={info.address.isPublic ? 'accent' : 'muted'}>{info.address.source}</Badge>
                  </>
                ) : (
                  <Badge level="muted">No public address yet</Badge>
                )}
              </div>
            </div>
            <p className="small faint" style={{ marginBottom: 0 }}>
              LAN address (same Wi-Fi or network only): <span className="mono">{info.lanAddress ?? 'no LAN interface found'}</span>
            </p>
          </Card>

          <Card title="Connection method" subtitle="Choose what fits your network. You can switch at any time.">
            <div className="col gap4">
              <label className="radio-row">
                <input type="radio" name="external-method" checked={method === null} onChange={() => void patchConfig({ method: null })} disabled={busy !== null} />
                <div>
                  <div className="check-title">Off</div>
                  <div className="small muted">Players can only join from the same network. Noma does not open or test anything.</div>
                </div>
              </label>
              {METHOD_OPTIONS.map((m) => {
                const blocked = isBedrock && (m.id === 'tunnel' || m.id === 'relay');
                return (
                  <label key={m.id} className="radio-row" style={blocked ? { opacity: 0.65 } : undefined}>
                    <input
                  type="radio"
                  name="external-method"
                  checked={method === m.id}
                  onChange={() =>
                    void patchConfig(
                      m.id === 'tunnel'
                        ? { method: 'tunnel', tunnelProvider: 'bore' }
                        : m.id === 'relay'
                          ? { method: 'relay', tunnelProvider: 'noma-relay' }
                          : { method: m.id },
                    )
                  }
                  disabled={busy !== null || blocked}
                />
                    <div>
                      <div className="check-title">{m.title}</div>
                      <div className="small muted">{blocked ? 'Unavailable for Bedrock. Bedrock uses UDP. The current Noma Relay supports TCP only.' : m.detail}</div>
                    </div>
                  </label>
                );
              })}
            </div>
            {isBedrock ? (
              <div style={{ marginTop: 10 }}>
                <Notice level="info">
                  <span className="small">Bedrock uses UDP. Bore.pub and Noma Relay are TCP only and do not work for Bedrock. Use Port forwarding (UDP) for a Bedrock server.</span>
                </Notice>
              </div>
            ) : null}

            <details style={{ marginTop: 12 }}>
              <summary className="small" style={{ cursor: 'pointer' }}>Other tunnel providers</summary>
              <div style={{ marginTop: 8 }}>
                <div className="project-card" style={{ opacity: 0.85 }}>
                  <div className="check-title">Playit.gg</div>
                  <div className="small muted">Free third-party tunnel. Requires an account. Supports Bedrock as well. Explicit user choice. Not promoted by Noma. Traffic passes through Playit.gg.</div>
                  <div className="small faint" style={{ marginTop: 6 }}>Playit.gg is not integrated into Noma yet. Create an account at playit.gg and follow their setup if you want to use it.</div>
                </div>
              </div>
            </details>
            <div style={{ marginTop: 12 }}>
              <Toggle
                checked={info.config.autoStart}
                onChange={(v) => void patchConfig({ autoStart: v })}
                label="Start external access automatically with the server (stops it again when the server stops)"
                disabled={method === null}
              />
            </div>

            <div style={{ marginTop: 12 }}>
              <Notice level={info.recommendation.recommended === 'tunnel' && info.recommendation.cgnatPossible ? 'warn' : 'info'}>
                <div className="row between wrap gap8">
                  <div className="grow">
                    <strong>{info.recommendation.headline}</strong>
                    <div className="small">{info.recommendation.detail}</div>
                    {info.recommendation.indicators.length > 0 ? (
                      <ul className="small" style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                        {info.recommendation.indicators.map((i, n) => (
                          <li key={n}>{i}</li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                  {method !== info.recommendation.recommended && !(isBedrock && (info.recommendation.recommended === 'tunnel' || info.recommendation.recommended === 'relay')) ? (
                    <Btn small variant="primary" disabled={busy !== null} onClick={() => void patchConfig({ method: info.recommendation.recommended })}>
                      Use {METHOD_OPTIONS.find((m) => m.id === info.recommendation.recommended)?.title}
                    </Btn>
                  ) : null}
                </div>
              </Notice>
            </div>
          </Card>

          <Card title="Bore.pub tunnel client" subtitle="Noma downloads and manages the Bore client itself. It is never started at boot.">
            {!boreStatus || boreStatus.state === 'not-installed' ? (
              <>
                <p className="small muted" style={{ marginTop: 0 }}>
                  Bore.pub is a free public tunnel. Noma downloads the client on demand, then starts it when you connect a tunnel. Nothing is installed at startup.
                </p>
                <Btn variant="primary" disabled={boreBusy} onClick={() => void downloadBore()}>
                  {boreBusy ? 'Downloading...' : 'Download Bore client'}
                </Btn>
              </>
            ) : null}
            {boreStatus?.state === 'downloading' ? (
              <>
                <p className="small muted" style={{ marginTop: 0 }}>
                  Downloading the Bore client. This takes a moment.
                </p>
                <div style={{ width: '100%', height: 8, background: 'var(--panel2)', borderRadius: 4, overflow: 'hidden' }}>
                  <div style={{ width: `${boreStatus.progress ?? 0}%`, height: '100%', background: 'var(--accent)', borderRadius: 4, transition: 'width 0.3s' }} />
                </div>
                <p className="small muted" style={{ marginTop: 4 }}>
                  {boreStatus.progress !== null ? `${boreStatus.progress}%` : 'Downloading...'}
                </p>
              </>
            ) : null}
            {boreStatus?.state === 'ready' ? (
              <>
                <p className="small muted" style={{ marginTop: 0 }}>
                  Bore client ready, version {boreStatus.info?.version ?? 'unknown'}. You can now start a Bore tunnel.
                </p>
                <div className="row gap8 wrap">
                  <Btn small variant="ghost" disabled={boreBusy} onClick={() => void removeBore()}>
                    Remove downloaded tunnel client
                  </Btn>
                </div>
              </>
            ) : null}
            {boreStatus?.state === 'failed' ? (
              <>
                <p className="small muted" style={{ marginTop: 0 }}>
                  Could not download the Bore client: {boreStatus.error ?? 'unknown error'}
                </p>
                <div className="row gap8 wrap">
                  <Btn variant="primary" disabled={boreBusy} onClick={() => void downloadBore()}>
                    {boreBusy ? 'Retrying...' : 'Retry'}
                  </Btn>
                  <a href="https://github.com/ekzhang/bore/releases" target="_blank" rel="noopener noreferrer" className="btn small ghost">
                    Releases page
                  </a>
                </div>
              </>
            ) : null}
          </Card>

          {tunnelActive && tunnel && !isBedrock ? (
            <Card
              title={method === 'relay' ? 'Noma Relay tunnel' : 'Bore.pub tunnel'}
              subtitle="A tunnel is an outbound connection from this computer to a relay. No router port is opened."
              actions={
                tunnel.state === 'connected' ? (
                  <>
                    <Btn small disabled={busy !== null} onClick={() => void action('reconnect')}>
                      {busy === 'reconnect' ? 'Reconnecting...' : 'Reconnect'}
                    </Btn>
                    <Btn small variant="danger" disabled={busy !== null} onClick={() => void action('disconnect')}>
                      {busy === 'disconnect' ? 'Disconnecting...' : 'Disconnect'}
                    </Btn>
                  </>
                ) : (
                  <Btn
                    small
                    variant="primary"
                    disabled={busy !== null || tunnel.state === 'connecting' || tunnel.state === 'reconnecting' || (method === 'tunnel' && boreStatus?.state !== 'ready')}
                    onClick={() => void action(tunnel.state === 'error' ? 'reconnect' : 'connect')}
                  >
                    {busy === 'connect' || busy === 'reconnect' ? 'Connecting...' : tunnel.state === 'error' ? 'Retry' : 'Connect tunnel'}
                  </Btn>
                )
              }
            >
              {error ? (
                <Notice level="error">
                  <span className="small">{error}</span>
                </Notice>
              ) : null}
              {tunnel.state === 'error' ? (
                <Notice level="error">
                  <div className="row between wrap gap8">
                    <div className="grow">
                      <strong>Tunnel did not connect.</strong>
                      <div className="small">{tunnel.lastError ?? tunnel.reason ?? 'Unknown error'}</div>
                    </div>
                    <Btn small variant="primary" disabled={busy !== null} onClick={() => void action('reconnect')}>
                      {busy === 'reconnect' ? 'Retrying...' : 'Retry'}
                    </Btn>
                  </div>
                </Notice>
              ) : null}
              <div className="row gap12 wrap">
                <div className="project-card grow" style={{ minWidth: 220 }}>
                  <div className="row gap8">
                    <StatusBlock status={tunnel.state === 'connected' ? 'online' : tunnel.state === 'connecting' || tunnel.state === 'reconnecting' ? 'starting' : tunnel.state === 'error' ? 'crashed' : 'stopped'} />
                    <strong>{tunnelLabel(tunnel.state)}</strong>
                  </div>
                  {tunnel.publicAddress ? (
                    <div>
                      <div className="small faint">Public address</div>
                      <div className="row gap8 wrap">
                        <span className="mono">{tunnel.publicAddress}</span>
                        <CopyBtn text={tunnel.publicAddress} label="Copy" />
                      </div>
                    </div>
                  ) : null}
                  {tunnel.reason && tunnel.state !== 'connected' ? <div className="small muted">Reason: {tunnel.reason}</div> : null}
                  {tunnel.nextRetryAt ? <div className="small muted">Next retry: {new Date(tunnel.nextRetryAt).toLocaleTimeString()}</div> : null}
                  {tunnel.lastError && tunnel.state === 'error' ? <div className="small muted">Last error: {tunnel.lastError}</div> : null}
                  {tunnel.revoked ? <Badge level="error">Revoked by the relay</Badge> : null}
                </div>
                <dl className="kv grow" style={{ minWidth: 220 }}>
                  <dt>Latency</dt>
                  <dd className="mono">{tunnel.latencyMs === null ? '—' : `${tunnel.latencyMs} ms`}</dd>
                  <dt>Connected</dt>
                  <dd>{tunnel.connectedSeconds === null ? '—' : formatDuration(tunnel.connectedSeconds)}</dd>
                  <dt>Players</dt>
                  <dd>
                    {runtime.playersOnline.length} online · {tunnel.activeStreams} open tunnel connection{tunnel.activeStreams === 1 ? '' : 's'}
                  </dd>
                  <dt>Attempts</dt>
                  <dd>{tunnel.attempts}</dd>
                  <dt>Tunnel ID</dt>
                  <dd className="mono break">{info.config.tunnelId ?? 'Created on first connect'}</dd>
                  <dt>Provider</dt>
                  <dd>{info.config.tunnelProvider === 'bore' ? 'Bore.pub' : method === 'relay' ? 'Noma Relay' : 'Tunnel (Noma Relay protocol)'}</dd>
                </dl>
              </div>

              {method === 'relay' ? (
              <div className="grid2" style={{ marginTop: 12 }}>
                <Field
                  label="Relay address"
                  hint="For example tls://relay.example.com:7444. Leave empty to use the app default below. tcp:// is only accepted on this computer."
                >
                  <div className="row gap8">
                    <input className="input mono" value={relayUrl} onChange={(e) => setRelayUrl(e.target.value)} placeholder={info.config.effectiveRelayUrl ?? 'tls://relay.example.com:7444'} />
                    <Btn small disabled={busy !== null || relayUrl === (info.config.relayUrl ?? '')} onClick={() => void patchConfig({ relayUrl: relayUrl.trim() || null })}>
                      Save
                    </Btn>
                  </div>
                </Field>
                <div>
                  <div className="small faint" style={{ marginBottom: 6 }}>
                    Tunnel credentials
                  </div>
                  <div className="row gap8 wrap">
                    <Btn small disabled={busy !== null} onClick={() => setRotateConfirm(true)}>
                      Replace tunnel credentials
                    </Btn>
                    <span className="small muted">The tunnel token is stored encrypted and never shown, logged or sent to any browser.</span>
                  </div>
                </div>
              </div>
              ) : null}
              <p className="small faint" style={{ marginBottom: 0 }}>
                The tunnel forwards only TCP port {server.port} to the Minecraft server on this computer. It never exposes the Noma service, the daemon API, a shell or server files. It reconnects on its own with increasing delays when the connection is lost.
              </p>
            </Card>
          ) : null}

          {method === 'port_forwarding' ? (
            <Card title="Port forwarding guide" subtitle="Noma does not change router settings. It shows the exact values to enter on your router.">
              <pre className="flow-box mono">{`Router\n  ↓\nPublic port ${info.portForwarding.externalPort} (${info.portForwarding.protocol})\n  ↓\n${info.portForwarding.internalIp ?? 'LAN address not found'}:${info.portForwarding.internalPort}\n  ↓\nMinecraft server`}</pre>
              <div className="grid2">
                <div className="col gap8">
                  <div className="small faint">Forward this rule on your router</div>
                  <dl className="kv">
                    <dt>External port</dt>
                    <dd className="mono">{info.portForwarding.externalPort}</dd>
                    <dt>Internal IP</dt>
                    <dd className="mono">{info.portForwarding.internalIp ?? 'No LAN address found'}</dd>
                    <dt>Internal port</dt>
                    <dd className="mono">{info.portForwarding.internalPort}</dd>
                    <dt>Protocol</dt>
                    <dd>{info.portForwarding.protocol} ({info.portForwarding.protocol === 'UDP' ? 'Minecraft Bedrock uses UDP' : 'Minecraft Java uses TCP'})</dd>
                    <dt>Target device</dt>
                    <dd>{info.portForwarding.interfaceName ? `${info.portForwarding.interfaceName} — this computer` : 'This computer'}</dd>
                  </dl>
                  {info.portForwarding.internalIp ? (
                    <div className="row gap8 wrap">
                      <CopyBtn
                        text={`External port: ${info.portForwarding.externalPort}, Internal IP: ${info.portForwarding.internalIp}, Internal port: ${info.portForwarding.internalPort}, Protocol: ${info.portForwarding.protocol}`}
                        label="Copy values"
                      />
                      <Btn small variant="ghost" onClick={() => app.navigate('network')}>
                        Choose network interface
                      </Btn>
                    </div>
                  ) : null}
                </div>
                <div className="col gap8">
                  <div className="small faint">Addresses</div>
                  <dl className="kv">
                    <dt>Local address</dt>
                    <dd className="mono">{info.portForwarding.localAddress ?? '—'}</dd>
                    <dt>Public IPv4</dt>
                    <dd className="mono">{info.publicIp.ipv4 ?? 'Not detected'}</dd>
                    <dt>Minecraft address</dt>
                    <dd className="mono">{info.addresses.portForwarding ?? '—'}</dd>
                    <dd>{info.portForwarding.listening ? `Listening on ${info.portForwarding.protocol} ${server.port}` : `Nothing is listening on ${info.portForwarding.protocol} ${server.port} yet`}</dd>
                  </dl>
                  <Notice level="warn">
                    <span className="small">
                      The server listening on this computer does not mean the port is reachable from the internet. Use <strong>Test external access</strong> below; it asks an outside probe to connect. Many routers call this feature "port forwarding", "virtual server" or "NAT forwarding".
                    </span>
                  </Notice>
                  {info.publicIp.ipv4 && info.recommendation.cgnatPossible ? (
                    <Notice level="warn">
                      <span className="small">
                        {isBedrock
                          ? 'Your public IPv4 is in the CGNAT range. Port forwarding usually cannot work there. Tunnel and Noma Relay are not available for Bedrock servers.'
                          : 'Your public IPv4 is in the CGNAT range. Port forwarding usually cannot work there. Tunnel is the more reliable choice.'}
                      </span>
                    </Notice>
                  ) : null}
                </div>
              </div>
            </Card>
          ) : null}

          <div className="grid2">
            <Card title="Your addresses" subtitle="Each kind of address is kept separate. Only public addresses work for players on the internet.">
              <dl className="kv">
                <dt>LAN</dt>
                <dd>
                  <span className="mono">{info.addresses.lan ?? '—'}</span> <Badge level="muted">Same network only</Badge>
                </dd>
                <dt>Port forwarding</dt>
                <dd>{info.addresses.portForwarding ? <span className="mono">{info.addresses.portForwarding}</span> : <span className="muted">Needs a public IPv4 address</span>}</dd>
                <dt>Tunnel</dt>
                <dd>{info.addresses.tunnel ? <span className="mono">{info.addresses.tunnel}</span> : <span className="muted">Not connected</span>}</dd>
                <dt>Noma Relay</dt>
                <dd>{info.addresses.relay ? <span className="mono">{info.addresses.relay}</span> : <span className="muted">Not connected</span>}</dd>
                <dt>Custom domain</dt>
                <dd>{info.addresses.customDomain ? <span className="mono">{info.addresses.customDomain}</span> : <span className="muted">Not set</span>}</dd>
              </dl>
              <p className="small faint" style={{ marginBottom: 0 }}>
                A LAN address (for example 192.168.x.x) never works from the internet. Noma never shows it as the player address while external access is on.
              </p>
            </Card>

            <Card
              title="Custom domain"
              subtitle="If you own a domain, point it at your public address and enter it here."
              actions={
                <Btn
                  small
                  variant="primary"
                  disabled={busy !== null || domain.trim().toLowerCase().replace(/\.$/, '') === (info.config.customDomain ?? '')}
                  onClick={() => void patchConfig({ customDomain: domain.trim() || null })}
                >
                  Save domain
                </Btn>
              }
            >
              <Field label="Domain" hint="For example play.example.com. Noma does not register domains and does not check your DNS. Add an A or AAAA record (or a CNAME for a tunnel address) at your domain provider.">
                <input className="input mono" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="play.example.com" maxLength={253} />
              </Field>
              {info.config.customDomain ? (
                <div className="row between wrap gap8" style={{ padding: '8px 10px', background: 'var(--panel2)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
                  <div>
                    <div className="small faint">Minecraft address</div>
                    <div className="mono">{info.addresses.customDomain}</div>
                  </div>
                  <CopyBtn text={info.addresses.customDomain ?? ''} label="Copy" />
                </div>
              ) : (
                <p className="small muted" style={{ marginBottom: 0 }}>
                  Optional. Enter only the domain name, without http://, a path or a port. Noma adds the port.
                </p>
              )}
            </Card>
          </div>

          <Card
            title="Public IP and dynamic IP protection"
            subtitle="Your public IP comes from configurable internet services. It is only sent to the services you list."
            actions={
              <Btn small disabled={busy !== null} onClick={() => void action('public-ip')}>
                {busy === 'public-ip' ? 'Checking...' : 'Check public IP now'}
              </Btn>
            }
          >
            {info.publicIp.changedAt && info.publicIp.previousIpv4 && info.publicIp.ipv4 ? (
              <Notice level="warn">
                <strong>Your public IP changed.</strong>
                <div className="small mono">Previous: {info.publicIp.previousIpv4}</div>
                <div className="small mono">Current: {info.publicIp.ipv4}</div>
                <div className="small">The Minecraft address above is updated automatically. If you use a custom domain, update its DNS record at your domain provider.</div>
              </Notice>
            ) : null}
            <div className="grid2">
              <dl className="kv">
                <dt>Public IPv4</dt>
                <dd className="mono">{info.publicIp.ipv4 ?? 'Not detected'}</dd>
                <dt>Public IPv6</dt>
                <dd>
                  {info.publicIp.ipv6 ? <span className="mono">{info.publicIp.ipv6}</span> : info.ipv6.available ? <Badge level="warn">Interface has IPv6, no public IPv6 detected</Badge> : <Badge level="muted">Unavailable</Badge>}
                </dd>
                <dt>Last checked</dt>
                <dd>{info.publicIp.checkedAt ? when(info.publicIp.checkedAt) : 'Not checked yet'}</dd>
                <dt>Detected by</dt>
                <dd>{info.publicIp.provider ?? '—'}</dd>
              </dl>
              <div>
                <div className="small faint" style={{ marginBottom: 6 }}>
                  Recent public IPv4 addresses
                </div>
                {info.publicIp.history.length === 0 ? (
                  <p className="small muted" style={{ marginTop: 0 }}>
                    No history yet. Each successful check is recorded. Noma checks again every {settings?.ipCheckIntervalMinutes ?? 15} minutes and shows a warning when the address changes.
                  </p>
                ) : (
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Address</th>
                        <th>First seen</th>
                        <th>Last seen</th>
                      </tr>
                    </thead>
                    <tbody>
                      {info.publicIp.history.slice(0, 5).map((h) => (
                        <tr key={`${h.ip}-${h.firstSeenAt}`}>
                          <td className="mono small">{h.ip}</td>
                          <td className="small muted">{when(h.firstSeenAt)}</td>
                          <td className="small muted">{when(h.lastSeenAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {info.publicIp.error ? (
                  <div className="small" style={{ marginTop: 8 }}>
                    <Badge level="warn">Last check failed</Badge> <span className="muted">{info.publicIp.error}</span>
                  </div>
                ) : null}
              </div>
            </div>
            {info.ipv6.available ? (
              <p className="small faint" style={{ marginBottom: 0 }}>
                This computer has global IPv6: <span className="mono">{info.ipv6.addresses.join(', ')}</span>. IPv6 support depends on your router and on your players having IPv6 too.
              </p>
            ) : (
              <p className="small faint" style={{ marginBottom: 0 }}>
                This computer has no global IPv6 address. Public IPv6 is unavailable.
              </p>
            )}
          </Card>

          <Card
            title="Test external access"
            subtitle="A probe on the internet connects back to your public address. Connections from this computer to itself are not a real test."
            actions={
              <Btn variant="primary" disabled={testing} onClick={() => void runTest()}>
                {testing ? 'Testing...' : 'Test external access'}
              </Btn>
            }
          >
            {result ? (
              <TestResult result={result} />
            ) : (
              <p className="small muted" style={{ marginTop: 0 }}>
                Not tested yet. The test needs a probe service on the internet. Without one, Noma reports that reachability could not be verified and never shows a false success.
              </p>
            )}
            {!settings?.connectivityProbeUrl ? (
              <p className="small faint" style={{ marginBottom: 0 }}>
                No probe service is configured yet. Add the address of a probe under Connectivity services below, or run your own with <span className="mono">noma probe serve</span> on a computer with a public address.
              </p>
            ) : (
              <p className="small faint" style={{ marginBottom: 0 }}>
                Probe service: <span className="mono">{settings.connectivityProbeUrl}</span>. The probe only receives the public host and port to test.
              </p>
            )}
          </Card>

          <Card
            title="Windows Firewall"
            subtitle={`Inbound ${protoLabel} port ${server.port}`}
            actions={
              <>
                <Btn small disabled={busy !== null} onClick={() => void action('firewall/check')}>
                  {busy === 'firewall/check' ? 'Checking...' : 'Check firewall'}
                </Btn>
                {info.firewall.canCreateRule && info.firewall.state !== 'allowed' ? (
                  <Btn small variant="primary" disabled={busy !== null} onClick={() => setRuleConfirm(true)}>
                    Create firewall rule
                  </Btn>
                ) : null}
              </>
            }
          >
            <div className="row gap8 wrap">
              <Badge level={firewallTone(info.firewall.state)}>{firewallLabel(info.firewall.state)}</Badge>
              <span className="small muted mono">Port {info.firewall.port}</span>
            </div>
            <p className="small" style={{ margin: '8px 0 0' }}>
              {info.firewall.detail}
            </p>
            {info.firewall.state === 'allowed' && info.firewall.ruleName ? <p className="small faint">Rule: {info.firewall.ruleName}</p> : null}
            {info.firewall.canCreateRule ? (
              <p className="small faint" style={{ marginBottom: 0 }}>
                Creating a rule adds one inbound rule for {protoLabel} port {server.port} on private and domain networks only. Noma never disables the firewall and never adds an "allow all" rule. Windows asks for administrator rights for this change.
              </p>
            ) : null}
          </Card>

          <Card title="Connectivity services" subtitle="Public IP services, the probe and the default relay are configurable. Nothing is fixed to one provider.">
            <div className="grid2">
              <Field label="Public IP services (one per line)" hint="Each service must return the caller's public IPv4 as plain text or JSON with an ip field. Services are tried in order.">
                <textarea className="input mono" rows={3} value={providersText} onChange={(e) => setProvidersText(e.target.value)} spellCheck={false} />
              </Field>
              <div className="col gap8">
                <Field label="Connectivity probe address" hint="For example https://probe.example.com. Leave empty when you have no probe. Without a probe, external reachability cannot be verified.">
                  <input className="input mono" value={probeUrl} onChange={(e) => setProbeUrl(e.target.value)} placeholder="https://probe.example.com" spellCheck={false} />
                </Field>
                <Field label="Default relay address" hint="Used by Tunnel and Noma Relay when a server has no relay address of its own: tls://relay.example.com:7444.">
                  <input className="input mono" value={defaultRelayUrl} onChange={(e) => setDefaultRelayUrl(e.target.value)} placeholder="tls://relay.example.com:7444" spellCheck={false} />
                </Field>
                <Field label="Check the public IP every (minutes)" hint="1 to 1440 minutes. A change is recorded and shown here automatically.">
                  <input className="input" inputMode="numeric" value={intervalMinutes} onChange={(e) => setIntervalMinutes(e.target.value.replace(/[^0-9]/g, ''))} maxLength={4} style={{ maxWidth: 140 }} />
                </Field>
              </div>
            </div>
            <div className="row gap8 wrap">
              <Btn variant="primary" disabled={savingServices} onClick={() => void saveServices()}>
                {savingServices ? 'Saving...' : 'Save services'}
              </Btn>
              <Btn small variant="ghost" onClick={() => void app.refreshSettings()}>
                Reset fields
              </Btn>
            </div>
            <p className="small faint" style={{ marginBottom: 0 }}>
              To run your own relay on a server with a public address: <span className="mono">noma relay serve --public-host 0.0.0.0 --public-advertise-host relay.example.com --control-port 7444</span>. Local-first use never needs a Noma cloud account.
            </p>
          </Card>

          <Card title="Transparency">
            <p className="small" style={{ marginTop: 0 }}>
              Traffic note: when you use Bore.pub, Playit.gg or Noma Relay, your players' traffic passes through that provider's servers. Noma itself does not receive your server traffic and needs no account.
            </p>
          </Card>

          <Card title="About external access and privacy">
            <ul className="small muted" style={{ margin: '0 0 0 18px', paddingLeft: 0 }}>
              <li>Only the configured Minecraft port is opened (TCP for Java, UDP for Bedrock). Tunnel traffic is raw TCP, not HTTP, and never passes through the Noma management API.</li>
              <li>When you enable a tunnel, the public host and port are shared with the relay. Noma does not send your public IP to any Noma cloud service.</li>
              <li>Tunnel secrets are stored encrypted on this computer. A tunnel id alone cannot connect to the relay.</li>
              <li>Many free tunnel and relay services do not guarantee bandwidth or permanent availability. Check the terms of the relay you use.</li>
            </ul>
          </Card>
        </>
      )}

      {ruleConfirm && info ? (
        <Modal
          title="Create a Windows Firewall rule?"
          onClose={() => (!busy ? setRuleConfirm(false) : undefined)}
          footer={
            <>
              <Btn onClick={() => setRuleConfirm(false)} disabled={busy !== null}>
                Cancel
              </Btn>
              <Btn variant="primary" onClick={() => void createRule()} disabled={busy !== null}>
                {busy === 'firewall/rule' ? 'Creating...' : 'Create rule'}
              </Btn>
            </>
          }
        >
          <p style={{ marginTop: 0 }}>Noma will ask Windows to add one inbound rule:</p>
          <dl className="kv">
            <dt>Name</dt>
            <dd>{info.firewall.ruleName ?? `Noma Server Manager (${protoLabel} ${server.port})`}</dd>
            <dt>Direction</dt>
            <dd>Inbound</dd>
            <dt>Action</dt>
            <dd>Allow</dd>
            <dt>Protocol</dt>
            <dd>{protoLabel}</dd>
            <dt>Local port</dt>
            <dd className="mono">{server.port}</dd>
            <dt>Profiles</dt>
            <dd>Private and domain only</dd>
          </dl>
          <p className="small muted">Nothing else changes. The firewall stays on and no other port or program is opened.</p>
        </Modal>
      ) : null}

      {rotateConfirm && info ? (
        <Modal
          title="Replace tunnel credentials?"
          onClose={() => (!busy ? setRotateConfirm(false) : undefined)}
          footer={
            <>
              <Btn onClick={() => setRotateConfirm(false)} disabled={busy !== null}>
                Cancel
              </Btn>
              <Btn
                variant="danger"
                disabled={busy !== null}
                onClick={() => {
                  setRotateConfirm(false);
                  void action('rotate');
                }}
              >
                Replace credentials
              </Btn>
            </>
          }
        >
          <p style={{ marginTop: 0 }}>
            Noma creates a new tunnel id and token for <strong>{server.name}</strong> and stops the current tunnel. The old credentials no longer work from this computer. On the relay, an old registration keeps its port until it expires or is revoked by the relay operator.
          </p>
        </Modal>
      ) : null}
    </>
  );
}
