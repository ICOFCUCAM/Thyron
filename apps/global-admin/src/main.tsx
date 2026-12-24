import '@thyron/ui/styles.css';
import './app.css';
import { createApiClient, createAuth, loadRuntimeConfig, safeReturnPath, startPageSpeed } from '@thyron/web-core';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App.js';
import { prefetchCatalogue } from './i18n/catalogues.js';
import { browserTimeZone, staffLocale } from './i18n/locale.js';

/**
 * Start-up: the deployment's runtime configuration (/config.json: the API,
 * THYRON's staff identity provider and this console's client id), the
 * sign-in (completing the redirect at /auth/callback), then the console.
 * Nothing about a country, a customer or an identity provider is built in.
 */
async function start() {
  const root = createRoot(document.getElementById('root')!);
  // The browser's language's catalogue (French and Arabic are separate chunks) loads while the configuration does.
  const zone = browserTimeZone();
  if (zone) prefetchCatalogue(staffLocale([], null, zone).language);
  try {
    const config = await loadRuntimeConfig();
    startPageSpeed({ app: 'global-admin', apiBaseUrl: config.apiBaseUrl, enabled: config.rum === true });
    const auth = createAuth(config);
    const api = createApiClient({ baseUrl: config.apiBaseUrl, getAccessToken: auth.getAccessToken, onTokenExpired: auth.renew });
    let returnTo: string | null = null;
    try {
      returnTo = await auth.initialise(location.href);
    } catch {
      // A failed callback: the sign-in state carries its code, and the sign-in page shows it.
    }
    if (returnTo !== null) history.replaceState(null, '', safeReturnPath(returnTo));
    const timeZone = browserTimeZone();
    if (!timeZone) throw new Error('the browser reports no time zone');
    root.render(<StrictMode><App auth={auth} api={api} timeZone={timeZone} /></StrictMode>);
  } catch (e) {
    // Before the catalogues are available: a plain, static message (no inline styles or scripts).
    const p = document.createElement('p');
    p.setAttribute('role', 'alert');
    p.className = 'ga-startup-error';
    p.textContent = `The THYRON staff console could not start: ${e instanceof Error ? e.message : 'unknown error'}.`;
    document.getElementById('root')!.replaceChildren(p);
    root.unmount();
  }
}

void start();
