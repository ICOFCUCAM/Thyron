/**
 * Registers the shell service worker (/sw.js, written by the build; see
 * pwa/service-worker.js) so the application can be installed and its shell
 * opens without a network. Call once after start-up, in production builds.
 *
 * Never throws and never rejects: a browser without service workers, an
 * insecure origin or a failed registration leaves the application as it is.
 * The worker never sees a token (they stay in the page's memory) and never
 * stores the runtime configuration or any API response.
 */
export async function registerShellWorker(opts: { url?: string; container?: Pick<ServiceWorkerContainer, 'register'> | null } = {}): Promise<boolean> {
  const container = opts.container !== undefined ? opts.container
    : typeof navigator !== 'undefined' && 'serviceWorker' in navigator && globalThis.isSecureContext ? navigator.serviceWorker : null;
  if (!container) return false;
  try {
    await container.register(opts.url ?? '/sw.js', { scope: '/', type: 'classic', updateViaCache: 'none' });
    return true;
  } catch {
    return false;
  }
}
