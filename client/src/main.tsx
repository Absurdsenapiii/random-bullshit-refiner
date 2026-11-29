import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './styles.css';

async function start() {
  // The static demo site (vite build --mode pages) has no server: answer /api
  // requests inside the browser instead. Normal builds drop this branch.
  if (import.meta.env.VITE_RBR_BROWSER === '1') {
    const { installBrowserBackend } = await import('./browser/install.ts');
    await installBrowserBackend();
  }
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void start();
