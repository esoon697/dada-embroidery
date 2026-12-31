import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { initializeTheme } from './lib/theme';
import './styles.css';
import './workbench.css';
import './home.css';
import './motion.css';

declare const __BROWSER_HOST__: boolean;

async function bootstrap(): Promise<void> {
  initializeTheme();
  if (__BROWSER_HOST__ && !window.aemb) {
    const { installBrowserHost } = await import('./dev/browserHost');
    installBrowserHost();
  }
  const container = document.getElementById('root');
  if (!container) throw new Error('Missing #root container in index.html');
  createRoot(container).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void bootstrap();
