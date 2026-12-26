import { useState, type ReactNode } from 'react';
import type { MetricSample } from '@noma/shared';
import { formatBytes, formatDuration } from '@noma/shared';
import { apiGet, useLoad } from '../api';
import { useApp } from '../app-context';
import { Card, ErrorNote, Notice, Stat, when } from '../ui';

interface MonitoringResponse {
  history: MetricSample[];
  latest: MetricSample | null;
  network: { rxBytes: number; txBytes: number } | null;
  networkInfo?: unknown;
  rangeMs: number;
}

const RANGES: Array<{ id: string; label: string }> = [
  { id: '900000', label: '15 min' },
  { id: '3600000', label: '1 hour' },
  { id: '21600000', label: '6 hours' },
  { id: '86400000', label: '24 hours' },
];

/**
 * One line chart. The main chart is the largest thing on the page and uses the accent colour;
 * the compact charts below it are neutral, so the hierarchy reads at a glance.
 */
function Chart(props: { title: string; unit: string; points: Array<{ ts: number; value: number | null }>; current: string; big?: boolean }): ReactNode {
  const valid = props.points.filter((p): p is { ts: number; value: number } => p.value !== null && Number.isFinite(p.value));
  const width = props.big ? 720 : 360;
  const height = props.big ? 168 : 56;
  const pad = props.big ? 8 : 4;
  let path = '';
  let area = '';
  let lastX = pad;
  let lastY = height - pad;
  if (valid.length >= 2) {
    const minT = valid[0].ts;
    const maxT = valid[valid.length - 1].ts;
    const maxV = Math.max(1, ...valid.map((p) => p.value)) * 1.1;
    const sx = (t: number) => pad + ((t - minT) / Math.max(1, maxT - minT)) * (width - pad * 2);
    const sy = (v: number) => height - pad - (v / maxV) * (height - pad * 2);
    path = valid.map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(p.ts).toFixed(1)},${sy(p.value).toFixed(1)}`).join(' ');
    lastX = sx(valid[valid.length - 1].ts);
    lastY = sy(valid[valid.length - 1].value);
    if (props.big) {
      area = `${path} L${lastX.toFixed(1)},${height - pad} L${pad},${height - pad} Z`;
    }
  }
  const gridLines = props.big ? [0.25, 0.5, 0.75] : [];
  return (
    <div className="chart-wrap">
      <div className="chart-title">
        <span>{props.title}</span>
        <span style={{ color: 'var(--text)', fontWeight: 500 }}>{props.current}</span>
      </div>
      {valid.length < 2 ? (
        <div className="small faint" style={{ height, display: 'grid', placeItems: 'center', textAlign: 'center' }}>
          Not enough samples yet. Noma records one sample every few seconds while the server runs.
        </div>
      ) : (
        <svg viewBox={`0 0 ${width} ${height}`} style={{ width: '100%', height, display: 'block' }} role="img" aria-label={props.title}>
          {gridLines.map((g) => (
            <line key={g} x1={pad} y1={pad + g * (height - pad * 2)} x2={width - pad} y2={pad + g * (height - pad * 2)} stroke="var(--border)" strokeWidth="1" strokeDasharray="2 4" />
          ))}
          <line x1={pad} y1={height - pad} x2={width - pad} y2={height - pad} stroke="var(--border2)" strokeWidth="1" />
          {area ? <path d={area} fill="var(--accent-soft)" stroke="none" /> : null}
          <path d={path} fill="none" stroke={props.big ? 'var(--accent)' : 'var(--muted)'} strokeWidth={props.big ? 2 : 1.5} strokeLinejoin="round" strokeLinecap="round" />
          <circle cx={lastX} cy={lastY} r={props.big ? 3 : 2} fill={props.big ? 'var(--accent)' : 'var(--muted)'} />
        </svg>
      )}
      <div className="small faint" style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
        <span>{valid.length > 0 ? new Date(valid[0].ts).toLocaleTimeString() : ''}</span>
        <span>{props.unit}</span>
        <span>{valid.length > 0 ? new Date(valid[valid.length - 1].ts).toLocaleTimeString() : ''}</span>
      </div>
    </div>
  );
}

export function MonitoringPage(): ReactNode {
  const app = useApp();
  const selected = app.selected!;
  const server = selected.server;
  const runtime = selected.runtime;
  const [range, setRange] = useState('3600000');

  const data = useLoad<MonitoringResponse>(() => apiGet(`/api/servers/${server.id}/monitoring?range=${range}`), [server.id, range], { pollMs: 10_000 });

  const history = data.data?.history ?? [];
  const latest = data.data?.latest ?? null;
  const net = data.data?.network ?? null;
  const running = runtime.status === 'online' || runtime.status === 'starting';
  const isBedrock = server.type === 'bedrock';

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-title">Monitoring</div>
          <div className="page-sub">Real samples recorded by the Noma service while the server runs. The page refreshes every 10 seconds. Older samples are removed automatically.</div>
        </div>
        <div className="page-actions">
          {RANGES.map((r) => (
            <button key={r.id} className={`btn small ${range === r.id ? 'selected' : ''}`} onClick={() => setRange(r.id)}>
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {data.error ? <ErrorNote message={data.error} onRetry={() => void data.reload()} /> : null}
      {!running && history.length === 0 ? (
        <Notice level="info">
          <span className="small">The server is offline and has no samples for this time range. Start the server to collect CPU, RAM, player and TPS history.</span>
        </Notice>
      ) : null}

      <Card title="Current values" subtitle={latest ? `Last sample at ${when(new Date(latest.ts).toISOString())}` : 'No sample recorded yet'}>
        <div className="stats-row">
          <Stat label="CPU" value={latest?.cpuPercent !== null && latest?.cpuPercent !== undefined ? `${latest.cpuPercent.toFixed(1)}%` : '—'} hint="of this computer" />
          <Stat label="RAM" value={latest?.ramMb !== null && latest?.ramMb !== undefined ? `${Math.round(latest.ramMb)} MB` : '—'} hint={isBedrock ? 'process memory' : `limit ${formatBytes(server.memoryMb * 1024 * 1024)}`} />
          <Stat label="Disk" value={latest?.diskMb !== null && latest?.diskMb !== undefined ? formatBytes(latest.diskMb * 1024 * 1024) : '—'} hint="server folder" />
          <Stat label="Players" value={latest?.players !== null && latest?.players !== undefined ? String(latest.players) : String(runtime.playersOnline.length)} hint="online now" />
          <Stat label="TPS" value={latest?.tps !== null && latest?.tps !== undefined ? latest.tps.toFixed(1) : runtime.tps !== null ? runtime.tps.toFixed(1) : '—'} hint={isBedrock ? 'not reported by Bedrock' : 'Paper/Purpur only'} />
          <Stat label="Uptime" value={runtime.uptimeSeconds !== null ? formatDuration(Math.max(0, Math.round(runtime.uptimeSeconds))) : '—'} hint={running ? 'current run' : 'server offline'} />
          <Stat label="Restarts" value={server.restartCount} hint="total" />
          <Stat label="Crashes" value={server.crashCount} hint="total" />
        </div>
      </Card>

      <div className="grid2">
        <Card title="History" subtitle="CPU usage is shown larger. The compact charts use the same real samples.">
          <div className="col gap16">
            <Chart
              big
              title="CPU usage"
              unit="%"
              current={latest?.cpuPercent !== null && latest?.cpuPercent !== undefined ? `${latest.cpuPercent.toFixed(1)}%` : '—'}
              points={history.map((s) => ({ ts: s.ts, value: s.cpuPercent }))}
            />
            <div className="col gap12">
              <Chart
                title="RAM usage"
                unit="MB"
                current={latest?.ramMb !== null && latest?.ramMb !== undefined ? `${Math.round(latest.ramMb)} MB` : '—'}
                points={history.map((s) => ({ ts: s.ts, value: s.ramMb }))}
              />
              <Chart
                title="Players online"
                unit="players"
                current={String(latest?.players ?? runtime.playersOnline.length)}
                points={history.map((s) => ({ ts: s.ts, value: s.players }))}
              />
              <Chart
                title="TPS"
                unit="ticks per second"
                current={latest?.tps !== null && latest?.tps !== undefined ? latest.tps.toFixed(1) : '—'}
                points={history.map((s) => ({ ts: s.ts, value: s.tps }))}
              />
            </div>
          </div>
        </Card>
        <div>
          <Card title="Network" subtitle="Counters reported by the operating system for this computer.">
            {net ? (
              <dl className="kv">
                <dt>Received since start</dt>
                <dd className="mono">{formatBytes(net.rxBytes)}</dd>
                <dt>Sent since start</dt>
                <dd className="mono">{formatBytes(net.txBytes)}</dd>
              </dl>
            ) : (
              <p className="muted small" style={{ marginTop: 0 }}>
                Network counters are not available on this operating system.
              </p>
            )}
            <p className="small faint" style={{ marginBottom: 0 }}>
              These numbers are for the whole computer (all programs), not only Minecraft. Per-server traffic is not reported by the operating system reliably.
            </p>
          </Card>
          <Card title="How is the data collected?">
            <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
              <li>CPU and RAM are read from the operating system for the {isBedrock ? 'Bedrock server (bedrock_server) process' : 'Java process'} that runs this server.</li>
              <li>Players {!isBedrock ? 'and TPS are ' : 'are '}read from the real server output{isBedrock ? '.' : ' (TPS is only reported by Paper and Purpur).'}</li>
              <li>Disk usage is the size of the server folder.</li>
              <li>Samples are stored in the local Noma database and kept for recent history only.</li>
              <li>No value on this page is simulated or estimated when a source is missing: it shows "—".</li>
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}
