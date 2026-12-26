import { useState, type ReactNode } from 'react';
import type { DiagnosticsReport, HealthCheck } from '@noma/shared';
import { apiGet, apiPost, errorText, useLoad } from '../api';
import { useApp } from '../app-context';
import { Badge, Btn, Card, ErrorNote, Modal, Notice, Spinner, toast, when } from '../ui';
import { Icon } from '../icons';

function LevelIcon(props: { level: HealthCheck['level'] }): ReactNode {
  if (props.level === 'ok') return <Icon.Check />;
  if (props.level === 'warn') return <Icon.Alert />;
  if (props.level === 'error') return <Icon.X />;
  return <Icon.Info />;
}

function color(level: HealthCheck['level']): string {
  if (level === 'ok') return 'var(--green)';
  if (level === 'warn') return 'var(--yellow)';
  if (level === 'error') return 'var(--red)';
  return 'var(--muted)';
}

export function HealthPage(): ReactNode {
  const app = useApp();
  const selected = app.selected!;
  const server = selected.server;
  const isBedrock = server.type === 'bedrock';
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<DiagnosticsReport | null>(null);
  const [runningDiag, setRunningDiag] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [crashAnalysis, setCrashAnalysis] = useState<{ reason: string; summary: string; details: string[]; tail: string[]; exitCode: number | null; at: string | null } | null>(null);
  const [crashBusy, setCrashBusy] = useState(false);

  const health = useLoad<{ checks: HealthCheck[]; checkedAt: string }>(() => apiGet(`/api/servers/${server.id}/health`, 60_000), [server.id, server.updatedAt, server.installed], { pollMs: 20_000 });

  const checks = health.data?.checks ?? [];
  const okCount = checks.filter((c) => c.level === 'ok').length;
  const warnCount = checks.filter((c) => c.level === 'warn').length;
  const errCount = checks.filter((c) => c.level === 'error').length;

  const analyzeCrash = async () => {
    setCrashBusy(true);
    setError(null);
    try {
      const res = await apiGet<{ reason: string; summary: string; details: string[]; tail: string[]; exitCode: number | null; at: string | null }>(`/api/servers/${server.id}/crash-analysis`, 60_000);
      setCrashAnalysis(res);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setCrashBusy(false);
    }
  };

  const runDiagnostics = async () => {
    setRunningDiag(true);
    setError(null);
    try {
      const res = await apiGet<DiagnosticsReport>(`/api/servers/${server.id}/diagnostics`, 90_000);
      setReport(res);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setRunningDiag(false);
    }
  };

  const createBackup = async () => {
    setBusy('backup');
    setError(null);
    try {
      await apiPost(`/api/servers/${server.id}/backups`, { name: 'Safety backup', note: 'Created from the health page' }, 20 * 60_000);
      toast('Backup created.', 'success');
      await health.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const acceptEula = async () => {
    setBusy('eula');
    setError(null);
    try {
      await apiPost(`/api/servers/${server.id}/eula`, { accepted: true });
      toast('EULA accepted.', 'success');
      await app.reloadServers();
      await health.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const actionFor = (check: HealthCheck): ReactNode => {
    if (check.level === 'ok') return null;
    if (check.id === 'eula' && !server.eulaAccepted) {
      return (
        <Btn small variant="primary" disabled={busy !== null} onClick={() => void acceptEula()}>
          Accept EULA
        </Btn>
      );
    }
    if (check.id === 'java' || check.id === 'java-arch' || check.id === 'ram') {
      return (
        <Btn small variant="primary" onClick={() => app.navigate('settings')}>
          {check.id === 'java' || check.id === 'java-arch' ? 'Select Compatible Java' : 'Open settings'}
        </Btn>
      );
    }
    if (check.id === 'backups') {
      return (
        <Btn small variant="primary" disabled={busy !== null} onClick={() => void createBackup()}>
          Create backup
        </Btn>
      );
    }
    if (check.id === 'port') {
      return (
        <Btn small variant="primary" onClick={() => app.navigate('network')}>
          Open network settings
        </Btn>
      );
    }
    if (check.id === 'mods') {
      return (
        <Btn small variant="primary" onClick={() => app.navigate('mods')}>
          Open mods
        </Btn>
      );
    }
    if (check.id === 'plugins') {
      return (
        <Btn small variant="primary" onClick={() => app.navigate('plugins')}>
          Open plugins
        </Btn>
      );
    }
    if (check.id === 'server-files' || check.id === 'process' || check.id === 'world' || check.id === 'crash') {
      return (
        <Btn small variant="primary" onClick={() => app.navigate('overview')}>
          Open overview
        </Btn>
      );
    }
    return null;
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-title">Health &amp; diagnostics</div>
          <div className="page-sub">
            {isBedrock
              ? 'Noma checks the real Bedrock server executable, disk, UDP port and backups. Checks refresh every 20 seconds.'
              : 'Noma checks the real server installation, Java, memory, disk, port, EULA and backups. Checks refresh every 20 seconds.'}
          </div>
        </div>
        <div className="row gap8 wrap">
          <Btn small onClick={() => void health.reload()} disabled={health.loading}>
            Refresh
          </Btn>
          <Btn small variant="primary" onClick={() => void runDiagnostics()} disabled={runningDiag}>
            {runningDiag ? 'Running diagnostics...' : 'Run Diagnostics'}
          </Btn>
        </div>
      </div>

      {error ? <ErrorNote message={error} /> : null}
      {health.error ? <ErrorNote message={health.error} onRetry={() => void health.reload()} /> : null}

      <Card
        title="Health checks"
        subtitle={health.data ? `Last checked at ${when(health.data.checkedAt)}` : 'Checking...'}
        actions={
          <>
            <Badge level="ok">
              <Icon.Check /> {okCount} OK
            </Badge>
            <Badge level="warn">
              <Icon.Alert /> {warnCount} warning{warnCount === 1 ? '' : 's'}
            </Badge>
            <Badge level="error">
              <Icon.X /> {errCount} error{errCount === 1 ? '' : 's'}
            </Badge>
          </>
        }
      >
        {health.loading && !health.data ? (
          <Spinner label="Running health checks..." />
        ) : checks.length === 0 ? (
          <Notice level="info">No health checks were returned.</Notice>
        ) : (
          <div className="col">
            {checks.map((c) => (
              <div key={c.id} className="check-row">
                <span className="check-icon" style={{ color: color(c.level) }} title={c.level}>
                  <LevelIcon level={c.level} />
                </span>
                <div className="grow">
                  <div className="check-title">{c.label}</div>
                  <div className="small muted">{c.detail}</div>
                  {c.hint ? <div className="small" style={{ color: c.level === 'error' ? 'var(--red)' : c.level === 'warn' ? 'var(--yellow)' : 'var(--muted)', marginTop: 2 }}>{c.hint}</div> : null}
                </div>
                {actionFor(c)}
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card title="What the checks mean">
        <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
          <li>
            <strong style={{ color: 'var(--green)' }}>OK</strong>: the check passed with real data from this computer or the server folder.
          </li>
          <li>
            <strong style={{ color: 'var(--yellow)' }}>Warning</strong>: the server can usually run, but something should be fixed (for example: no recent backup, low disk space, possible mod incompatibility).
          </li>
          <li>
            <strong style={{ color: 'var(--red)' }}>Error</strong>: the server cannot start or run correctly until this is fixed (for example: {
              isBedrock ? 'bedrock_server.exe missing, port in use, server files missing' : 'Java missing, EULA not accepted, port in use, server files missing'
            }).
          </li>
        </ul>
      </Card>

      <Card title="Crash helper" subtitle="Reads the server log and shows the likely cause in plain language.">
        <div className="row gap8 wrap" style={{ marginBottom: 8 }}>
          <Btn small variant="primary" disabled={crashBusy} onClick={() => void analyzeCrash()}>
            {crashBusy ? 'Analyzing...' : 'Analyze last crash'}
          </Btn>
        </div>
        {crashAnalysis ? (
          <div className="col gap8">
            <Notice level={crashAnalysis.reason === 'unknown' ? 'warn' : 'error'}>
              <strong>{crashAnalysis.summary}</strong>
              {crashAnalysis.at ? <div className="small muted">At {when(crashAnalysis.at)} · exit code {crashAnalysis.exitCode ?? 'unknown'}</div> : null}
            </Notice>
            {crashAnalysis.details.length > 0 ? (
              <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
                {crashAnalysis.details.map((d, i) => <li key={i}>{d}</li>)}
              </ul>
            ) : null}
            {crashAnalysis.tail.length > 0 ? (
              <pre className="mono" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: '30vh', overflow: 'auto', background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: 12, margin: 0, fontSize: 12 }}>
                {crashAnalysis.tail.join('\n')}
              </pre>
            ) : null}
          </div>
        ) : (
          <p className="small muted" style={{ margin: 0 }}>No analysis yet. Click the button after a crash or unexpected stop.</p>
        )}
      </Card>

      {report ? (
        <Modal
          title="Diagnostics report"
          onClose={() => setReport(null)}
          width={820}
          footer={
            <>
              <Btn onClick={() => void window.noma?.copy(report.text)}>Copy diagnostic information</Btn>
              <Btn variant="primary" onClick={() => setReport(null)}>
                Close
              </Btn>
            </>
          }
        >
          <p className="small muted" style={{ marginTop: 0 }}>
            Created at {when(report.createdAt)}. Share this text when you ask for help.
          </p>
          <pre className="mono" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: '55vh', overflow: 'auto', background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: 12, margin: 0, fontSize: 12 }}>
            {report.text}
          </pre>
        </Modal>
      ) : null}
    </>
  );
}
