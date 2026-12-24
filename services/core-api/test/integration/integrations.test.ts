import { createDecipheriv, createECDH, createHmac, randomBytes } from 'node:crypto';
import request from 'supertest';
import { SimulatedIdentityBroker } from '../../src/integrations/identity-broker';
import { RecordingTransport, type OutboundRequest, type OutboundResponse } from '../../src/integrations/outbound';
import { IntegrationsRunner } from '../../src/integrations/runner';
import { verifyWebhook } from '../../src/integrations/webhooks';
import { generateVapidKeys, WebPushSender } from '../../src/integrations/webpush';
import { startHarness, T_A, W_A1, type Harness } from './harness';

// Milestone M21, workstream E (migrations 0054-0056): SCIM provisioning through single sign-on that THYRON approved, workspace API keys
// on the public API with their rate limits, signed webhooks with SSRF refusals and retries, calendar feeds, and Web Push payloads that
// carry no customer content. Every outside party is a simulator: no live call is made.
let h: Harness;
const broker = new SimulatedIdentityBroker();
let answer: (r: OutboundRequest) => OutboundResponse = () => ({ status: 204, retryAfterSeconds: null, durationMs: 3 });
let resolveTo = ['93.184.215.14'];
const webhooks = new RecordingTransport((r) => answer(r), async () => resolveTo);
const pushes = new RecordingTransport(() => ({ status: 201, retryAfterSeconds: null, durationMs: 2 }));
const vapid = { ...generateVapidKeys(), subject: 'mailto:operations@example.org' };   // generated at test time, never committed
const http = () => request(h.app.getHttpServer());
const runner = () => h.app.get(IntegrationsRunner);
let owner: string;

async function switches(on: Record<string, boolean>) {
  await h.admin.query(`SELECT set_config('app.change_reason', 'M21 integration test', false)`);
  await h.admin.query(`UPDATE national.environments SET configuration = configuration || jsonb_build_object('feature_switches', $1::jsonb)
    WHERE id = 'e0000000-0000-0000-0000-000000000001'`, [JSON.stringify(on)]);
}

beforeAll(async () => {
  h = await startHarness({ staff: true, worker: true, env: { PUBLISHING_RUN_ON_REQUEST: 'false', MONITORING_RUN_ON_REQUEST: 'false', DATA_EXPORT_RUN_ON_REQUEST: 'false' },
    deps: { identityBroker: broker, webhookTransport: webhooks, pushSender: new WebPushSender(vapid, pushes) } });
  owner = await h.token('idp|owner-a');
});
afterAll(async () => { await h?.close(); });

describe('single sign-on and SCIM 2.0', () => {
  let scim: string; let userId: string; let groupId: string;
  const s = () => ({ authorization: `Bearer ${scim}`, 'content-type': 'application/scim+json' });

  it('the owner asks, THYRON approves, the broker gets the provider, and a SCIM token is shown once', async () => {
    const r = await http().post('/api/v1/organisation/identity-providers').set('authorization', `Bearer ${owner}`)
      .send({ protocol: 'oidc', display_name: 'Ministry Entra', settings: { issuer: 'https://login.example.com/t1', client_id: 'thyron' }, client_secret: 'test-only-client-secret',
        email_domains: ['example.org'] });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ status: 'requested', has_client_secret: true });
    expect(JSON.stringify(r.body)).not.toContain('test-only-client-secret');
    const id = r.body.data.id;
    expect((await http().post(`/api/v1/organisation/identity-providers/${id}/scim-tokens`).set('authorization', `Bearer ${owner}`)).status).toBeGreaterThanOrEqual(400);
    const d = await http().post(`/api/v1/global/identity-providers/${id}/decision`).set('authorization', `Bearer ${await h.staffToken('staff|admin')}`)
      .send({ approve: true, note: 'Checked with the customer\'s IT' });
    expect(d.status).toBe(201);
    expect(d.body.data.status).toBe('active');
    const applied = [...broker.providers.values()][0]!;
    expect(applied).toMatchObject({ tenantId: T_A, protocol: 'oidc', clientSecret: 'test-only-client-secret', emailDomains: ['example.org'] });
    const t = await http().post(`/api/v1/organisation/identity-providers/${id}/scim-tokens`).set('authorization', `Bearer ${owner}`);
    expect(t.status).toBe(201);
    scim = t.body.data.token;
    expect(scim).toMatch(/^thyscim_/);
    const stored = (await h.admin.query('SELECT token_sha256 FROM identity.scim_tokens WHERE id = $1', [t.body.data.id])).rows[0].token_sha256;
    expect(stored).toMatch(/^[0-9a-f]{64}$/);
    expect(stored).not.toContain(scim);
    const list = await http().get('/api/v1/organisation/identity-providers').set('authorization', `Bearer ${owner}`);
    expect(JSON.stringify(list.body)).not.toContain(scim);
  });

  it('refuses a missing or wrong token with a SCIM error', async () => {
    const r = await http().get('/api/v1/scim/v2/Users').set('authorization', 'Bearer thyscim_' + 'x'.repeat(43));
    expect(r.status).toBe(401);
    expect(r.headers['content-type']).toContain('application/scim+json');
    expect(r.body.schemas).toEqual(['urn:ietf:params:scim:api:messages:2.0:Error']);
    expect((await http().get('/api/v1/scim/v2/Users').set('authorization', `Bearer ${owner}`)).status).toBe(401);
  });

  it('creates a user through the broker, and refuses a second with the same userName', async () => {
    const body = { schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName: 'amara@example.org', externalId: 'entra-1', name: { givenName: 'Amara', familyName: 'N.' },
      emails: [{ value: 'Amara@Example.org', primary: true }], active: true };
    const r = await http().post('/api/v1/scim/v2/Users').set(s()).send(body);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ userName: 'amara@example.org', active: true, emails: [{ value: 'amara@example.org', primary: true }], meta: { resourceType: 'User' } });
    userId = r.body.id;
    expect([...broker.users.values()].map((u) => u.userName)).toContain('amara@example.org');
    const again = await http().post('/api/v1/scim/v2/Users').set(s()).send(body);
    expect(again.status).toBe(409);
    expect(again.body.scimType).toBe('uniqueness');
    const f = await http().get('/api/v1/scim/v2/Users').query({ filter: 'userName eq "AMARA@example.org"' }).set(s());
    expect(f.body).toMatchObject({ totalResults: 1, Resources: [{ id: userId }] });
  });

  it('a group grants nothing until the owner maps it; then its members get the role', async () => {
    const g = await http().post('/api/v1/scim/v2/Groups').set(s()).send({ displayName: 'Analysts', members: [{ value: userId }] });
    expect(g.status).toBe(201);
    groupId = g.body.id;
    const member = () => h.admin.query(`SELECT m.role_code, m.status, m.provisioned_by FROM identity.memberships m JOIN identity.scim_users su ON su.user_id = m.user_id
      WHERE su.id = $1`, [userId]);
    expect((await member()).rows).toEqual([]);
    const m = await http().put(`/api/v1/organisation/scim-groups/${groupId}/mapping`).set('authorization', `Bearer ${owner}`).send({ role_code: 'analyst', workspace_id: W_A1 });
    expect(m.status).toBe(200);
    expect((await member()).rows).toEqual([{ role_code: 'analyst', status: 'active', provisioned_by: 'scim' }]);
    expect((await http().put(`/api/v1/organisation/scim-groups/${groupId}/mapping`).set('authorization', `Bearer ${owner}`)
      .send({ role_code: 'tenant_owner', workspace_id: W_A1 })).status).toBeGreaterThanOrEqual(400);
  });

  it('updates a user (PUT, PATCH), and deactivation ends their access at once and at the broker', async () => {
    const put = await http().put(`/api/v1/scim/v2/Users/${userId}`).set(s()).send({ userName: 'amara@example.org', displayName: 'Amara Nakato',
      emails: [{ value: 'amara@example.org', primary: true }], active: true });
    expect(put.status).toBe(200);
    expect(put.body.displayName).toBe('Amara Nakato');
    const off = await http().patch(`/api/v1/scim/v2/Users/${userId}`).set(s())
      .send({ schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'Replace', value: { active: false } }] });
    expect(off.status).toBe(200);
    expect(off.body.active).toBe(false);
    expect((await h.admin.query(`SELECT bool_and(m.status <> 'active') AS ended FROM identity.memberships m JOIN identity.scim_users su ON su.user_id = m.user_id
      WHERE su.id = $1`, [userId])).rows[0].ended).toBe(true);
    expect([...broker.users.values()].find((u) => u.userName === 'amara@example.org')!.enabled).toBe(false);
    const del = await http().delete(`/api/v1/scim/v2/Users/${userId}`).set(s());
    expect(del.status).toBe(204);
    expect((await http().get(`/api/v1/scim/v2/Users/${userId}`).set(s())).body.active).toBe(false);
    expect((await http().get('/api/v1/scim/v2/Users/00000000-0000-0000-0000-000000000001').set(s())).status).toBe(404);
  });

  it('removes members by PATCH and deletes groups', async () => {
    const p = await http().patch(`/api/v1/scim/v2/Groups/${groupId}`).set(s())
      .send({ Operations: [{ op: 'remove', path: `members[value eq "${userId}"]` }] });
    expect(p.status).toBe(200);
    expect(p.body.members).toEqual([]);
    expect((await http().delete(`/api/v1/scim/v2/Groups/${groupId}`).set(s())).status).toBe(204);
    expect((await http().get(`/api/v1/scim/v2/Groups/${groupId}`).set(s())).status).toBe(404);
  });
});

describe('workspace API keys and the public API (v1 preview)', () => {
  let key: string; let keyId: string;
  const pub = (k: string, path = '/api/v1/public/alerts') => http().get(path).set('authorization', `Bearer ${k}`);

  it('no key while the country has the public API off', async () => {
    const r = await http().post('/api/v1/integrations/api-keys').set('authorization', `Bearer ${owner}`).send({ workspace_id: W_A1, name: 'SIEM', scopes: ['alerts:read'] });
    expect(r.status).toBe(403);
  });

  it('a key is shown once, stored hashed, and reads only its scopes', async () => {
    await switches({ public_api: true });
    const r = await http().post('/api/v1/integrations/api-keys').set('authorization', `Bearer ${owner}`)
      .send({ workspace_id: W_A1, name: 'SIEM', scopes: ['alerts:read'], rate_limit_per_minute: 3 });
    expect(r.status).toBe(201);
    key = r.body.data.key; keyId = r.body.data.id;
    expect(key).toMatch(/^thyk_/);
    expect(key.startsWith(r.body.data.key_prefix)).toBe(true);
    const list = await http().get('/api/v1/integrations/api-keys').set('authorization', `Bearer ${owner}`);
    expect(JSON.stringify(list.body)).not.toContain(key);
    const ok = await pub(key);
    expect(ok.status).toBe(200);
    expect(ok.headers['thyron-api-version']).toBe('1.0.0-preview');
    expect(Array.isArray(ok.body.data)).toBe(true);
    expect((await pub(key, '/api/v1/public/incidents')).status).toBe(403);
    expect((await pub(owner)).status).toBe(401);
    expect((await pub('thyk_' + 'A'.repeat(43))).status).toBe(401);
    // A key is no person's token: the person's API refuses it.
    expect((await http().get('/api/v1/identity/me').set('authorization', `Bearer ${key}`)).status).toBe(401);
  });

  it('the key\'s own lower limit applies, with Retry-After', async () => {
    const seen: number[] = [];
    for (let i = 0; i < 4; i++) seen.push((await pub(key)).status);
    expect(seen).toContain(429);
    const r = await pub(key);
    expect(r.status).toBe(429);
    expect(r.headers['retry-after']).toBeDefined();
    expect(r.headers['ratelimit-limit']).toBe('3');
  });

  it('a revoked key stops at once, and so does every key when the country switches the API off', async () => {
    const r2 = await http().post('/api/v1/integrations/api-keys').set('authorization', `Bearer ${owner}`).send({ workspace_id: W_A1, name: 'Cases', scopes: ['cases:read'] });
    const k2 = r2.body.data.key as string;
    expect((await pub(k2, '/api/v1/public/cases')).status).toBe(200);
    expect((await http().post(`/api/v1/integrations/api-keys/${keyId}/revoke`).set('authorization', `Bearer ${owner}`).send({ reason: 'Rotated by the SIEM team' })).status).toBe(201);
    expect((await pub(key)).status).toBe(401);
    await switches({ public_api: false });
    expect((await pub(k2, '/api/v1/public/cases')).status).toBe(401);
  });
});

describe('signed webhooks', () => {
  let endpoint: string; let secret: string;

  it('refuses private, loopback, link-local and plain-http destinations', async () => {
    for (const url of ['https://10.0.0.5/hook', 'https://169.254.169.254/latest', 'https://[::1]/x', 'http://hooks.example.com/x', 'https://hooks.internal/x']) {
      const r = await http().post('/api/v1/integrations/webhooks').set('authorization', `Bearer ${owner}`).send({ workspace_id: null, url, event_types: ['incident.declared'] });
      expect(r.status).toBe(400);
      expect(r.body.errors[0].field).toBe('/url');
    }
  });

  it('a test delivery is signed with the endpoint\'s secret, shown once', async () => {
    const r = await http().post('/api/v1/integrations/webhooks').set('authorization', `Bearer ${owner}`)
      .send({ workspace_id: null, url: 'https://hooks.example.com/thyron', event_types: ['incident.declared'] });
    expect(r.status).toBe(201);
    endpoint = r.body.data.id; secret = r.body.data.signing_secret;
    expect(secret).toMatch(/^whsec_/);
    const row = (await h.admin.query('SELECT secret_ref FROM events.webhook_endpoints WHERE id = $1', [endpoint])).rows[0];
    expect(row.secret_ref).toMatch(/^vault:\/\//);
    expect((await http().post(`/api/v1/integrations/webhooks/${endpoint}/test`).set('authorization', `Bearer ${owner}`)).status).toBe(201);
    expect((await runner().runOnce()).webhooks).toMatchObject({ delivered: 1 });
    const sent = webhooks.sent.at(-1)!;
    expect(sent.url).toBe('https://hooks.example.com/thyron');
    expect(verifyWebhook(secret, sent.headers, String(sent.body))).toBe(true);
    expect(JSON.parse(String(sent.body))).toMatchObject({ type: 'integrations.webhook.test', data: { aggregate_id: endpoint } });
  });

  it('retries with back-off and logs every attempt', async () => {
    answer = () => ({ status: 503, retryAfterSeconds: 120, durationMs: 5 });
    await http().post(`/api/v1/integrations/webhooks/${endpoint}/test`).set('authorization', `Bearer ${owner}`);
    expect((await runner().runOnce()).webhooks).toMatchObject({ retry: 1 });
    const log = await http().get(`/api/v1/integrations/webhooks/${endpoint}/deliveries`).set('authorization', `Bearer ${owner}`);
    const d = log.body.data[0];
    expect(d).toMatchObject({ status: 'pending', attempts: 1, last_status_code: 503 });
    expect(d.attempts_log[0]).toMatchObject({ attempt: 1, status_code: 503, outcome: 'retry' });
    expect(new Date(d.next_attempt_at).getTime() - Date.now()).toBeGreaterThan(100_000);
    answer = () => ({ status: 204, retryAfterSeconds: null, durationMs: 3 });
  });

  it('after a secret rotation both secrets sign during the overlap', async () => {
    const r = await http().post(`/api/v1/integrations/webhooks/${endpoint}/rotate-secret`).set('authorization', `Bearer ${owner}`).send({ overlap_hours: 24 });
    const next = r.body.data.signing_secret as string;
    expect(next).not.toBe(secret);
    await h.admin.query(`UPDATE events.webhook_deliveries SET next_attempt_at = now() WHERE endpoint_id = $1 AND status = 'pending'`, [endpoint]);
    await http().post(`/api/v1/integrations/webhooks/${endpoint}/test`).set('authorization', `Bearer ${owner}`);
    await runner().runOnce();
    const sent = webhooks.sent.at(-1)!;
    expect(sent.headers['webhook-signature']!.split(' ')).toHaveLength(2);
    for (const k of [secret, next]) expect(verifyWebhook(k, sent.headers, String(sent.body))).toBe(true);
  });

  it('a name that comes to resolve to a private address is refused at send time and the endpoint paused', async () => {
    resolveTo = ['10.20.30.40'];
    await http().post(`/api/v1/integrations/webhooks/${endpoint}/test`).set('authorization', `Bearer ${owner}`);
    const before = webhooks.sent.length;
    expect((await runner().runOnce()).webhooks).toMatchObject({ refused: 1 });
    expect(webhooks.sent.length).toBe(before);
    expect((await h.admin.query('SELECT status FROM events.webhook_endpoints WHERE id = $1', [endpoint])).rows[0].status).toBe('paused');
    resolveTo = ['93.184.215.14'];
  });
});

describe('calendar feeds', () => {
  it('a secret address, revocable and rotatable', async () => {
    const r = await http().post('/api/v1/calendar-feeds').set('authorization', `Bearer ${owner}`).send({ name: 'My publications', kinds: ['publications'] });
    expect(r.status).toBe(201);
    const path = new URL(r.body.data.url).pathname;
    expect(path).toMatch(/^\/api\/v1\/calendar-feeds\/ics\/thycal_/);
    const ics = await http().get(path);
    expect(ics.status).toBe(200);
    expect(ics.headers['content-type']).toContain('text/calendar');
    expect(ics.text.startsWith('BEGIN:VCALENDAR')).toBe(true);
    const list = await http().get('/api/v1/calendar-feeds').set('authorization', `Bearer ${owner}`);
    expect(JSON.stringify(list.body)).not.toContain(path.split('/').pop());
    const rot = await http().post(`/api/v1/calendar-feeds/${r.body.data.id}/rotate`).set('authorization', `Bearer ${owner}`);
    expect((await http().get(path)).status).toBe(404);
    const next = new URL(rot.body.data.url).pathname;
    expect((await http().get(next)).status).toBe(200);
    expect((await http().delete(`/api/v1/calendar-feeds/${r.body.data.id}`).set('authorization', `Bearer ${owner}`)).status).toBe(204);
    expect((await http().get(next)).status).toBe(404);
  });
});

describe('Web Push', () => {
  const b64u = (b: Buffer) => b.toString('base64url');
  const hmac = (k: Buffer, d: Buffer) => createHmac('sha256', k).update(d).digest();

  it('is off by default for the country', async () => {
    const s = await http().get('/api/v1/notifications/push').set('authorization', `Bearer ${owner}`);
    expect(s.body.data).toMatchObject({ available: false, switched_on: false, vapid_public_key: null });
  });

  it('a critical notice reaches the device as "something needs your attention" and its id, nothing more', async () => {
    await switches({ web_push: true });
    const s = await http().get('/api/v1/notifications/push').set('authorization', `Bearer ${owner}`);
    expect(s.body.data).toMatchObject({ available: true, vapid_public_key: vapid.publicKey });
    const ua = createECDH('prime256v1'); ua.generateKeys(); const auth = randomBytes(16);
    const dev = await http().post('/api/v1/notifications/push/devices').set('authorization', `Bearer ${owner}`)
      .send({ endpoint: 'https://push.example.com/send/device-1', keys: { p256dh: b64u(ua.getPublicKey()), auth: b64u(auth) }, device_label: 'Phone' });
    expect(dev.status).toBe(201);
    const notice = (await h.admin.query(`INSERT INTO notifications.notifications (tenant_id, user_id, kind, severity, subject_type, subject_id, params, event_id)
      VALUES ($1, '11111111-0000-0000-0000-0000000000a0', 'incident.declared', 'critical', 'incident', gen_random_uuid(),
              '{"severity": "SEV1", "title": "Ministry website defaced"}', gen_random_uuid()) RETURNING id`, [T_A])).rows[0].id;
    expect(await runner().sendPushes()).toMatchObject({ sent: 1 });
    const sent = pushes.sent.at(-1)!;
    expect(sent.headers.authorization).toMatch(/^vapid t=/);
    const body = sent.body as Buffer;
    expect(body.toString('latin1')).not.toContain('Ministry');
    const salt = body.subarray(0, 16); const idlen = body.readUInt8(20); const asPublic = body.subarray(21, 21 + idlen); const ct = body.subarray(21 + idlen);
    const ikm = hmac(hmac(auth, ua.computeSecret(asPublic)), Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic, Buffer.from([1])]));
    const prk = hmac(salt, ikm);
    const d = createDecipheriv('aes-128-gcm', hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01', 'binary')).subarray(0, 16),
      hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01', 'binary')).subarray(0, 12));
    d.setAuthTag(ct.subarray(ct.length - 16));
    const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
    const text = plain.subarray(0, plain.indexOf(2)).toString('utf8');
    expect(JSON.parse(text)).toEqual({ type: 'thyron.attention', id: notice });
    await switches({ web_push: false });
  });
});
