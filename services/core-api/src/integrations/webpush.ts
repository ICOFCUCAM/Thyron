import { createCipheriv, createECDH, createHmac, createPrivateKey, createPublicKey, randomBytes, sign } from 'node:crypto';
import type { OutboundResponse, OutboundTransport } from './outbound';

/**
 * Web Push for critical alerts on phones (M21, D-43; review item 186).
 *
 *  - The message is encrypted for the device (RFC 8291, aes128gcm, RFC 8188)
 *    and the sender identifies itself with VAPID (RFC 8292). The VAPID key
 *    pair is generated at deployment (`npm run vapid-keys -w services/core-api`
 *    prints a new pair once) and given to the API as WEB_PUSH_VAPID_PUBLIC_KEY
 *    and WEB_PUSH_VAPID_PRIVATE_KEY: never committed, the private key only
 *    server-side. Without both, no push is sent.
 *  - The payload carries no customer content: only that something needs the
 *    person's attention and the notice's identifier. The app fetches the
 *    notice itself after sign-in (attentionPayload).
 */
export interface PushSubscriptionKeys { endpoint: string; p256dh: string; auth: string }
export interface VapidKeys { publicKey: string; privateKey: string; subject: string }

/** The only payload THYRON ever pushes. */
export function attentionPayload(notificationId: string): string {
  if (!/^[0-9a-f-]{36}$/i.test(notificationId)) throw new Error('a push names a notice id');
  return JSON.stringify({ type: 'thyron.attention', id: notificationId });
}

const b64u = (b: Buffer) => b.toString('base64url');
const unb64u = (s: string) => Buffer.from(s, 'base64url');
const hmac = (key: Buffer, data: Buffer) => createHmac('sha256', key).update(data).digest();

/** RFC 8291 §3.4 and RFC 8188 §2: one record, padded to hide the payload length's last bits. */
export function encryptPayload(payload: Buffer, uaPublicB64: string, authB64: string,
                               opts: { salt?: Buffer; asKeys?: { privateKey: Buffer; publicKey: Buffer } } = {}): Buffer {
  const uaPublic = unb64u(uaPublicB64);
  const auth = unb64u(authB64);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error('the device key is not an uncompressed P-256 point');
  if (auth.length !== 16) throw new Error('the device auth secret is not 16 bytes');
  const ecdh = createECDH('prime256v1');
  if (opts.asKeys) ecdh.setPrivateKey(opts.asKeys.privateKey); else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const prkKey = hmac(auth, shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]));
  const salt = opts.salt ?? randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01', 'binary')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01', 'binary')).subarray(0, 12);
  // Pad to a multiple of 32 bytes so payload lengths do not tell notices apart.
  const padTo = Math.ceil((payload.length + 1) / 32) * 32;
  const plain = Buffer.concat([payload, Buffer.from([2]), Buffer.alloc(padTo - payload.length - 1)]);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

/** RFC 8292: a JWT (ES256) for the push service's origin, valid 12 hours. */
export function vapidAuthorization(endpoint: string, keys: VapidKeys, now = Date.now()): string {
  const aud = new URL(endpoint).origin;
  const header = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(Buffer.from(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: keys.subject })));
  const pub = unb64u(keys.publicKey);
  const key = createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: keys.privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }, format: 'jwk' });
  const sig = sign('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${claims}.${b64u(sig)}, k=${keys.publicKey}`;
}

/** A new VAPID key pair, for deployment (never at run time, never committed). */
export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) };
}

/** Checks a configured pair belongs together (at start-up; errors name the variable, never the value). */
export function assertVapidKeys(k: VapidKeys): void {
  const pub = unb64u(k.publicKey);
  if (pub.length !== 65 || pub[0] !== 4) throw new Error('WEB_PUSH_VAPID_PUBLIC_KEY: must be an uncompressed P-256 public key (base64url)');
  if (unb64u(k.privateKey).length !== 32) throw new Error('WEB_PUSH_VAPID_PRIVATE_KEY: must be a P-256 private key (32 bytes, base64url)');
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(unb64u(k.privateKey));
  if (!ecdh.getPublicKey().equals(pub)) throw new Error('WEB_PUSH_VAPID_PRIVATE_KEY: does not match WEB_PUSH_VAPID_PUBLIC_KEY');
  if (!/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(k.subject)) throw new Error('WEB_PUSH_VAPID_SUBJECT: must be a mailto: or https: contact');
  createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }, format: 'jwk' });
}

export type PushOutcome = 'sent' | 'retry' | 'gone' | 'rejected';

/** Maps the push service's answer to the queue's outcome (notifications.record_push_attempt). */
export function pushOutcome(r: Pick<OutboundResponse, 'status'>): PushOutcome {
  if (r.status >= 200 && r.status < 300) return 'sent';
  if (r.status === 404 || r.status === 410) return 'gone';
  if (r.status === 429 || r.status >= 500 || r.status === 0) return 'retry';
  return 'rejected';
}

export class WebPushSender {
  constructor(private readonly keys: VapidKeys, private readonly transport: OutboundTransport) {
    assertVapidKeys(keys);
  }

  get publicKey(): string { return this.keys.publicKey; }

  async send(sub: PushSubscriptionKeys, notificationId: string, urgent: boolean): Promise<PushOutcome> {
    const body = encryptPayload(Buffer.from(attentionPayload(notificationId), 'utf8'), sub.p256dh, sub.auth);
    const r = await this.transport.post({ url: sub.endpoint, body, timeoutMs: 10_000, headers: {
      authorization: vapidAuthorization(sub.endpoint, this.keys), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream',
      ttl: '86400', urgency: urgent ? 'high' : 'normal',
    } });
    return pushOutcome(r);
  }
}
