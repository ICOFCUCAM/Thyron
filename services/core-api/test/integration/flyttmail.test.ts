import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { OperationsRunner } from '../../src/compliance/operations.runner';
import { loadConfig } from '../../src/config/config';
import { MetricsRegistry, METRICS } from '../../src/metrics/registry';
import { flyttmailFromConfig, idempotencyKey } from '../../src/notifications/flyttmail';
import { newWebhookSecret, startFlyttMailSim, type FlyttMailSim, type SimEmail } from '../support/flyttmail-simulator';
import { startHarness, T_A, type Harness } from './harness';

// Milestone M19, workstream "FlyttMail e-mail" (D-37, D-38; migration 0041): notification e-mail through the FlyttMail
// adapter, configured as a deployment configures it, against a simulator of FlyttMail's published contract; and the
// delivery reports of its signed webhooks, end to end through the API and the database.
let h: Harness;
let sim: FlyttMailSim;
const TEMPLATE = '3f0c2a54-7d1b-4c3e-9a6f-2b8e4d1c0a99';
const PERSON = '11111111-0000-0000-0000-0000000019e1';
const http = () => request(h.app.getHttpServer());
const ops = () => h.app.get(OperationsRunner);
const delivery = async (id: string) => (await h.admin.query(`SELECT status, attempts, last_error, provider, provider_message_id, delivery_status, delivery_detail,
    extract(epoch FROM next_attempt_at - now()) AS wait_s FROM notifications.email_deliveries WHERE id = $1`, [id])).rows[0];
const emailOf = (id: string) => sim.emails.filter((e) => e.tags.some((t) => t.name === 'thyron_delivery' && t.value === id));

/** One notice queued for e-mail (as notifications.fan_out queues it), due now. */
async function queue(): Promise<string> {
  const n = randomUUID(); const d = randomUUID();
  await h.admin.query(`INSERT INTO notifications.notifications (id, tenant_id, user_id, kind, severity, subject_type, subject_id, params, event_id)
    VALUES ($1, $2, $3, 'incident.declared', 'critical', 'incident', $4, $5, $6)`, [n, T_A, PERSON, randomUUID(), JSON.stringify({ severity: 'SEV1' }), randomUUID()]);
  await h.admin.query('INSERT INTO notifications.email_deliveries (id, tenant_id, notification_id) VALUES ($1, $2, $3)', [d, T_A, n]);
  return d;
}
/** Only this e-mail is due: the others wait. */
async function only(id: string) {
  await h.admin.query(`UPDATE notifications.email_deliveries SET next_attempt_at = CASE WHEN id = $1 THEN now() - interval '1 second' ELSE now() + interval '1 day' END
    WHERE status = 'pending'`, [id]);
}
const post = (s: { headers: Record<string, string>; body: string }) => http().post('/api/v1/notifications/email-events').set(s.headers).send(s.body);

beforeAll(async () => {
  sim = await startFlyttMailSim();
  sim.verifyDomain('notify.example');
  sim.addTemplate(TEMPLATE);
  const env = { NODE_ENV: 'test', DATABASE_URL: 'postgres://placeholder/thyron', OIDC_ISSUER: 'https://idp.test/', OIDC_AUDIENCE: 'thyron-api', OIDC_JWKS_URI: 'https://idp.test/jwks',
    NOTIFICATION_EMAIL_PROVIDER: 'flyttmail', FLYTTMAIL_API_URL: sim.url, FLYTTMAIL_FROM: 'Notices <notices@notify.example>', FLYTTMAIL_TEMPLATE_ID: TEMPLATE,
    NOTIFICATION_EMAIL_PORTAL_URL: 'https://portal.customer.test', WORKER_DATABASE_URL: 'postgres://placeholder/thyron',
    FLYTTMAIL_API_KEY: sim.apiKey, FLYTTMAIL_WEBHOOK_SECRET: sim.webhookSecret };
  const adapter = flyttmailFromConfig(loadConfig(env), env)!;
  h = await startHarness({ worker: true, emailAdapter: adapter, env: { PUBLISHING_RUN_ON_REQUEST: 'false', MONITORING_RUN_ON_REQUEST: 'false', DATA_EXPORT_RUN_ON_REQUEST: 'false' } });
  await h.admin.query(`INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES ('${PERSON}', 'idp|mail-m19', 'mail-m19@a.test', 'Mail M19')`);
});
afterAll(async () => { await h?.close(); await sim?.close(); });

describe('notification e-mail through FlyttMail', () => {
  let first: string;

  it('sends a queued notice with its idempotency key and records FlyttMail\'s message id', async () => {
    first = await queue();
    await only(first);
    expect(await ops().sendEmails()).toMatchObject({ sent: 1, failed: 0 });
    const [e] = emailOf(first);
    expect(e).toMatchObject({ to: 'mail-m19@a.test', template_id: TEMPLATE });
    expect(e!.variables).toMatchObject({ kind: 'incident.declared', link: expect.stringMatching(/^https:\/\/portal\.customer\.test\/incidents\//), param_severity: 'SEV1' });
    expect(sim.requests.at(-1)!.idempotencyKey).toBe(idempotencyKey(first));
    expect(await delivery(first)).toMatchObject({ status: 'sent', attempts: 1, provider: 'flyttmail', provider_message_id: e!.id, last_error: null });
  });

  it('an answer lost after FlyttMail accepted is retried, and FlyttMail replays it: one e-mail', async () => {
    const d = await queue();
    await only(d);
    sim.fault({ kind: 'lost' });
    expect(await ops().sendEmails()).toMatchObject({ sent: 0, failed: 1 });
    expect(await delivery(d)).toMatchObject({ status: 'pending', attempts: 1, last_error: 'flyttmail: no answer (network error)' });
    await only(d);
    expect(await ops().sendEmails()).toMatchObject({ sent: 1 });
    expect(emailOf(d)).toHaveLength(1);
    expect(sim.requests.filter((r) => r.idempotencyKey === idempotencyKey(d)).map((r) => r.status)).toEqual([-1, 200]);
    expect(await delivery(d)).toMatchObject({ status: 'sent', attempts: 2, provider_message_id: emailOf(d)[0]!.id });
  });

  it('a 429 waits for Retry-After and is not counted as an attempt', async () => {
    const d = await queue();
    await only(d);
    sim.fault({ kind: 'rate_limited', retryAfter: 9 });
    await ops().sendEmails();
    const r = await delivery(d);
    expect(r).toMatchObject({ status: 'pending', attempts: 0, last_error: expect.stringMatching(/^flyttmail 429 rate_limited: Too many requests \(request req_/) });
    expect(Number(r.wait_s)).toBeGreaterThan(7);
    expect(Number(r.wait_s)).toBeLessThanOrEqual(9);
    expect(emailOf(d)).toHaveLength(0);
  });

  it('a 5xx is retried with back-off', async () => {
    const d = await queue();
    await only(d);
    sim.fault({ kind: 'service_unavailable' });
    await ops().sendEmails();
    const r = await delivery(d);
    expect(r).toMatchObject({ status: 'pending', attempts: 1, last_error: expect.stringMatching(/^flyttmail 503 service_unavailable/) });
    expect(Number(r.wait_s)).toBeGreaterThan(50);
  });

  it('a sending-domain refusal is given up at once, with FlyttMail\'s reason', async () => {
    const d = await queue();
    await only(d);
    sim.unverifyDomain('notify.example');
    try { await ops().sendEmails(); } finally { sim.verifyDomain('notify.example'); }
    expect(await delivery(d)).toMatchObject({ status: 'failed', attempts: 1, provider: 'flyttmail',
      last_error: expect.stringMatching(/^flyttmail 403 forbidden: The domain notify\.example is not verified \[domain_not_verified\]/) });
    expect((await ops().sendEmails()).failed24h).toBeGreaterThanOrEqual(1);
  });

  describe('delivery reports from FlyttMail\'s signed webhooks', () => {
    const sent = (): SimEmail => emailOf(first)[0]!;

    it('records a correctly signed report on the queued e-mail', async () => {
      const s = sim.signed(sim.event(sent(), 'email.delivered', { delivery: { response: '250 2.0.0 OK queued' } }));
      await post(s).expect(204);
      expect(await delivery(first)).toMatchObject({ delivery_status: 'delivered', delivery_detail: '250 2.0.0 OK queued' });
    });

    it('a replayed or retried report (the same webhook-id) is acknowledged and not applied again', async () => {
      const p = sim.event(sent(), 'email.bounced', { bounce: { type: 'permanent', smtp_code: 550 } });
      const s = sim.signed(p);
      await post(s).expect(204);
      await h.admin.query(`UPDATE notifications.email_deliveries SET delivery_status = 'delivered', delivery_detail = 'marker' WHERE id = $1`, [first]);
      await post(s).expect(204);
      await post(sim.signed(p)).expect(204);   // a retry, signed afresh with the same webhook-id
      expect(await delivery(first)).toMatchObject({ delivery_status: 'delivered', delivery_detail: 'marker' });
      expect(h.app.get<MetricsRegistry>(METRICS).render()).toMatch(/thyron_notification_email_events_total\{result="duplicate"\} 2/);
    });

    it('a later bounce is recorded and counted as undelivered', async () => {
      await post(sim.signed(sim.event(sent(), 'email.bounced', { bounce: { type: 'permanent', smtp_code: 550, diagnostic: '5.1.1 <mail-m19@a.test> unknown' } },
        new Date(Date.now() + 1000)))).expect(204);
      expect(await delivery(first)).toMatchObject({ delivery_status: 'bounced', delivery_detail: 'permanent 550 5.1.1 <<address>> unknown' });
      expect((await ops().sendEmails()).undelivered24h).toBeGreaterThanOrEqual(1);
    });

    it('refuses an unsigned, wrongly signed, altered or expired report alike, and changes nothing', async () => {
      const { wait_s: _w, ...before } = await delivery(first);
      const p = sim.event(sent(), 'email.complained', {}, new Date(Date.now() + 5000));
      const good = sim.signed(p);
      const attempts = [
        { headers: { 'content-type': 'application/json' }, body: good.body },
        sim.signed(p, { secrets: [newWebhookSecret()] }),
        { headers: good.headers, body: good.body.replace('email.complained', 'email.delivered') },
        sim.signed(p, { timestamp: Math.floor(Date.now() / 1000) - 600 }),
        sim.signed(p, { timestamp: Math.floor(Date.now() / 1000) + 600 }),
      ];
      for (const a of attempts) {
        const res = await post(a).expect(401);
        expect(res.body.code).toBe('notifications.signature_invalid');
      }
      expect(await delivery(first)).toMatchObject(before);
      expect(h.app.get<MetricsRegistry>(METRICS).render()).toMatch(/thyron_notification_email_events_total\{result="refused"\} 5/);
    });

    it('acknowledges a report for no queued e-mail, and events THYRON does not track, without recording them', async () => {
      const stranger: SimEmail = { ...sent(), id: randomUUID(), tags: [{ name: 'thyron_delivery', value: randomUUID() }] };
      await post(sim.signed(sim.event(stranger, 'email.delivered'))).expect(204);
      await post(sim.signed(sim.event(sent(), 'email.opened'))).expect(204);
      expect(h.app.get<MetricsRegistry>(METRICS).render()).toMatch(/thyron_notification_email_events_total\{result="unknown"\} 1/);
      expect(h.app.get<MetricsRegistry>(METRICS).render()).toMatch(/thyron_notification_email_events_total\{result="ignored"\} 1/);
    });

    it('refuses a body larger than 256 KiB', async () => {
      const big = sim.signed({ ...sim.event(sent(), 'email.delivered'), pad: 'x'.repeat(300 * 1024) });
      await post(big).expect(413);
    });
  });
});

describe('secrets', () => {
  it('never logs or stores the API key or the webhook secret', async () => {
    const logs = h.logs.join('\n');
    expect(logs).toContain('notification e-mail failed');
    expect(logs).toContain('e-mail delivery report refused');
    expect(logs).not.toContain(sim.apiKey);
    expect(logs).not.toContain(sim.webhookSecret.slice('whsec_'.length));
    const stored = (await h.admin.query(`SELECT string_agg(coalesce(last_error, '') || coalesce(delivery_detail, ''), ' ') AS t FROM notifications.email_deliveries`)).rows[0].t as string;
    expect(stored).not.toContain(sim.apiKey);
  });
});
