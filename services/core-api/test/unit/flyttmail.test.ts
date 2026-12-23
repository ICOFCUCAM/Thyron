import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { loadConfig } from '../../src/config/config';
import { FlyttMailAdapter, flyttmailFromConfig, idempotencyKey, retryAfterSeconds, type FlyttMailSettings } from '../../src/notifications/flyttmail';
import { EmailEventRejected, EmailSendError, type EmailNotice } from '../../src/notifications/notifications';
import { newWebhookSecret, standardWebhookSignature, startFlyttMailSim, type FlyttMailSim } from '../support/flyttmail-simulator';

// M19 "FlyttMail e-mail" (D-37, D-38): the adapter against a simulator of FlyttMail's published contract.
const TEMPLATE = '3f0c2a54-7d1b-4c3e-9a6f-2b8e4d1c0a99';
const KIND_TEMPLATE = '8a7b6c5d-4e3f-4a1b-9c8d-7e6f5a4b3c2d';
const notice = (over: Partial<EmailNotice> = {}): EmailNotice => ({
  deliveryId: '5d3c0b1a-0000-4000-8000-000000000001', tenantId: 'a0000000-0000-0000-0000-000000000000', to: 'person@customer.test', kind: 'incident.declared',
  severity: 'critical', subjectType: 'incident', subjectId: '6e000000-0000-4000-8000-000000000001',
  params: { incident_id: '6e000000-0000-4000-8000-000000000001', severity: 'SEV1', days_remaining: 6, nested: { a: 1 }, 'Bad-Key': 'x' },
  createdAt: new Date('2026-12-23T10:00:00.000Z'), path: '/incidents/6e000000-0000-4000-8000-000000000001', ...over,
});

let sim: FlyttMailSim;
let settings: FlyttMailSettings;
const adapter = (secret: string | null = sim.webhookSecret, over: Partial<FlyttMailSettings> = {}) => new FlyttMailAdapter({ ...settings, ...over }, sim.apiKey, secret);

beforeAll(async () => {
  sim = await startFlyttMailSim();
  sim.verifyDomain('notify.example');
  sim.addTemplate(TEMPLATE);
  sim.addTemplate(KIND_TEMPLATE);
  settings = { apiUrl: sim.url, from: 'Notices <notices@notify.example>', templateId: TEMPLATE, templateIds: {}, portalUrl: 'https://portal.customer.test/',
    timeoutMs: 2000, toleranceSeconds: 300 };
});
afterAll(async () => { await sim.close(); });

describe('sending through FlyttMail (POST /v1/emails)', () => {
  it('sends with the bearer key, an idempotency key from the queued e-mail, the template and the notice\'s variables', async () => {
    const r = await adapter().send(notice());
    const req = sim.requests.at(-1)!;
    expect(req.authorization).toBe(`Bearer ${sim.apiKey}`);
    expect(req.idempotencyKey).toBe(idempotencyKey(notice().deliveryId));
    expect(req.status).toBe(202);
    const e = sim.emails.at(-1)!;
    expect(r).toEqual({ providerMessageId: e.id });
    expect(e).toMatchObject({ from: 'Notices <notices@notify.example>', to: 'person@customer.test', template_id: TEMPLATE, stream: 'transactional',
      tags: [{ name: 'thyron_delivery', value: notice().deliveryId }] });
    expect(e.variables).toEqual({ kind: 'incident.declared', severity: 'critical', subject_type: 'incident', subject_id: notice().subjectId, path: notice().path,
      link: `https://portal.customer.test${notice().path}`, created_at: '2026-12-23T10:00:00.000Z', param_incident_id: notice().subjectId, param_severity: 'SEV1',
      param_days_remaining: 6, param_nested: '{"a":1}' });
    // No wording of THYRON's own: the template is the deployment's.
    expect(JSON.parse(req.body)).not.toHaveProperty('subject');
    expect(JSON.parse(req.body)).not.toHaveProperty('html');
  });

  it('uses the template configured for the kind', async () => {
    await adapter(null, { templateIds: { 'incident.declared': KIND_TEMPLATE } }).send(notice({ deliveryId: '5d3c0b1a-0000-4000-8000-000000000002' }));
    expect(sim.emails.at(-1)!.template_id).toBe(KIND_TEMPLATE);
  });

  it('a retry of the same e-mail is replayed by FlyttMail, never sent twice', async () => {
    const n = notice({ deliveryId: '5d3c0b1a-0000-4000-8000-000000000003' });
    const before = sim.emails.length;
    const a = await adapter().send(n);
    const b = await adapter().send(n);
    expect(sim.emails.length).toBe(before + 1);
    expect(b).toEqual(a);
    expect(sim.requests.at(-1)!.status).toBe(200);
  });

  it('an answer lost after FlyttMail accepted is retried, and the retry replays the first send', async () => {
    const n = notice({ deliveryId: '5d3c0b1a-0000-4000-8000-000000000004' });
    const before = sim.emails.length;
    sim.fault({ kind: 'lost' });
    await expect(adapter().send(n)).rejects.toMatchObject({ outcome: 'retry', message: 'flyttmail: no answer (network error)' });
    const r = await adapter().send(n);
    expect(sim.emails.length).toBe(before + 1);
    expect(r.providerMessageId).toBe(sim.emails.at(-1)!.id);
  });

  it('a rate limit or quota defers the e-mail by FlyttMail\'s Retry-After', async () => {
    sim.fault({ kind: 'rate_limited', retryAfter: 7 }, { kind: 'quota_exceeded', retryAfter: 5400 });
    await expect(adapter().send(notice())).rejects.toMatchObject({ outcome: 'deferred', retryAfterSeconds: 7 });
    const q = await adapter().send(notice()).catch((e: EmailSendError) => e);
    expect(q).toMatchObject({ outcome: 'deferred', retryAfterSeconds: 5400 });
    expect((q as Error).message).toMatch(/^flyttmail 429 quota_exceeded: Daily quota exceeded \[daily_quota\] \(request req_[0-9a-f]+\)$/);
  });

  it('faults at FlyttMail and a timeout are retried', async () => {
    sim.fault({ kind: 'internal_error' }, { kind: 'service_unavailable', retryAfter: 30 });
    await expect(adapter().send(notice())).rejects.toMatchObject({ outcome: 'retry', retryAfterSeconds: null });
    await expect(adapter().send(notice())).rejects.toMatchObject({ outcome: 'retry', retryAfterSeconds: 30 });
    const slow = new FlyttMailAdapter({ ...settings, timeoutMs: 50 }, sim.apiKey, null,
      (_u, init) => new Promise((_, no) => init.signal!.addEventListener('abort', () => no(Object.assign(new Error('aborted'), { name: 'TimeoutError' })))));
    await expect(slow.send(notice())).rejects.toMatchObject({ outcome: 'retry', message: 'flyttmail: no answer (timed out)' });
  });

  it('a key FlyttMail does not know is retried (a configuration fault, fixed by the operator), never logged', async () => {
    const other = new FlyttMailAdapter(settings, `fm_test_${randomBytes(12).toString('hex')}`, null);
    const e = await other.send(notice()).catch((x: EmailSendError) => x);
    expect(e).toMatchObject({ outcome: 'retry' });
    expect((e as Error).message).toMatch(/^flyttmail 401 unauthenticated/);
  });

  it('validation and sending-domain refusals are given up at once, with FlyttMail\'s reason', async () => {
    const unverified = await adapter(null, { from: 'notices@elsewhere.example' }).send(notice({ deliveryId: '5d3c0b1a-0000-4000-8000-000000000006' })).catch((x: EmailSendError) => x);
    expect(unverified).toMatchObject({ outcome: 'rejected' });
    expect((unverified as Error).message).toMatch(/^flyttmail 403 forbidden: The domain elsewhere\.example is not verified \[domain_not_verified\]/);
    const noTemplate = await adapter(null, { templateId: '00000000-0000-4000-8000-000000000000' }).send(notice({ deliveryId: '5d3c0b1a-0000-4000-8000-000000000007' })).catch((x: EmailSendError) => x);
    expect(noTemplate).toMatchObject({ outcome: 'rejected' });
    expect((noTemplate as Error).message).toMatch(/^flyttmail 422 validation_failed: .*\[template_id\]/);
  });

  it('a changed body under the same key is a conflict, given up (an earlier attempt was accepted)', async () => {
    const n = notice({ deliveryId: '5d3c0b1a-0000-4000-8000-000000000005' });
    await adapter().send(n);
    await expect(adapter().send({ ...n, severity: 'warning' })).rejects.toMatchObject({ outcome: 'rejected', message: expect.stringMatching(/^flyttmail 409 idempotency_conflict/) });
  });

  it('reads Retry-After in seconds or as a date', () => {
    expect(retryAfterSeconds('12')).toBe(12);
    expect(retryAfterSeconds(new Date(Date.now() + 90_000).toUTCString())).toBeGreaterThanOrEqual(88);
    expect(retryAfterSeconds('soon')).toBeNull();
    expect(retryAfterSeconds(null)).toBeNull();
    expect(retryAfterSeconds('999999')).toBe(86400);
  });

  it('never shows the key: not in errors, not when the adapter is printed or serialised', async () => {
    const a = adapter();
    sim.fault({ kind: 'internal_error' }, { kind: 'rate_limited' });
    const errs = [await a.send(notice()).catch((e: Error) => e), await a.send(notice()).catch((e: Error) => e)];
    const shown = [inspect(a, { depth: 5 }), JSON.stringify(a), String(a), ...errs.map((e) => `${e} ${JSON.stringify(e)} ${inspect(e)}`)].join('\n');
    expect(shown).not.toContain(sim.apiKey);
    expect(shown).not.toContain(sim.webhookSecret);
    expect(shown).not.toContain(sim.webhookSecret.slice('whsec_'.length));
  });

  it('refuses a key or secret of the wrong form without echoing it', () => {
    expect(() => new FlyttMailAdapter(settings, 'sk-not-flyttmail-123456', null)).toThrow('FLYTTMAIL_API_KEY: must be a FlyttMail API key');
    expect(() => new FlyttMailAdapter(settings, 'sk-not-flyttmail-123456', null)).not.toThrow(/sk-not/);
    expect(() => new FlyttMailAdapter(settings, sim.apiKey, 'secret')).toThrow('FLYTTMAIL_WEBHOOK_SECRET: must be a FlyttMail signing secret');
  });
});

describe('delivery reports (Standard Webhooks, as FlyttMail signs)', () => {
  const at = new Date();
  const email = () => sim.emails[0]!;

  it('accepts a correctly signed report and reads it', () => {
    const p = sim.event(email(), 'email.bounced', { bounce: { type: 'permanent', smtp_code: 550, status: '5.1.1', diagnostic: '550 5.1.1 <person@customer.test> user unknown' } }, at);
    const { headers, body } = sim.signed(p);
    expect(adapter().events!.verify(headers, Buffer.from(body))).toEqual({
      eventId: p.id, deliveryId: notice().deliveryId, providerMessageId: email().id, status: 'bounced', occurredAt: at,
      detail: 'permanent 550 5.1.1 550 5.1.1 <<address>> user unknown',
    });
  });

  it('maps FlyttMail\'s event types, and acknowledges those THYRON does not track', () => {
    const map: Record<string, string | null> = { 'email.sent': 'sent', 'email.delivered': 'delivered', 'email.delivery_delayed': 'delayed', 'email.delivery_uncertain': 'uncertain',
      'email.complained': 'complained', 'email.failed': 'failed', 'email.suppressed': 'suppressed', 'email.canceled': 'canceled', 'email.opened': null, 'email.clicked': null,
      'domain.verified': null };
    for (const [type, status] of Object.entries(map)) {
      const { headers, body } = sim.signed(sim.event(email(), type));
      expect(adapter().events!.verify(headers, Buffer.from(body)).status).toBe(status);
    }
  });

  it('accepts either signature during a secret rotation', () => {
    const old = newWebhookSecret();
    const { headers, body } = sim.signed(sim.event(email(), 'email.delivered'), { secrets: [sim.webhookSecret, old] });
    expect(adapter().events!.verify(headers, Buffer.from(body)).status).toBe('delivered');
    expect(adapter(old).events!.verify(headers, Buffer.from(body)).status).toBe('delivered');
  });

  const refused = (fn: () => unknown, reason: string) => {
    let err: unknown;
    try { fn(); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(EmailEventRejected);
    expect((err as EmailEventRejected).reason).toBe(reason);
  };

  it('refuses a wrong secret, a changed body, a changed id or timestamp, and a non-v1 scheme', () => {
    const p = sim.event(email(), 'email.delivered');
    const good = sim.signed(p);
    refused(() => adapter().events!.verify(sim.signed(p, { secrets: [newWebhookSecret()] }).headers, Buffer.from(good.body)), 'signature');
    refused(() => adapter().events!.verify(good.headers, Buffer.from(good.body.replace('email.delivered', 'email.bounced'))), 'signature');
    refused(() => adapter().events!.verify({ ...good.headers, 'webhook-id': 'another' }, Buffer.from(good.body)), 'signature');
    refused(() => adapter().events!.verify({ ...good.headers, 'webhook-timestamp': String(Number(good.headers['webhook-timestamp']) + 1) }, Buffer.from(good.body)), 'signature');
    refused(() => adapter().events!.verify({ ...good.headers, 'webhook-signature': good.headers['webhook-signature']!.replace('v1,', 'v2,') }, Buffer.from(good.body)), 'signature');
    refused(() => adapter().events!.verify({ ...good.headers, 'webhook-signature': 'v1,AAAA' }, Buffer.from(good.body)), 'signature');
  });

  it('refuses a correctly signed report outside the timestamp tolerance, either side', () => {
    const p = sim.event(email(), 'email.delivered');
    const now = Math.floor(Date.now() / 1000);
    refused(() => { const s = sim.signed(p, { timestamp: now - 301 }); adapter().events!.verify(s.headers, Buffer.from(s.body)); }, 'expired');
    refused(() => { const s = sim.signed(p, { timestamp: now + 301 }); adapter().events!.verify(s.headers, Buffer.from(s.body)); }, 'expired');
    const s = sim.signed(p, { timestamp: now - 290 });
    expect(adapter().events!.verify(s.headers, Buffer.from(s.body)).status).toBe('delivered');
  });

  it('refuses missing headers and malformed values', () => {
    const { headers, body } = sim.signed(sim.event(email(), 'email.delivered'));
    for (const h of ['webhook-id', 'webhook-timestamp', 'webhook-signature']) {
      const rest = { ...headers }; delete rest[h];
      refused(() => adapter().events!.verify(rest, Buffer.from(body)), 'missing');
    }
    refused(() => adapter().events!.verify({ ...headers, 'webhook-timestamp': 'yesterday' }, Buffer.from(body)), 'malformed');
    const id = 'f0000000-0000-4000-8000-000000000001'; const ts = Math.floor(Date.now() / 1000);
    refused(() => adapter().events!.verify({ 'webhook-id': id, 'webhook-timestamp': String(ts),
      'webhook-signature': standardWebhookSignature([sim.webhookSecret], id, ts, 'not json') }, Buffer.from('not json')), 'malformed');
  });

  it('without a webhook secret there is no receiver', () => {
    expect(adapter(null).events).toBeNull();
  });
});

describe('configuration', () => {
  const base = { NODE_ENV: 'test', DATABASE_URL: 'postgres://h/db', OIDC_ISSUER: 'https://idp.test/', OIDC_AUDIENCE: 'a', OIDC_JWKS_URI: 'https://idp.test/jwks' };
  const mail = { NOTIFICATION_EMAIL_PROVIDER: 'flyttmail', FLYTTMAIL_API_URL: 'https://mail.example', FLYTTMAIL_FROM: 'Notices <notices@notify.example>',
    FLYTTMAIL_TEMPLATE_ID: TEMPLATE, NOTIFICATION_EMAIL_PORTAL_URL: 'https://portal.example', WORKER_DATABASE_URL: 'postgres://w/db' };
  const key = `fm_live_${randomBytes(12).toString('hex')}`;

  it('e-mail is off unless configured: no provider, no adapter', () => {
    const c = loadConfig(base);
    expect(c.NOTIFICATION_EMAIL_PROVIDER).toBe('none');
    expect(flyttmailFromConfig(c, {})).toBeNull();
  });

  it('flyttmail needs every setting, and none has a default', () => {
    expect(() => loadConfig({ ...base, NOTIFICATION_EMAIL_PROVIDER: 'flyttmail', FLYTTMAIL_API_KEY: key }))
      .toThrow(/FLYTTMAIL_API_URL: required.*FLYTTMAIL_FROM: required.*FLYTTMAIL_TEMPLATE_ID: required.*NOTIFICATION_EMAIL_PORTAL_URL: required.*WORKER_DATABASE_URL: required/);
  });

  it('the key is checked for presence and form, never echoed, and never part of the configuration', () => {
    expect(() => loadConfig({ ...base, ...mail })).toThrow('FLYTTMAIL_API_KEY: required when NOTIFICATION_EMAIL_PROVIDER is flyttmail');
    expect(() => loadConfig({ ...base, ...mail, FLYTTMAIL_API_KEY: 'wrong-key-value' })).not.toThrow(/wrong-key-value/);
    expect(() => loadConfig({ ...base, ...mail, FLYTTMAIL_API_KEY: key, FLYTTMAIL_WEBHOOK_SECRET: 'plain' })).toThrow('FLYTTMAIL_WEBHOOK_SECRET: must be a FlyttMail signing secret');
    const c = loadConfig({ ...base, ...mail, FLYTTMAIL_API_KEY: key, FLYTTMAIL_TEMPLATE_IDS: `incident.declared=${KIND_TEMPLATE}` });
    expect(JSON.stringify(c)).not.toContain(key);
    expect(c.FLYTTMAIL_TEMPLATE_IDS).toEqual({ 'incident.declared': KIND_TEMPLATE });
    const a = flyttmailFromConfig(c, { FLYTTMAIL_API_KEY: key, FLYTTMAIL_WEBHOOK_SECRET: newWebhookSecret() })!;
    expect(a.name).toBe('flyttmail');
    expect(a.events).not.toBeNull();
    expect(flyttmailFromConfig(c, { FLYTTMAIL_API_KEY: key })!.events).toBeNull();
  });

  it('refuses http in production, credentials or /v1 in the address, and e-mail on the control plane', () => {
    expect(() => loadConfig({ ...base, ...mail, FLYTTMAIL_API_KEY: key, FLYTTMAIL_API_URL: 'https://u:p@mail.example' })).toThrow('FLYTTMAIL_API_URL: must not carry credentials');
    expect(() => loadConfig({ ...base, ...mail, FLYTTMAIL_API_KEY: key, FLYTTMAIL_API_URL: 'https://mail.example/v1' })).toThrow('FLYTTMAIL_API_URL: is the API root, without /v1');
    expect(() => loadConfig({ ...base, ...mail, FLYTTMAIL_API_KEY: key, FLYTTMAIL_FROM: 'not an address' })).toThrow('FLYTTMAIL_FROM');
    const prod = { NODE_ENV: 'production', DATABASE_URL: 'postgres://h/db', OIDC_ISSUER: 'https://idp.test/', OIDC_AUDIENCE: 'a', OIDC_JWKS_URI: 'https://idp.test/jwks', THYRON_PLANE: 'data', THYRON_REGION: 'region-1' };
    expect(() => loadConfig({ ...prod, ...mail, FLYTTMAIL_API_KEY: key, FLYTTMAIL_API_URL: 'http://mail.example' })).toThrow('FLYTTMAIL_API_URL: must use https in production');
    expect(() => loadConfig({ ...prod, ...mail, FLYTTMAIL_API_KEY: key, THYRON_PLANE: 'control' })).toThrow('NOTIFICATION_EMAIL_PROVIDER: must be none on the control plane');
  });
});
