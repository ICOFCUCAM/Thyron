import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A FlyttMail simulator for tests, on 127.0.0.1 only, built from FlyttMail's
 * published contract (its repository: packages/api-contracts/openapi/
 * flyttmail-v1.yaml v1.2, apps/api/README.md, services/webhook-worker): no
 * network beyond this machine, no FlyttMail code.
 *
 *   * `POST /v1/emails`: `Authorization: Bearer fm_live_…|fm_test_…` (401
 *     `unauthenticated` otherwise); the SendEmailRequest checks THYRON relies
 *     on (a template or a subject with html/text, never both; `from` on a
 *     verified domain, else 403 `forbidden` with `reason_code`
 *     `domain_not_verified`; scalar variables; tags of letters, digits, `_`
 *     and `-`); `Idempotency-Key` (1–256 printable ASCII): the same key and
 *     body replays the first answer with `200` and `Idempotency-Replayed:
 *     true`, another body is `409 idempotency_conflict`; `202 {object:
 *     "email", id, status: "accepted", scheduled_at: null}`; every answer
 *     carries `X-Request-Id`; errors are `{error: {code, message,
 *     request_id, details?}}`.
 *   * Faults queued by the test: `429 rate_limited` and `429 quota_exceeded`
 *     with `Retry-After`, `500 internal_error`, `503 service_unavailable`,
 *     and `lost`: the e-mail is accepted, then the connection is cut before
 *     the answer.
 *   * Webhooks: `signed(payload)` builds a request exactly as FlyttMail's
 *     webhook worker signs (Standard Webhooks: `webhook-id` the event id,
 *     `webhook-timestamp` Unix seconds, `webhook-signature: v1,<base64
 *     HMAC-SHA256 of "<id>.<timestamp>.<body>">` keyed with the base64-decoded
 *     part of the `whsec_` secret; two entries during a rotation), with the
 *     contract's WebhookEventPayload.
 *
 * Test data only: the key and the secret are made up at start.
 */
export type SimFault = 'rate_limited' | 'quota_exceeded' | 'internal_error' | 'service_unavailable' | 'lost';

export interface SimEmail { id: string; from: string; to: string | string[]; template_id: string; variables: Record<string, unknown>; tags: { name: string; value: string }[]; stream: string }

export interface SimRequest { method: string; path: string; authorization: string | null; idempotencyKey: string | null; status: number; body: string }

export interface FlyttMailSim {
  url: string;
  apiKey: string;
  webhookSecret: string;
  emails: SimEmail[];
  requests: SimRequest[];
  /** Answers the next requests with these faults, in order. */
  fault(...f: { kind: SimFault; retryAfter?: number }[]): void;
  verifyDomain(name: string): void;
  /** The domain loses its DNS records (FlyttMail then refuses sends from it: 403 domain_not_verified). */
  unverifyDomain(name: string): void;
  addTemplate(id: string): void;
  /** The contract's WebhookEventPayload for an event of one of its messages. */
  event(email: SimEmail, type: string, extra?: Record<string, unknown>, at?: Date): Record<string, unknown>;
  /** A webhook request as FlyttMail signs it: headers and the exact body. */
  signed(payload: Record<string, unknown>, opts?: { timestamp?: number; secrets?: string[]; id?: string }): { headers: Record<string, string>; body: string };
  close(): Promise<void>;
}

const ADDRESS = /^(?:[^<>\r\n]{0,200}<([^\s<>@]+@([^\s<>@]+))>|([^\s<>@]+@([^\s<>@]+)))$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TAG = /^[A-Za-z0-9_-]{1,256}$/;

const canonical = (v: unknown): string => Array.isArray(v) ? `[${v.map(canonical).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}` : JSON.stringify(v);

export const newWebhookSecret = () => `whsec_${randomBytes(32).toString('base64')}`;

/** FlyttMail's signature header for one or more secrets (services/webhook-worker/src/sign.ts, as its README describes). */
export function standardWebhookSignature(secrets: string[], id: string, timestamp: number, body: string): string {
  return secrets.map((s) => `v1,${createHmac('sha256', Buffer.from(s.slice('whsec_'.length), 'base64')).update(`${id}.${timestamp}.${body}`).digest('base64')}`).join(' ');
}

export async function startFlyttMailSim(): Promise<FlyttMailSim> {
  const apiKey = `fm_test_${randomBytes(18).toString('base64url')}`;
  const webhookSecret = newWebhookSecret();
  const emails: SimEmail[] = [];
  const requests: SimRequest[] = [];
  const faults: { kind: SimFault; retryAfter?: number }[] = [];
  const domains = new Set<string>();
  const templates = new Set<string>();
  const idempotency = new Map<string, { hash: string; status: number; body: string }>();

  const answer = (res: ServerResponse, req: SimRequest, status: number, body: unknown, headers: Record<string, string> = {}) => {
    const text = JSON.stringify(body);
    req.status = status;
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(text);
  };
  const error = (res: ServerResponse, req: SimRequest, rid: string, status: number, code: string, message: string, details?: object[], headers: Record<string, string> = {}) =>
    answer(res, req, status, { error: { code, message, request_id: rid, ...(details ? { details } : {}) } }, headers);

  const handle = (raw: string, r: IncomingMessage, res: ServerResponse) => {
    const rid = `req_${randomBytes(6).toString('hex')}`;
    res.setHeader('x-request-id', rid);
    const auth = typeof r.headers.authorization === 'string' ? r.headers.authorization : null;
    const key = typeof r.headers['idempotency-key'] === 'string' ? r.headers['idempotency-key'] : null;
    const rec: SimRequest = { method: r.method ?? '', path: r.url ?? '', authorization: auth, idempotencyKey: key, status: 0, body: raw };
    requests.push(rec);
    if (r.method !== 'POST' || r.url !== '/v1/emails') return error(res, rec, rid, 404, 'not_found', 'No such endpoint');
    if (auth !== `Bearer ${apiKey}`) return error(res, rec, rid, 401, 'unauthenticated', 'Missing or invalid API key');
    const f = faults.shift();
    if (f?.kind === 'rate_limited') return error(res, rec, rid, 429, 'rate_limited', 'Too many requests', undefined, { 'retry-after': String(f.retryAfter ?? 1) });
    if (f?.kind === 'quota_exceeded') return error(res, rec, rid, 429, 'quota_exceeded', 'Daily quota exceeded', [{ reason_code: 'daily_quota', message: 'The plan\'s daily quota is used' }], { 'retry-after': String(f.retryAfter ?? 3600) });
    if (f?.kind === 'internal_error') return error(res, rec, rid, 500, 'internal_error', 'Something went wrong');
    if (f?.kind === 'service_unavailable') return error(res, rec, rid, 503, 'service_unavailable', 'Unavailable', undefined, f.retryAfter ? { 'retry-after': String(f.retryAfter) } : {});
    if (key !== null && !/^[\x21-\x7E]{1,256}$/.test(key)) return error(res, rec, rid, 422, 'validation_failed', 'The request is invalid', [{ field: 'Idempotency-Key', message: 'must be 1 to 256 printable ASCII characters' }]);
    let b: Record<string, unknown>;
    try { b = JSON.parse(raw) as Record<string, unknown>; } catch { return error(res, rec, rid, 400, 'bad_request', 'Body is not valid JSON'); }
    const problems: { field: string; message: string }[] = [];
    const from = typeof b.from === 'string' ? ADDRESS.exec(b.from) : null;
    if (!from) problems.push({ field: 'from', message: 'is required' });
    const tos = Array.isArray(b.to) ? b.to : [b.to];
    if (tos.length === 0 || tos.length > 50 || !tos.every((t) => typeof t === 'string' && ADDRESS.test(t))) problems.push({ field: 'to', message: 'must contain at least one address' });
    if (b.template_id !== undefined) {
      if (typeof b.template_id !== 'string' || !UUID.test(b.template_id)) problems.push({ field: 'template_id', message: 'must be an id' });
      if (b.html !== undefined || b.text !== undefined) problems.push({ field: 'template_id', message: 'cannot be combined with html or text' });
    } else if (b.subject === undefined || (b.html === undefined && b.text === undefined)) problems.push({ field: 'subject', message: 'is required without template_id' });
    if (b.variables !== undefined && (typeof b.variables !== 'object' || b.variables === null
      || Object.values(b.variables).some((v) => v !== null && !['string', 'number', 'boolean'].includes(typeof v)))) problems.push({ field: 'variables', message: 'must be a string, number, boolean or null' });
    if (b.tags !== undefined && (!Array.isArray(b.tags) || b.tags.length > 20 || !b.tags.every((t: { name?: unknown; value?: unknown }) =>
      typeof t?.name === 'string' && TAG.test(t.name) && typeof t?.value === 'string' && TAG.test(t.value)))) problems.push({ field: 'tags', message: 'must be { name, value } of letters, digits, _ and -' });
    if (b.stream !== undefined && b.stream !== 'transactional' && b.stream !== 'marketing') problems.push({ field: 'stream', message: 'must be transactional or marketing' });
    if (problems.length) return error(res, rec, rid, 422, 'validation_failed', 'The request is invalid', problems);
    // As FlyttMail: the request is checked first, then the key is looked up (over canonical JSON, so key order does not matter), then domain and template.
    const hash = createHash('sha256').update(`sendEmail\n${canonical(b)}`).digest('hex');
    if (key !== null) {
      const prior = idempotency.get(key);
      if (prior && prior.hash !== hash) return error(res, rec, rid, 409, 'idempotency_conflict', 'Idempotency-Key was used with a different request body');
      if (prior) { rec.status = 200; res.writeHead(200, { 'content-type': 'application/json', 'idempotency-replayed': 'true' }); res.end(prior.body); return; }
    }
    if (typeof b.template_id === 'string' && !templates.has(b.template_id.toLowerCase())) {
      return error(res, rec, rid, 422, 'validation_failed', 'The request is invalid', [{ field: 'template_id', message: 'no such template' }]);
    }
    const domain = (from![2] ?? from![4]!).toLowerCase();
    if (!domains.has(domain)) return error(res, rec, rid, 403, 'forbidden', `The domain ${domain} is not verified`, [{ reason_code: 'domain_not_verified', message: 'Verify the domain first' }]);
    const email: SimEmail = { id: randomUUID(), from: b.from as string, to: b.to as string | string[], template_id: b.template_id as string,
      variables: (b.variables ?? {}) as Record<string, unknown>, tags: (b.tags ?? []) as SimEmail['tags'], stream: (b.stream as string) ?? 'transactional' };
    emails.push(email);
    const body = JSON.stringify({ object: 'email', id: email.id, status: 'accepted', scheduled_at: null });
    if (key !== null) idempotency.set(key, { hash, status: 202, body });
    if (f?.kind === 'lost') { rec.status = -1; res.socket?.destroy(); return; }
    rec.status = 202;
    res.writeHead(202, { 'content-type': 'application/json' });
    res.end(body);
  };

  const server: Server = createServer((r, res) => {
    const chunks: Buffer[] = [];
    r.on('data', (c: Buffer) => chunks.push(c));
    r.on('end', () => handle(Buffer.concat(chunks).toString('utf8'), r, res));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url, apiKey, webhookSecret, emails, requests,
    fault: (...f) => { faults.push(...f); },
    verifyDomain: (n) => { domains.add(n.toLowerCase()); },
    unverifyDomain: (n) => { domains.delete(n.toLowerCase()); },
    addTemplate: (id) => { templates.add(id.toLowerCase()); },
    event(email, type, extra = {}, at = new Date()) {
      const domain = (ADDRESS.exec(email.from)![2] ?? ADDRESS.exec(email.from)![4]!).toLowerCase();
      const to = Array.isArray(email.to) ? email.to : [email.to];
      return {
        object: 'event', id: randomUUID(), type, created_at: at.toISOString(),
        data: { email_id: email.id, message_id: `<${email.id}@${domain}>`, recipient: to[0], to, from: email.from, subject: 'rendered by the template',
          stream: email.stream, tags: email.tags, ...extra },
      };
    },
    signed(payload, opts = {}) {
      const body = JSON.stringify(payload);
      const id = opts.id ?? String(payload.id);
      const timestamp = opts.timestamp ?? Math.floor(Date.now() / 1000);
      return {
        body,
        headers: { 'content-type': 'application/json', 'user-agent': 'FlyttMail-Webhooks/1.0', 'webhook-id': id, 'webhook-timestamp': String(timestamp),
          'webhook-signature': standardWebhookSignature(opts.secrets ?? [webhookSecret], id, timestamp, body) },
      };
    },
    close: () => new Promise<void>((ok) => { server.close(() => ok()); server.closeAllConnections(); }),
  };
}
