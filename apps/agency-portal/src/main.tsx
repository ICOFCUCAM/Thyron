import '@thyron/ui/styles.css';
import './styles/app.css';
import { createApiClient, createAuth, loadRuntimeConfig, registerShellWorker, startPageSpeed, type ApiError } from '@thyron/web-core';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App, BootFailure } from './app/App.js';
import { createSignal } from './app/signal.js';
import { workspaceStore } from './app/workspace-store.js';

async function start(root: HTMLElement) {
  const reactRoot = createRoot(root);
  let config;
  try {
    config = await loadRuntimeConfig();
  } catch (error) {
    reactRoot.render(<StrictMode><BootFailure error={error} /></StrictMode>);
    return;
  }
  startPageSpeed({ app: 'agency-portal', apiBaseUrl: config.apiBaseUrl, enabled: config.rum === true });
  const auth = createAuth(config);
  const mfaRequired = createSignal<ApiError | null>(null);
  const api = createApiClient({
    baseUrl: config.apiBaseUrl,
    getAccessToken: () => auth.getAccessToken(),
    onTokenExpired: () => auth.renew(),
    onMfaRequired: (e) => mfaRequired.set(e),
    getWorkspaceId: () => workspaceStore.get(),
  });
  // Completes the sign-in on /auth/callback (and says where to go); elsewhere marks the session signed out.
  let returnTo: string | null = null;
  let callbackError: unknown = null;
  try {
    returnTo = await auth.initialise(location.href);
  } catch (e) {
    callbackError = e;
  }
  reactRoot.render(
    <StrictMode>
      <App auth={auth} api={api} mfaRequired={mfaRequired} returnTo={returnTo} callbackError={callbackError} />
    </StrictMode>,
  );
}

void start(document.getElementById('root')!);
// Installable on phones and tablets: the shell service worker (static files only; never config, API or tokens).
if (import.meta.env.PROD) void registerShellWorker();
