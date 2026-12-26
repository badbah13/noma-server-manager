import { Component, StrictMode, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';

/** Catches render errors in the React tree and hands them to the plain-DOM fatal screen. */
class AppErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    const text = `${error instanceof Error ? error.stack || error.message : String(error)}\n${info.componentStack ?? ''}`;
    if (window.__nomaShowFatal) window.__nomaShowFatal(text);
  }

  render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <StrictMode>
      <AppErrorBoundary>
        <App />
      </AppErrorBoundary>
    </StrictMode>,
  );
} else if (window.__nomaShowFatal) {
  window.__nomaShowFatal(new Error('The #root element is missing from index.html.'));
}
