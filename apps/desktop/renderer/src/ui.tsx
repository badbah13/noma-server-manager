import { useEffect, useState, type ReactNode, type CSSProperties } from 'react';
import type { ConnectivityTestResult } from '@noma/shared';
import { Icon } from './icons';

// ------------------------------------------------------------------ toasts

export function toast(message: string, kind: 'info' | 'success' | 'error' = 'info'): void {
  window.dispatchEvent(new CustomEvent('noma-toast', { detail: { message, kind } }));
}

export function ToastHost(): ReactNode {
  const [items, setItems] = useState<Array<{ id: number; message: string; kind: string }>>([]);
  useEffect(() => {
    let next = 1;
    const onToast = (e: Event) => {
      const detail = (e as CustomEvent<{ message: string; kind: string }>).detail;
      const id = next++;
      setItems((prev) => [...prev.slice(-3), { id, message: detail.message, kind: detail.kind }]);
      setTimeout(() => setItems((prev) => prev.filter((i) => i.id !== id)), 4200);
    };
    window.addEventListener('noma-toast', onToast);
    return () => window.removeEventListener('noma-toast', onToast);
  }, []);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {items.map((i) => (
        <div key={i.id} className={`toast ${i.kind}`}>
          {i.message}
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ buttons

export function Btn(props: {
  children: ReactNode;
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  variant?: 'default' | 'primary' | 'danger' | 'ghost';
  disabled?: boolean;
  small?: boolean;
  title?: string;
  type?: 'button' | 'submit';
  style?: CSSProperties;
  className?: string;
}): ReactNode {
  const cls = ['btn', props.variant && props.variant !== 'default' ? props.variant : '', props.small ? 'small' : '', props.className ?? ''].filter(Boolean).join(' ');
  return (
    <button type={props.type ?? 'button'} className={cls} onClick={props.onClick} disabled={props.disabled} title={props.title} style={props.style}>
      {props.children}
    </button>
  );
}

// ------------------------------------------------------------------ layout blocks

export function Card(props: { title?: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; style?: CSSProperties }): ReactNode {
  return (
    <section className={`card ${props.className ?? ''}`} style={props.style}>
      {props.title !== undefined || props.actions !== undefined ? (
        <div className="card-head">
          <div>
            {props.title !== undefined ? <div className="card-title">{props.title}</div> : null}
            {props.subtitle !== undefined ? <div className="card-sub">{props.subtitle}</div> : null}
          </div>
          {props.actions ? <div className="row gap8 wrap">{props.actions}</div> : null}
        </div>
      ) : null}
      <div className="card-body">{props.children}</div>
    </section>
  );
}

export function Badge(props: { level?: 'ok' | 'warn' | 'error' | 'info' | 'muted' | 'accent'; children: ReactNode; title?: string }): ReactNode {
  return (
    <span className={`badge ${props.level ?? 'muted'}`} title={props.title}>
      {props.children}
    </span>
  );
}

export function StatusBadge(props: { status: string }): ReactNode {
  const labels: Record<string, string> = {
    online: 'Online',
    starting: 'Starting',
    stopping: 'Stopping',
    stopped: 'Offline',
    crashed: 'Crashed',
    installing: 'Installing',
    install_failed: 'Install failed',
  };
  const state = ['online', 'starting', 'stopping', 'crashed', 'installing', 'install_failed'].includes(props.status) ? props.status : 'stopped';
  const tone = state === 'online' ? 'ok' : ['crashed', 'install_failed'].includes(state) ? 'error' : ['starting', 'stopping', 'installing'].includes(state) ? 'warn' : 'muted';
  return (
    <span className={`badge ${tone}`}>
      <span className={`sblock ${state}`} />
      {labels[props.status] ?? props.status}
    </span>
  );
}

/** Small square state mark used outside StatusBadge. */
export function StatusBlock(props: { status: string }): ReactNode {
  const state = ['online', 'starting', 'stopping', 'crashed', 'installing', 'install_failed'].includes(props.status) ? props.status : 'stopped';
  return <span className={`sblock ${state}`} />;
}

export function Stat(props: { label: string; value: ReactNode; hint?: ReactNode }): ReactNode {
  return (
    <div className="stat">
      <div className="stat-label">{props.label}</div>
      <div className="stat-value">{props.value}</div>
      {props.hint ? <div className="stat-hint">{props.hint}</div> : null}
    </div>
  );
}

export function Empty(props: { title: ReactNode; children?: ReactNode }): ReactNode {
  return (
    <div className="empty">
      <div className="empty-title">{props.title}</div>
      {props.children ? <div className="empty-body">{props.children}</div> : null}
    </div>
  );
}

export function Spinner(props: { label?: string }): ReactNode {
  return (
    <div className="spinner-row">
      <span className="spinner" />
      {props.label ? <span className="muted">{props.label}</span> : null}
    </div>
  );
}

export function ErrorNote(props: { message: string; onRetry?: () => void }): ReactNode {
  return (
    <div className="error-note" role="alert">
      <div className="grow">{props.message}</div>
      {props.onRetry ? (
        <Btn small onClick={props.onRetry}>
          Try again
        </Btn>
      ) : null}
    </div>
  );
}

export function Notice(props: { level?: 'info' | 'warn' | 'error' | 'ok'; children: ReactNode }): ReactNode {
  return <div className={`notice ${props.level ?? 'info'}`}>{props.children}</div>;
}

// ------------------------------------------------------------------ forms

export function Field(props: { label: ReactNode; hint?: ReactNode; children: ReactNode; style?: CSSProperties }): ReactNode {
  return (
    <label className="field" style={props.style}>
      <span className="field-label">{props.label}</span>
      {props.children}
      {props.hint ? <span className="field-hint">{props.hint}</span> : null}
    </label>
  );
}

export function Toggle(props: { checked: boolean; onChange: (value: boolean) => void; label?: ReactNode; disabled?: boolean }): ReactNode {
  return (
    <label className={`toggle ${props.disabled ? 'disabled' : ''}`}>
      <input type="checkbox" checked={props.checked} onChange={(e) => props.onChange(e.target.checked)} disabled={props.disabled} />
      <span className="toggle-track">
        <span className="toggle-thumb" />
      </span>
      {props.label ? <span className="toggle-label">{props.label}</span> : null}
    </label>
  );
}

export function Tabs<T extends string>(props: { tabs: Array<{ id: T; label: ReactNode }>; active: T; onChange: (id: T) => void }): ReactNode {
  return (
    <div className="tabs" role="tablist">
      {props.tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={props.active === t.id} className={`tab ${props.active === t.id ? 'active' : ''}`} onClick={() => props.onChange(t.id)}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ modal

export function Modal(props: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; width?: number }): ReactNode {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props]);
  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="modal" style={{ width: props.width ?? 560 }} role="dialog" aria-modal="true">
        <div className="modal-head">
          <div className="modal-title">{props.title}</div>
          <button className="icon-btn" onClick={props.onClose} aria-label="Close">
            <Icon.X />
          </button>
        </div>
        <div className="modal-body">{props.children}</div>
        {props.footer ? <div className="modal-foot">{props.footer}</div> : null}
      </div>
    </div>
  );
}

export function CopyBtn(props: { text: string; label?: string; small?: boolean }): ReactNode {
  const [copied, setCopied] = useState(false);
  return (
    <Btn
      small={props.small ?? true}
      onClick={() => {
        void window.noma?.copy(props.text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      title="Copy to clipboard"
    >
      {copied ? 'Copied' : (props.label ?? 'Copy')}
    </Btn>
  );
}

/**
 * Result of a real external connectivity test. Reachable, not reachable and unverified each have
 * their own wording and colour, so an unverified test never looks like a success.
 */
export function TestResult(props: { result: ConnectivityTestResult }): ReactNode {
  const { status, detail, latencyMs, target, checkedAt, causes } = props.result;
  const tone = status === 'reachable' ? 'ok' : status === 'not_reachable' ? 'error' : 'warn';
  const text = status === 'reachable' ? 'Publicly reachable' : status === 'not_reachable' ? 'Not reachable from the internet' : 'External connectivity could not be verified';
  return (
    <div className={`notice ${tone}`}>
      <div className="row gap8 align-start">
        <span className="check-icon">{status === 'reachable' ? <Icon.Check /> : status === 'not_reachable' ? <Icon.X /> : <Icon.Alert />}</span>
        <div className="grow">
          <strong>{text}</strong>
          <div className="small">{detail}</div>
          {target ? (
            <div className="small faint mono" style={{ marginTop: 4 }}>
              {target}
              {latencyMs !== null ? ` · ${latencyMs} ms` : ''} · {when(checkedAt)}
            </div>
          ) : null}
          {causes.length > 0 ? (
            <div className="small" style={{ marginTop: 8 }}>
              Possible causes:
              <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                {causes.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** Formats an ISO timestamp in the user's locale, or a dash when missing. */
export function when(iso: string | null | undefined): string {
  if (!iso) return '—';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return String(iso);
  return new Date(t).toLocaleString();
}
