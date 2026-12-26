import { useEffect, useState, type ReactNode } from 'react';
import type { AppSettings, NetworkInfo, ServerRecord } from '@noma/shared';
import { apiGet, apiPatch, errorText, useLoad } from '../api';
import { useApp } from '../app-context';
import { Badge, Btn, Card, CopyBtn, ErrorNote, Field, Notice, Spinner, StatusBadge, toast } from '../ui';

export function NetworkPage(): ReactNode {
  const app = useApp();
  const selected = app.selected!;
  const server = selected.server;
  const [error, setError] = useState<string | null>(null);
  const [port, setPort] = useState(String(server.port));
  const [savingPort, setSavingPort] = useState(false);

  const net = useLoad<NetworkInfo>(() => apiGet(`/api/servers/${server.id}/network`, 30_000), [server.id, server.port, app.settings?.lanInterface], { pollMs: 30_000 });

  useEffect(() => {
    setPort(String(server.port));
  }, [server.port]);

  const running = selected.runtime.status === 'online' || selected.runtime.status === 'starting';
  const isBedrock = server.type === 'bedrock';
  const protoLabel = isBedrock ? 'UDP' : 'TCP';

  const savePort = async () => {
    const n = Number(port);
    if (!Number.isInteger(n) || n < 1 || n > 65535) {
      setError('Enter a port number between 1 and 65535.');
      return;
    }
    if (n === server.port) return;
    setSavingPort(true);
    setError(null);
    try {
      await apiPatch<{ server: ServerRecord }>(`/api/servers/${server.id}`, { port: n });
      toast(`Port changed to ${n}. Restart the server to use it.`, 'success');
      await app.reloadServers();
      await net.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSavingPort(false);
    }
  };

  const selectInterface = async (name: string) => {
    setError(null);
    try {
      await apiPatch<AppSettings>('/api/settings', { lanInterface: name || null });
      await app.refreshSettings();
      await net.reload();
    } catch (e) {
      setError(errorText(e));
    }
  };

  const info = net.data;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-title">Network &amp; sharing</div>
          <div className="page-sub">Real addresses of this computer and the server port. Noma never changes router or firewall settings for you.</div>
        </div>
        <Btn small onClick={() => void net.reload()} disabled={net.loading}>
          Refresh
        </Btn>
      </div>

      {error ? <ErrorNote message={error} /> : null}
      {net.error ? <ErrorNote message={net.error} onRetry={() => void net.reload()} /> : null}

      <div className="grid2">
        <Card title="Server address" actions={<StatusBadge status={selected.runtime.status} />}>
          {!info ? (
            <Spinner label="Reading network information..." />
          ) : (
            <>
              <div className="col gap8">
                <div className="row between wrap gap8" style={{ padding: '8px 10px', background: 'var(--panel2)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
                  <div>
                    <div className="small faint">Local address (this computer only)</div>
                    <div className="mono">{info.local}</div>
                  </div>
                  <CopyBtn text={info.local} label="Copy" />
                </div>
                <div className="row between wrap gap8" style={{ padding: '8px 10px', background: 'var(--panel2)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
                  <div>
                    <div className="small faint">LAN address (same Wi-Fi or network)</div>
                    <div className="mono">{info.selectedAddress ?? 'No LAN interface selected'}</div>
                  </div>
                  {info.selectedAddress ? <CopyBtn text={info.selectedAddress} label="Copy" /> : null}
                </div>
                <div style={{ padding: '8px 10px', background: 'var(--panel2)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
                  <div className="small faint">Public address (the internet)</div>
                  <div className="row between wrap gap8">
                    <div className="mono">{info.publicAddress ?? 'Not detected'}</div>
                    {info.publicAddress ? <CopyBtn text={info.publicAddress} label="Copy" /> : null}
                  </div>
                  <div className="small muted" style={{ marginTop: 4 }}>
                    {info.publicAddress
                      ? 'This is the public IPv4 Noma detected. It does not mean the port is open: test it under External access.'
                      : 'The public IPv4 was not detected yet. Open External access and check the public IP, or set a public IP service there.'}
                  </div>
                </div>
              </div>
              <div className="row gap8 wrap" style={{ marginTop: 10 }}>
                <Badge level={info.portAvailable === true ? 'ok' : info.portAvailable === false ? 'error' : 'info'}>{info.portMessage}</Badge>
                <span className="small muted">Port {info.port}</span>
              </div>
            </>
          )}
        </Card>

        <Card title="Server port" subtitle={`Default is ${isBedrock ? '19132 (UDP)' : '25565 (TCP)'}. Noma checks that the ${protoLabel} port is free before it saves a new value.`}>
          <div className="row gap8 wrap" style={{ alignItems: 'flex-end' }}>
            <Field label="Port" style={{ marginBottom: 0, maxWidth: 160 }}>
              <input className="input" value={port} inputMode="numeric" onChange={(e) => setPort(e.target.value.replace(/[^0-9]/g, ''))} maxLength={5} />
            </Field>
            <Btn variant="primary" disabled={savingPort || port === String(server.port) || port === ''} onClick={() => void savePort()}>
              {savingPort ? 'Saving...' : 'Save port'}
            </Btn>
            <Btn
              small
              variant="ghost"
              onClick={() => {
                void apiGet<NetworkInfo>(`/api/servers/${server.id}/network`, 30_000)
                  .then(() => net.reload())
                  .catch((e: unknown) => toast(errorText(e), 'error'));
              }}
            >
              Check again
            </Btn>
          </div>
          {running ? (
            <Notice level="warn">
              <span className="small">The server is running on port {server.port}. A port change is saved now and takes effect after a server restart.</span>
            </Notice>
          ) : null}
          <p className="small faint" style={{ marginBottom: 0 }}>
            Allow the port in Windows Firewall (or your firewall) if players on other computers cannot connect. Noma does not change firewall rules automatically.
          </p>
        </Card>
      </div>

      <Card title="LAN address and network interface" subtitle="Choose the network adapter players on the same network should use.">
        {!info ? (
          <Spinner />
        ) : info.lan.length === 0 ? (
          <p className="muted small" style={{ marginTop: 0 }}>
            No LAN network interfaces were found. Connect this computer to a network router (Wi-Fi or cable).
          </p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Interface</th>
                  <th>Address</th>
                  <th>With port</th>
                  <th>Selected</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {info.lan.map((n) => (
                  <tr key={`${n.name}-${n.address}`}>
                    <td>
                      {n.name} {n.internal ? <Badge>internal</Badge> : null}
                    </td>
                    <td className="mono small">{n.address}</td>
                    <td className="mono small">{n.addressWithPort}</td>
                    <td>{info.selectedInterface === n.name || info.selectedAddress === n.addressWithPort ? <Badge level="ok">Selected</Badge> : null}</td>
                    <td>
                      <div className="actions-cell">
                        <Btn small onClick={() => void selectInterface(n.name)} disabled={app.settings?.lanInterface === n.name}>
                          Use this
                        </Btn>
                        <CopyBtn text={n.addressWithPort} label="Copy address" />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="row gap8 wrap" style={{ marginTop: 8 }}>
          <Btn small variant="ghost" onClick={() => void selectInterface('')} disabled={!app.settings?.lanInterface}>
            Clear selection (use first LAN address)
          </Btn>
          <Btn small onClick={() => app.navigate('external')}>
            Open External access
          </Btn>
        </div>
      </Card>

      <Card title="How can friends join?">
        <div className="grid2">
          <div className="project-card">
            <strong>Same Wi-Fi or LAN</strong>
            <span className="small muted">Friends on the same network can join with the LAN address and port, for example {info?.selectedAddress ?? `192.168.1.20:${server.port}`}. Nothing else is needed.</span>
          </div>
          <div className="project-card">
            <strong>Port forwarding</strong>
            <span className="small muted">
              Under External access, Noma shows the exact values to enter on your router for {protoLabel} {server.port} and tests whether the port is really reachable from the internet. Noma does not change your router and never asks for router passwords.
            </span>
          </div>
          <div className="project-card">
            <strong>Tunnel or Noma Relay</strong>
            <span className="small muted">
              {isBedrock
                ? 'Bedrock uses UDP. The current Noma Relay supports TCP only. Tunnels are not available for a Bedrock server. Use port forwarding (UDP) instead.'
                : 'When you cannot open router ports (CGNAT, no router access, mobile internet), a tunnel makes only an outbound connection to a relay. Set it up under External access; the Minecraft server stays on this computer.'}
            </span>
          </div>
          <div className="project-card">
            <strong>Dedicated server or cloud hosting</strong>
            <span className="small muted">
              Run the Noma agent on a remote computer or VPS with a public IP address. The web app can then manage that server remotely through the authenticated agent connection.
            </span>
          </div>
        </div>
        <p className="small faint" style={{ marginBottom: 0 }}>
          The local port being free or open does not mean the server is reachable from the internet. Test with a friend outside your network before you announce a public address.
        </p>
      </Card>
    </>
  );
}
