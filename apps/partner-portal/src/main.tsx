import '@thyron/ui/styles.css';
import './app.css';
import { createApiClient, createAuth, loadRuntimeConfig, registerShellWorker, startPageSpeed } from '@thyron/web-core';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';

// The runtime configuration (/config.json) names the API and the partners' own sign-in service; nothing is compiled in.
async function start(root: HTMLElement) {
  const reactRoot = createRoot(root);
  const config = await loadRuntimeConfig();
  startPageSpeed({ app: 'partner-portal', apiBaseUrl: config.apiBaseUrl, enabled: config.rum === true });
  const auth = createAuth(config);
  const api = createApiClient({ baseUrl: config.apiBaseUrl, getAccessToken: () => auth.getAccessToken(), onTokenExpired: () => auth.renew() });
  try { await auth.initialise(location.href); } catch { /* the sign-in page shows the state */ }
  reactRoot.render(<StrictMode><App auth={auth} api={api} /></StrictMode>);
}

void start(document.getElementById('root')!).catch(() => {
  document.getElementById('root')!.textContent = 'THYRON';
});
if (import.meta.env.PROD) void registerShellWorker();
