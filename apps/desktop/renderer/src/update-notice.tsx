import type { ReactNode } from 'react';
import type { AppUpdateInfo } from '@noma/shared';
import { Btn, toast } from './ui';
import { Icon } from './icons';

/** Friendly notice for a newer Noma version. The user chooses to open the download or release page. */
export function UpdateNotice(props: { update: AppUpdateInfo; currentVersion: string }): ReactNode {
  const u = props.update;
  const hasDownload = Boolean(u.downloadUrl);
  const open = (kind: 'download' | 'page') => {
    void window.noma
      .openUpdate(kind)
      .then((ok) => {
        if (!ok) toast('Could not open the update link. Open the release page on GitHub instead.', 'error');
      })
      .catch(() => toast('Could not open the update link.', 'error'));
  };
  return (
    <div className="update-notice" role="status">
      <div className="update-notice-head">
        <span className="update-notice-icon">
          <Icon.Download />
        </span>
        <div className="grow">
          <div className="update-notice-title">Noma Server Manager {u.version} is available</div>
          <div className="small muted">
            You have version {props.currentVersion}. {u.title}
          </div>
          {u.notes ? <div className="update-notes small">{u.notes}</div> : <div className="small faint" style={{ marginTop: 6 }}>Open the release page to see the details.</div>}
          <div className="row gap8 wrap" style={{ marginTop: 10 }}>
            <Btn small variant="primary" onClick={() => open(hasDownload ? 'download' : 'page')}>
              {hasDownload ? 'Download update for Windows' : 'Open release page'}
            </Btn>
            {hasDownload ? (
              <Btn small onClick={() => open('page')}>
                View release page
              </Btn>
            ) : null}
          </div>
          <div className="small faint" style={{ marginTop: 6 }}>
            {hasDownload
              ? `${u.assetName ?? 'Setup exe'} opens in your browser. Noma does not install it or restart by itself.`
              : 'The release page opens in your browser.'}
          </div>
        </div>
      </div>
    </div>
  );
}
