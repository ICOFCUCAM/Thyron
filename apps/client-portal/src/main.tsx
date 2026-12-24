import '@thyron/ui/styles.css';
import './styles/app.css';
import { loadRuntimeConfig, registerShellWorker, startPageSpeed } from '@thyron/web-core';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App.js';
import { BootFailure } from './app/BootFailure.js';
import { createRuntime } from './app/runtime.js';
import { preSessionSettings } from './lib/locale.js';
import { loadPreferences } from './lib/preferences.js';
import { prefetchCatalogue, SHIPPED_LANGUAGES } from './messages/index.js';

/**
 * Start-up: the deployment's /config.json, the sign-in callback if this is
 * one (the code and state leave the address bar), then the application.
 */
async function start(root: HTMLElement) {
  const view = createRoot(root);
  // The device's language's catalogue (French and Arabic are separate chunks) loads while the configuration does.
  prefetchCatalogue(preSessionSettings([...SHIPPED_LANGUAGES]).defaultLanguage);
  try {
    const config = await loadRuntimeConfig();
    startPageSpeed({ app: 'client-portal', apiBaseUrl: config.apiBaseUrl, enabled: config.rum === true });
    const runtime = createRuntime(config);
    const next = await runtime.auth.initialise(location.href);
    if (next) history.replaceState(null, '', next);
    // Signed in already: the language the user saved in this browser, before the first screen asks for it.
    prefetchCatalogue(loadPreferences(runtime.auth.getState().user?.subject ?? null).language);
    view.render(<StrictMode><App runtime={runtime} /></StrictMode>);
  } catch (e) {
    view.render(<StrictMode><BootFailure error={e} /></StrictMode>);
  }
}

void start(document.getElementById('root')!);
// Installable on phones and tablets: the shell service worker (static files only; never config, API or tokens).
if (import.meta.env.PROD) void registerShellWorker();
