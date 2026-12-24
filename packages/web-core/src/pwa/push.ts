/**
 * Web Push on this device (M21, D-43): subscribes with the deployment's public
 * VAPID key and returns what the API stores (POST /notifications/push/devices).
 * The page also gives the worker the two interface words it shows, in the
 * person's language: a push itself carries only an identifier.
 */
export interface PushRegistration { endpoint: string; keys: { p256dh: string; auth: string } }

type Registration = Pick<ServiceWorkerRegistration, 'pushManager'> & { active?: Pick<ServiceWorker, 'postMessage'> | null };

export function pushSupported(g: { navigator?: Navigator; PushManager?: unknown; Notification?: unknown; isSecureContext?: boolean } = globalThis as never): boolean {
  return !!g.isSecureContext && !!g.navigator && 'serviceWorker' in g.navigator && !!g.PushManager && !!g.Notification;
}

function b64uDecode(s: string): Uint8Array {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

function b64uEncode(buf: ArrayBuffer | null): string {
  if (!buf) return '';
  let s = '';
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Asks the browser for a push subscription (after the person's own choice, which shows the browser's permission prompt). */
export async function subscribePush(registration: Registration, vapidPublicKey: string): Promise<PushRegistration> {
  const existing = await registration.pushManager.getSubscription();
  const sub = existing ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uDecode(vapidPublicKey) as BufferSource });
  return { endpoint: sub.endpoint, keys: { p256dh: b64uEncode(sub.getKey('p256dh')), auth: b64uEncode(sub.getKey('auth')) } };
}

/** Ends this device's subscription at the browser (the API's record is removed separately). */
export async function unsubscribePush(registration: Registration): Promise<void> {
  const sub = await registration.pushManager.getSubscription();
  if (sub) await sub.unsubscribe();
}

/** The words the worker shows for a push: the interface's own text, never a notice's. */
export function givePushText(registration: Registration, text: { title: string; body: string }): void {
  registration.active?.postMessage({ type: 'thyron.push-text', title: text.title, body: text.body });
}
