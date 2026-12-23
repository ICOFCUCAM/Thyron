import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AppConfig } from '../config/config';
import {
  EmailEventRejected, EmailSendError, type EmailAdapter, type EmailDeliveryEvent, type EmailDeliveryStatus, type EmailEventReceiver,
  type EmailNotice, type EmailSendResult,
} from './notifications';

/**
 * The FlyttMail adapter for notification e-mail (M19, D-37), written to
 * FlyttMail's published contract (packages/api-contracts/openapi/
 * flyttmail-v1.yaml in its repository, v1.2):
 *
 *   * sending: `POST /v1/emails` with `Authorization: Bearer fm_live_…|fm_test_…`
 *     and an `Idempotency-Key` derived from the queued e-mail's id, so a
 *     retry (a lost answer, a crash after the hand-over) never sends twice;
 *     `202` (or `200`, a replay) answers `{object, id, status, scheduled_at}`;
 *     errors are `{error: {code, message, request_id, details?}}`; `429`
 *     carries `Retry-After` in seconds;
 *   * the text is the deployment's: a FlyttMail template (`template_id`,
 *     per kind if wanted) rendered with the notice's kind, severity, link
 *     and parameters (identifiers, codes, dates: never content). THYRON
 *     writes no wording of its own, in any language;
 *   * delivery reports: FlyttMail's webhooks, signed with the Standard
 *     Webhooks scheme (`webhook-id`, `webhook-timestamp`, `webhook-signature:
 *     v1,<base64 HMAC-SHA256 of "<id>.<timestamp>.<raw body>">`, keyed with the
 *     base64-decoded part of the `whsec_` secret, two space-separated entries
 *     during a rotation). Checked in constant time, within a timestamp
 *     tolerance; the database records each event id once (replay).
 *
 * The API key and the webhook secret are held in private fields, read from
 * their own variables, never logged and never part of an error.
 */
export interface FlyttMailSettings {
  /** The API's root, without `/v1` (https://mail.example). */
  apiUrl: string;
  /** The sender, `address` or `Name <address>`, on a domain verified in FlyttMail. */
  from: string;
  /** The template for every kind, and optional templates for some kinds. */
  templateId: string;
  templateIds: Record<string, string>;
  /** The client portal's address; the notice's path is added to it for the link. */
  portalUrl: string;
  timeoutMs: number;
  /** How far a webhook's timestamp may be from this clock (FlyttMail proposes 5 minutes). */
  toleranceSeconds: number;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** The idempotency key of one queued e-mail: the same on every attempt, unique per e-mail. */
export const idempotencyKey = (deliveryId: string) => `thyron-notification-${deliveryId}`;
/** The tag FlyttMail returns in every webhook of the message: which queued e-mail it is. */
export const DELIVERY_TAG = 'thyron_delivery';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EVENT_STATUS: Record<string, EmailDeliveryStatus> = {
  'email.sent': 'sent', 'email.delivered': 'delivered', 'email.delivery_delayed': 'delayed', 'email.delivery_uncertain': 'uncertain',
  'email.bounced': 'bounced', 'email.complained': 'complained', 'email.failed': 'failed', 'email.suppressed': 'suppressed', 'email.canceled': 'canceled',
};
/** Answers that are this deployment's configuration or FlyttMail's state, not the message's fault: retried. */
const RETRY_STATUS = new Set([401, 404, 408]);

/** Seconds from a Retry-After header (seconds or an HTTP date), or null. */
export function retryAfterSeconds(v: string | null, now = Date.now()): number | null {
  if (v === null || v.trim() === '') return null;
  if (/^\d+$/.test(v.trim())) return Math.min(Number(v.trim()), 86400);
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : Math.max(0, Math.min(Math.ceil((t - now) / 1000), 86400));
}

/** Addresses in a provider's text (an SMTP reply may quote the recipient) are not kept. */
const redact = (s: string) => s.replace(/[^\s<>()"',;:@]+@[^\s<>()"',;:@]+/g, '<address>');

function header(h: Record<string, string | string[] | undefined>, name: string): string | null {
  const v = h[name] ?? h[name.toLowerCase()];
  if (Array.isArray(v)) return v.length === 1 ? v[0]! : null;
  return typeof v === 'string' ? v : null;
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

/** A short, address-free summary of a report's type-specific object (contract: bounce, complaint, failure, delay, …). */
function detailOf(data: Record<string, unknown>): string | null {
  const o = (k: string) => (data[k] && typeof data[k] === 'object' ? data[k] as Record<string, unknown> : null);
  const b = o('bounce'); const f = o('failure'); const c = o('complaint'); const d = o('delay'); const s = o('suppression'); const v = o('delivery');
  const parts = b ? [str(b.type), typeof b.smtp_code === 'number' ? String(b.smtp_code) : null, str(b.status), str(b.diagnostic)]
    : f ? [str(f.reason)] : c ? [str(c.feedback_type)] : d ? [str(d.reason), str(d.response)] : s ? [str(s.reason)] : v ? [str(v.response)] : [];
  const text = parts.filter((x): x is string => x !== null).join(' ');
  return text ? redact(text).slice(0, 1000) : null;
}

export class FlyttMailAdapter implements EmailAdapter {
  readonly name = 'flyttmail';
  readonly events: EmailEventReceiver | null;
  readonly #key: string;
  readonly #webhookKey: Buffer | null;
  readonly #fetch: Fetch;
  private readonly endpoint: string;

  constructor(private readonly settings: FlyttMailSettings, apiKey: string, webhookSecret: string | null, fetchImpl: Fetch = (u, i) => fetch(u, i)) {
    if (!/^fm_(live|test)_[A-Za-z0-9_-]{8,}$/.test(apiKey)) throw new Error('FLYTTMAIL_API_KEY: must be a FlyttMail API key (fm_live_… or fm_test_…)');
    if (webhookSecret !== null && !/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(webhookSecret)) throw new Error('FLYTTMAIL_WEBHOOK_SECRET: must be a FlyttMail signing secret (whsec_…)');
    this.#key = apiKey;
    this.#webhookKey = webhookSecret === null ? null : Buffer.from(webhookSecret.slice('whsec_'.length), 'base64');
    this.#fetch = fetchImpl;
    this.endpoint = `${settings.apiUrl.replace(/\/+$/, '')}/v1/emails`;
    this.events = this.#webhookKey ? { verify: (h, raw, now) => this.verify(h, raw, now) } : null;
  }

  /** Never shows the key, whatever prints the adapter. */
  toJSON() { return { name: this.name, endpoint: this.endpoint, events: this.events !== null }; }

  /** The request body: deterministic for one queued e-mail, so a retry replays rather than conflicts. */
  request(n: EmailNotice): Record<string, unknown> {
    const link = `${this.settings.portalUrl.replace(/\/+$/, '')}${n.path}`;
    const variables: Record<string, string | number | boolean | null> = {
      kind: n.kind, severity: n.severity, subject_type: n.subjectType, subject_id: n.subjectId, path: n.path, link, created_at: n.createdAt.toISOString(),
    };
    for (const [k, v] of Object.entries(n.params)) {
      if (!/^[a-z0-9_]{1,60}$/.test(k)) continue;
      variables[`param_${k}`] = v === null || ['string', 'number', 'boolean'].includes(typeof v) ? v as string | number | boolean | null : JSON.stringify(v);
    }
    return {
      from: this.settings.from,
      to: n.to,
      template_id: this.settings.templateIds[n.kind] ?? this.settings.templateId,
      variables,
      tags: [{ name: DELIVERY_TAG, value: n.deliveryId }],
      stream: 'transactional',
    };
  }

  async send(n: EmailNotice): Promise<EmailSendResult> {
    let res: Response;
    try {
      res = await this.#fetch(this.endpoint, {
        method: 'POST',
        headers: { 'authorization': `Bearer ${this.#key}`, 'content-type': 'application/json', 'accept': 'application/json',
          'idempotency-key': idempotencyKey(n.deliveryId), 'user-agent': 'THYRON-notifications/1' },
        body: JSON.stringify(this.request(n)),
        redirect: 'error',
        signal: AbortSignal.timeout(this.settings.timeoutMs),
      });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw new EmailSendError(`flyttmail: no answer (${timedOut ? 'timed out' : 'network error'})`, 'retry');
    }
    const text = await res.text().catch(() => '');
    let body: Record<string, unknown> = {};
    try { const j = JSON.parse(text); if (j && typeof j === 'object') body = j as Record<string, unknown>; } catch { /* not JSON */ }
    if (res.status === 200 || res.status === 202) {
      return { providerMessageId: str(body.id) };
    }
    const e = (body.error && typeof body.error === 'object' ? body.error : {}) as Record<string, unknown>;
    const reasons = Array.isArray(e.details) ? (e.details as Record<string, unknown>[]).map((d) => str(d.reason_code) ?? str(d.field)).filter((x): x is string => x !== null) : [];
    let reason = `flyttmail ${res.status}`;
    if (str(e.code)) reason += ` ${str(e.code)}`;
    if (str(e.message)) reason += `: ${str(e.message)}`;
    if (reasons.length) reason += ` [${reasons.slice(0, 5).join(', ')}]`;
    if (str(e.request_id)) reason += ` (request ${str(e.request_id)})`;
    reason = redact(reason).slice(0, 1000);
    const wait = retryAfterSeconds(res.headers.get('retry-after'));
    if (res.status === 429) throw new EmailSendError(reason, 'deferred', wait ?? 60);
    if (res.status >= 500 || RETRY_STATUS.has(res.status)) throw new EmailSendError(reason, 'retry', wait);
    throw new EmailSendError(reason, 'rejected');
  }

  /** Standard Webhooks, as FlyttMail's webhook worker signs (services/webhook-worker/src/sign.ts). */
  verify(h: Record<string, string | string[] | undefined>, raw: Buffer, now: Date = new Date()): EmailDeliveryEvent {
    if (!this.#webhookKey) throw new EmailEventRejected('signature');
    const id = header(h, 'webhook-id'); const ts = header(h, 'webhook-timestamp'); const sig = header(h, 'webhook-signature');
    if (!id || !ts || !sig) throw new EmailEventRejected('missing');
    if (!/^\d{1,12}$/.test(ts) || id.length > 200 || sig.length > 2000) throw new EmailEventRejected('malformed');
    const expected = createHmac('sha256', this.#webhookKey).update(`${id}.${ts}.`).update(raw).digest();
    let ok = false;
    for (const part of sig.split(' ')) {
      const comma = part.indexOf(',');
      if (comma < 0 || part.slice(0, comma) !== 'v1') continue;
      const got = Buffer.from(part.slice(comma + 1), 'base64');
      // Every entry is compared, in constant time; none short-circuits.
      if (got.length === expected.length && timingSafeEqual(got, expected)) ok = true;
    }
    if (!ok) throw new EmailEventRejected('signature');
    if (Math.abs(Math.floor(now.getTime() / 1000) - Number(ts)) > this.settings.toleranceSeconds) throw new EmailEventRejected('expired');
    let p: Record<string, unknown>;
    try { p = JSON.parse(raw.toString('utf8')) as Record<string, unknown>; } catch { throw new EmailEventRejected('malformed'); }
    if (!p || typeof p !== 'object' || typeof p.type !== 'string') throw new EmailEventRejected('malformed');
    const data = (p.data && typeof p.data === 'object' ? p.data : {}) as Record<string, unknown>;
    const tags = Array.isArray(data.tags) ? data.tags as { name?: unknown; value?: unknown }[] : [];
    const tag = tags.find((t) => t && t.name === DELIVERY_TAG && typeof t.value === 'string' && UUID.test(t.value));
    const at = typeof p.created_at === 'string' ? new Date(p.created_at) : null;
    return {
      eventId: id,
      deliveryId: tag ? (tag.value as string).toLowerCase() : null,
      providerMessageId: str(data.email_id)?.slice(0, 200) ?? null,
      status: EVENT_STATUS[p.type] ?? null,
      occurredAt: at && !Number.isNaN(at.getTime()) ? at : null,
      detail: detailOf(data),
    };
  }
}

/** The adapter the deployment configured, or null (e-mail off). Secrets are read here, from their own variables. */
export function flyttmailFromConfig(c: AppConfig, env: NodeJS.ProcessEnv = process.env, fetchImpl?: Fetch): FlyttMailAdapter | null {
  if (c.NOTIFICATION_EMAIL_PROVIDER !== 'flyttmail') return null;
  return new FlyttMailAdapter({
    apiUrl: c.FLYTTMAIL_API_URL!, from: c.FLYTTMAIL_FROM!, templateId: c.FLYTTMAIL_TEMPLATE_ID!, templateIds: c.FLYTTMAIL_TEMPLATE_IDS,
    portalUrl: c.NOTIFICATION_EMAIL_PORTAL_URL!, timeoutMs: c.FLYTTMAIL_TIMEOUT_MS, toleranceSeconds: c.FLYTTMAIL_WEBHOOK_TOLERANCE_SECONDS,
  }, env.FLYTTMAIL_API_KEY ?? '', env.FLYTTMAIL_WEBHOOK_SECRET ? env.FLYTTMAIL_WEBHOOK_SECRET : null, fetchImpl);
}
