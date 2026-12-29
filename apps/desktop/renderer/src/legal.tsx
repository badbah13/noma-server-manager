import { useState, type ReactNode } from 'react';
import type { LegalDocument, LegalGateState } from '@noma/shared';
import { Btn, ErrorNote, Notice } from './ui';

export function LegalDocumentContent({ document }: { document: LegalDocument }): ReactNode {
  return (
    <div className="legal-doc">
      <div className="row between gap8 wrap" style={{ marginBottom: 4, alignItems: 'baseline' }}>
        <div style={{ fontWeight: 600, fontSize: 15 }}>{document.title}</div>
        <span className="small faint">
          Version {document.version} · Updated {document.updated}
        </span>
      </div>
      <p className="small muted" style={{ marginTop: 0 }}>
        {document.summary}
      </p>
      {document.sections.map((section, i) => (
        <section key={i} style={{ marginBottom: 10 }}>
          <div style={{ fontWeight: 500, marginBottom: 2 }}>{section.heading}</div>
          {section.paragraphs.map((paragraph, j) => (
            <p key={j} className="small" style={{ margin: '0 0 6px', lineHeight: 1.55 }}>
              {paragraph}
            </p>
          ))}
        </section>
      ))}
    </div>
  );
}

export function LegalGateScreen(props: { state: LegalGateState; onAccept: () => Promise<void> }): ReactNode {
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [declined, setDeclined] = useState(false);

  const accept = async () => {
    if (!checked || busy) return;
    setBusy(true);
    setError(null);
    try {
      await props.onAccept();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const decline = () => {
    setDeclined(true);
    setChecked(false);
    setError(null);
  };

  if (declined) {
    return (
      <div className="legal-gate">
        <div className="legal-gate-box" style={{ maxWidth: 580 }}>
          <div className="row gap8" style={{ marginBottom: 14 }}>
            <div className="brand-mark">N</div>
            <div>
              <div className="brand-name">Noma Server Manager</div>
              <div className="brand-sub">Terms of Use and Privacy Policy</div>
            </div>
          </div>
          <h1 style={{ fontSize: 20, marginBottom: 10 }}>Noma Server Manager cannot be used yet</h1>
          <Notice level="error">
            <span>
              You declined the Terms of Use and Privacy Policy. Noma Server Manager cannot be used without accepting both documents.
            </span>
          </Notice>
          <p style={{ marginTop: 0 }}>
            Nothing was deleted. Your data, servers, worlds and settings are still on this computer.
          </p>
          <p className="small muted">You can open the documents again, read them, and accept them at any time.</p>
          <div className="row gap8 wrap" style={{ marginTop: 16 }}>
            <Btn variant="primary" onClick={() => setDeclined(false)}>
              Open the documents again
            </Btn>
            <Btn onClick={() => window.close()}>Close Noma</Btn>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="legal-gate">
      <div className="legal-gate-box">
        <div className="row gap8" style={{ marginBottom: 10 }}>
          <div className="brand-mark">N</div>
          <div>
            <div className="brand-name">Noma Server Manager</div>
            <div className="brand-sub">Free, open source, local-first</div>
          </div>
        </div>
        <h1 style={{ fontSize: 22, marginBottom: 6 }}>Terms of Use and Privacy Policy</h1>
        <p style={{ marginTop: 0 }}>
          Noma is free, open source and runs on your own computer. It has no accounts, no cloud, no ads and no tracking. Please read and accept these two documents before you use Noma Server Manager.
        </p>
        <Notice level="info">
          <span className="small">
            Version {props.state.currentVersion}. If you already have Noma data from an older version, your data, servers and settings stay exactly as they are after you accept.
          </span>
        </Notice>

        <div className="legal-doc-grid">
          {props.state.documents.map((doc) => (
            <div className="legal-doc-panel" key={doc.id}>
              <LegalDocumentContent document={doc} />
            </div>
          ))}
        </div>

        {error ? <ErrorNote message={error} /> : null}

        <label className="checkbox-row legal-accept-check">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
            disabled={busy}
          />
          <span>
            I have read and accept the <strong>Terms of Use</strong> and the <strong>Privacy Policy</strong> (version {props.state.currentVersion}).
          </span>
        </label>
        <div className="row between gap8 wrap" style={{ marginTop: 16 }}>
          <Btn onClick={decline} disabled={busy}>
            Decline
          </Btn>
          <Btn variant="primary" onClick={() => void accept()} disabled={!checked || busy}>
            {busy ? 'Saving...' : 'Accept and continue'}
          </Btn>
        </div>
      </div>
    </div>
  );
}
