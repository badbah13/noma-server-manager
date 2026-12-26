/*
 * Fatal error fallback for the renderer. This is a plain script (no React) so it still works when
 * the React application fails before or during its first render. It shows a visible screen with
 * Retry, Reload application, Open logs and Copy error. Sensitive tokens are removed from details.
 */
(function () {
  'use strict';
  var shown = false;
  var ready = false;

  function clean(value) {
    var text = String(value == null ? '' : value);
    text = text.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]');
    text = text.replace(/\b[a-f0-9]{32,}\b/gi, '[redacted]');
    return text.length > 8000 ? text.slice(0, 8000) + '\n...' : text;
  }

  function formatError(error) {
    if (!error) return 'Unknown error';
    if (typeof error === 'string') return clean(error);
    if (error && (error.stack || error.message)) return clean(error.stack || error.message);
    try {
      return clean(JSON.stringify(error));
    } catch (_e) {
      return clean(String(error));
    }
  }

  function make(tag, styles, text) {
    var node = document.createElement(tag);
    if (styles) {
      for (var key in styles) {
        if (Object.prototype.hasOwnProperty.call(styles, key)) node.style[key] = styles[key];
      }
    }
    if (text != null) node.textContent = text;
    return node;
  }

  function makeButton(label, primary, onClick) {
    var styles = {
      fontFamily: 'inherit',
      fontSize: '13px',
      fontWeight: '500',
      padding: '8px 14px',
      borderRadius: '8px',
      border: primary ? '1px solid #1f6feb' : '1px solid #30363d',
      background: primary ? '#1f6feb' : '#21262d',
      color: '#e6edf3',
      cursor: 'pointer',
    };
    var btn = make('button', styles, label);
    btn.type = 'button';
    btn.addEventListener('click', onClick);
    return btn;
  }

  function showFatal(error) {
    if (shown || ready) return;
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', function () {
        showFatal(error);
      });
      return;
    }
    shown = true;
    var existing = document.getElementById('noma-fatal');
    if (existing) existing.remove();
    var details = formatError(error);

    var overlay = make('div', {
      position: 'fixed',
      inset: '0',
      zIndex: '2147483647',
      background: '#0f1211',
      color: '#e6edf3',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '24px',
      overflow: 'auto',
      fontFamily: '"Segoe UI", "IBM Plex Sans", system-ui, sans-serif',
    });
    overlay.id = 'noma-fatal';
    overlay.setAttribute('role', 'alert');

    var card = make('div', {
      width: '100%',
      maxWidth: '640px',
      background: '#161b22',
      border: '1px solid #2a323d',
      borderRadius: '12px',
      padding: '26px',
      boxSizing: 'border-box',
    });

    var brand = make('div', {
      width: '36px',
      height: '36px',
      borderRadius: '9px',
      background: '#2a323d',
      color: '#e6edf3',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      fontWeight: '600',
      fontSize: '18px',
      marginBottom: '14px',
    }, 'N');

    var title = make('h1', { fontSize: '21px', margin: '0 0 8px', fontWeight: '600' }, "Noma Server Manager couldn't load");
    var message = make('p', { fontSize: '13px', lineHeight: '1.5', margin: '0 0 16px', color: '#9aa4b2' },
      'The interface stopped with an unexpected error. Your servers and data are safe. Try again, or reload the application.');

    var detailBox = make('details', { marginBottom: '18px' });
    var summary = make('summary', { fontSize: '12px', cursor: 'pointer', color: '#9aa4b2' }, 'Developer details');
    var pre = make('pre', {
      margin: '8px 0 0',
      padding: '10px',
      background: '#0d1117',
      border: '1px solid #2a323d',
      borderRadius: '8px',
      fontSize: '11px',
      lineHeight: '1.45',
      whiteSpace: 'pre-wrap',
      wordBreak: 'break-word',
      maxHeight: '220px',
      overflow: 'auto',
    }, details);
    detailBox.appendChild(summary);
    detailBox.appendChild(pre);

    var actions = make('div', { display: 'flex', flexWrap: 'wrap', gap: '8px' });
    var retry = makeButton('Retry', true, function () {
      window.location.reload();
    });
    var reload = makeButton('Reload application', false, function () {
      if (window.noma && typeof window.noma.reloadApp === 'function') {
        window.noma.reloadApp().catch(function () {
          window.location.reload();
        });
      } else {
        window.location.reload();
      }
    });
    var logs = makeButton('Open logs', false, function () {
      if (window.noma && typeof window.noma.openLogs === 'function') {
        window.noma.openLogs().catch(function () {});
      }
    });
    var copyLabel = 'Copy error';
    var copyBtn = makeButton(copyLabel, false, function () {
      if (window.noma && typeof window.noma.copy === 'function') {
        window.noma.copy(details).then(function () {
          copyBtn.textContent = 'Copied';
          setTimeout(function () {
            copyBtn.textContent = copyLabel;
          }, 1600);
        }).catch(function () {});
      }
    });
    actions.appendChild(retry);
    actions.appendChild(reload);
    actions.appendChild(logs);
    actions.appendChild(copyBtn);

    card.appendChild(brand);
    card.appendChild(title);
    card.appendChild(message);
    card.appendChild(detailBox);
    card.appendChild(actions);
    overlay.appendChild(card);

    var root = document.getElementById('root');
    if (root) root.style.display = 'none';
    document.body.appendChild(overlay);
  }

  window.__nomaShowFatal = showFatal;
  window.__nomaReady = function () {
    ready = true;
  };

  window.addEventListener('error', function (event) {
    if (ready || shown) return;
    var payload = (event && event.error) || (event && event.message);
    if (!payload) return;
    showFatal(payload);
  });

  window.addEventListener('unhandledrejection', function (event) {
    if (ready || shown) return;
    var reason = event && event.reason;
    showFatal(reason ? reason : 'Unhandled promise rejection');
  });
})();
