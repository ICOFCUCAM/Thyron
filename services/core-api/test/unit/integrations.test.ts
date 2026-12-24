import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';
import { buildCalendar, fold, icsText } from '../../src/integrations/ical';
import { indicatorsFromCsv, indicatorsFromJson, indicatorsFromStix, parseCsv } from '../../src/integrations/exchange';
import { InProcessLiveChannel, channelKey } from '../../src/integrations/live';
import { checkUrlShape, checkedAddress, OutboundRefused, RecordingTransport, retryAfterSeconds } from '../../src/integrations/outbound';
import { bearer, issueSecret, safeEqual, secretHash, secretKind } from '../../src/integrations/secrets';
import { csvField, toCsv, watermarkCsv, watermarkJson, watermarkLine, type Watermark } from '../../src/integrations/watermark';
import { classify, newWebhookSecret, signWebhook, verifyWebhook, webhookBody, type ClaimedDelivery } from '../../src/integrations/webhooks';
import { assertVapidKeys, attentionPayload, encryptPayload, generateVapidKeys, pushOutcome, vapidAuthorization, WebPushSender } from '../../src/integrations/webpush';
import { SimulatedWorkplace, workplaceFromEnv } from '../../src/integrations/workplace';
import { brokerFromEnv, SimulatedIdentityBroker } from '../../src/integrations/identity-broker';
import { pushSenderFromEnv } from '../../src/integrations/runner';
import { MemoryRateCounter } from '../../src/commercial/rate-limit';

const b64u = (b: Buffer) => b.toString('base64url');
const hmac = (k: Buffer, d: Buffer) => createHmac('sha256', k).update(d).digest();

/** A browser's side of RFC 8291: decrypts what the push service delivers to the device. */
function deviceDecrypt(body: Buffer, ua: ReturnType<typeof createECDH>, auth: Buffer): Buffer {
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  const idlen = body.readUInt8(20);
  const asPublic = body.subarray(21, 21 + idlen);
  const ct = body.subarray(21 + idlen);
  expect(rs).toBe(4096);
  const shared = ua.computeSecret(asPublic);
  const prkKey = hmac(auth, shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01', 'binary')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01', 'binary')).subarray(0, 12);
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  let end = plain.length - 1;
  while (plain[end] === 0) end--;
  expect(plain[end]).toBe(2);
  return plain.subarray(0, end);
}

function device() {
  const ua = createECDH('prime256v1'); ua.generateKeys();
  const auth = randomBytes(16);
  return { ua, auth, keys: { endpoint: 'https://push.example.com/send/abc', p256dh: b64u(ua.getPublicKey()), auth: b64u(auth) } };
}

describe('Web Push (RFC 8291, RFC 8292)', () => {
  // Test keys are generated here, at test time; none is committed.
  const vapid = { ...generateVapidKeys(), subject: 'mailto:operations@example.org' };

  it('the payload is only "something needs your attention" and the notice id', () => {
    const id = randomUUID();
    expect(JSON.parse(attentionPayload(id))).toEqual({ type: 'thyron.attention', id });
    expect(() => attentionPayload('Minister resigns: draft statement')).toThrow();
  });

  it('a device decrypts what was sent, and sees nothing but the attention payload', async () => {
    const d = device();
    const t = new RecordingTransport(() => ({ status: 201, retryAfterSeconds: null, durationMs: 1 }));
    const sender = new WebPushSender(vapid, t);
    const id = randomUUID();
    expect(await sender.send(d.keys, id, true)).toBe('sent');
    const sent = t.sent[0]!;
    expect(sent.headers['content-encoding']).toBe('aes128gcm');
    expect(sent.headers.urgency).toBe('high');
    const plain = deviceDecrypt(sent.body as Buffer, d.ua, d.auth).toString('utf8');
    expect(JSON.parse(plain)).toEqual({ type: 'thyron.attention', id });
    expect(Object.keys(JSON.parse(plain)).sort()).toEqual(['id', 'type']);
  });

  it('pads every payload to the same 32-byte multiple', () => {
    const d = device();
    const a = encryptPayload(Buffer.from(attentionPayload(randomUUID())), d.keys.p256dh, d.keys.auth);
    const b = encryptPayload(Buffer.from(attentionPayload(randomUUID())), d.keys.p256dh, d.keys.auth);
    expect(a.length).toBe(b.length);
  });

  it('signs a VAPID token for the push service\'s origin that verifies with the public key', () => {
    const now = Date.UTC(2026, 11, 24);
    const h = vapidAuthorization('https://push.example.com/send/abc?x=1', vapid, now);
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h)!;
    expect(m[4]).toBe(vapid.publicKey);
    const claims = JSON.parse(Buffer.from(m[2]!, 'base64url').toString());
    expect(claims).toEqual({ aud: 'https://push.example.com', exp: now / 1000 + 43200, sub: 'mailto:operations@example.org' });
    const pub = Buffer.from(vapid.publicKey, 'base64url');
    const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }, format: 'jwk' });
    expect(verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(m[3]!, 'base64url'))).toBe(true);
  });

  it('refuses a key pair that does not belong together, naming the variable but never the value', () => {
    const other = generateVapidKeys();
    expect(() => assertVapidKeys({ ...vapid, privateKey: other.privateKey })).toThrow(/^WEB_PUSH_VAPID_PRIVATE_KEY: does not match/);
    try { assertVapidKeys({ ...vapid, privateKey: other.privateKey }); } catch (e) { expect(String(e)).not.toContain(other.privateKey); }
    expect(() => assertVapidKeys({ ...vapid, subject: 'ops' })).toThrow(/WEB_PUSH_VAPID_SUBJECT/);
  });

  it('push is off without the deployment\'s keys, and the three go together', () => {
    expect(pushSenderFromEnv({})).toBeNull();
    expect(() => pushSenderFromEnv({ WEB_PUSH_VAPID_PUBLIC_KEY: vapid.publicKey })).toThrow(/go together/);
    expect(pushSenderFromEnv({ WEB_PUSH_VAPID_PUBLIC_KEY: vapid.publicKey, WEB_PUSH_VAPID_PRIVATE_KEY: vapid.privateKey, WEB_PUSH_VAPID_SUBJECT: vapid.subject })?.publicKey)
      .toBe(vapid.publicKey);
  });

  it('maps push service answers to queue outcomes', () => {
    expect([201, 410, 404, 429, 503, 0, 400, 413].map((status) => pushOutcome({ status }))).toEqual(['sent', 'gone', 'gone', 'retry', 'retry', 'retry', 'rejected', 'rejected']);
  });

  it('never sends to a private push endpoint', async () => {
    const d = device();
    const sender = new WebPushSender(vapid, new RecordingTransport(undefined, async () => ['10.0.0.8']));
    await expect(sender.send(d.keys, randomUUID(), false)).rejects.toBeInstanceOf(OutboundRefused);
  });
});

describe('Standard Webhooks signatures (as FlyttMail signs to THYRON, M19)', () => {
  const secret = newWebhookSecret();
  const body = '{"type":"incident.declared"}';
  const ts = 1_766_534_400;

  it('signs "<id>.<timestamp>.<body>" with HMAC-SHA256 of the base64 secret', () => {
    const expected = createHmac('sha256', Buffer.from(secret.slice(6), 'base64')).update(`msg_1.${ts}.${body}`).digest('base64');
    expect(signWebhook([secret], 'msg_1', ts, body)).toBe(`v1,${expected}`);
  });

  it('verifies, and refuses a changed body, another secret, or an old timestamp', () => {
    const headers = { 'webhook-id': 'msg_1', 'webhook-timestamp': String(ts), 'webhook-signature': signWebhook([secret], 'msg_1', ts, body) };
    expect(verifyWebhook(secret, headers, body, ts * 1000)).toBe(true);
    expect(verifyWebhook(secret, headers, body + ' ', ts * 1000)).toBe(false);
    expect(verifyWebhook(newWebhookSecret(), headers, body, ts * 1000)).toBe(false);
    expect(verifyWebhook(secret, headers, body, (ts + 301) * 1000)).toBe(false);
  });

  it('during a rotation both secrets sign, so a receiver on either verifies', () => {
    const next = newWebhookSecret();
    const sig = signWebhook([next, secret], 'msg_2', ts, body);
    expect(sig.split(' ')).toHaveLength(2);
    for (const s of [secret, next]) expect(verifyWebhook(s, { 'webhook-id': 'msg_2', 'webhook-timestamp': String(ts), 'webhook-signature': sig }, body, ts * 1000)).toBe(true);
  });

  it('sends the event in the Standard Webhooks shape, and classifies answers', () => {
    const d: ClaimedDelivery = { delivery_id: randomUUID(), tenant_id: randomUUID(), endpoint_id: randomUUID(), url: 'https://hooks.example.com/x', secret_ref: 'vault://x',
      previous_secret_ref: null, attempt: 1, event_id: randomUUID(), event_type: 'incident.declared', occurred_at: new Date('2026-12-24T10:00:00Z'), workspace_id: null,
      aggregate_type: 'incident', aggregate_id: randomUUID(), payload: { severity: 'SEV2' } };
    expect(JSON.parse(webhookBody(d))).toEqual({ type: 'incident.declared', timestamp: '2026-12-24T10:00:00.000Z',
      data: { event_id: d.event_id, workspace_id: null, aggregate_type: 'incident', aggregate_id: d.aggregate_id, payload: { severity: 'SEV2' } } });
    expect([200, 204, 301, 400, 404, 408, 429, 500, 0].map(classify)).toEqual(['delivered', 'delivered', 'failed', 'failed', 'failed', 'retry', 'retry', 'retry', 'retry']);
  });
});

describe('SSRF protection: no private or link-local destinations', () => {
  it.each([
    ['http://hooks.example.com/x', 'scheme'], ['https://user:pw@hooks.example.com/x', 'credentials'], ['https://hooks.example.com:22/x', 'port'],
    ['https://127.0.0.1/x', 'private_address'], ['https://10.1.2.3/x', 'private_address'], ['https://169.254.169.254/latest/meta-data', 'private_address'],
    ['https://[::1]/x', 'private_address'], ['https://[fe80::1]/x', 'private_address'], ['https://[fd00::1]/x', 'private_address'],
    ['https://metadata.internal/x', 'private_address'], ['https://printer.local/x', 'private_address'], ['https://app.localhost/x', 'private_address'],
    ['not a url', 'invalid_url'],
  ])('%s is refused (%s)', (url, reason) => {
    expect(() => checkUrlShape(url)).toThrow(OutboundRefused);
    try { checkUrlShape(url); } catch (e) { expect((e as OutboundRefused).reason).toBe(reason); }
  });

  it('accepts a public https address on 443 or a high port', () => {
    expect(checkUrlShape('https://hooks.example.com/x').host).toBe('hooks.example.com');
    expect(checkUrlShape('https://hooks.example.com:8443/x').port).toBe('8443');
  });

  it.each([['192.168.1.5'], ['172.20.0.1'], ['100.64.0.1'], ['0.0.0.0'], ['::ffff:10.0.0.1'], ['fc00::5']])('a name that resolves to %s is refused', async (addr) => {
    await expect(checkedAddress(new URL('https://hooks.example.com/x'), async () => [addr])).rejects.toMatchObject({ reason: 'private_address' });
  });

  it('refuses when any resolved address is private (DNS rebinding), and when the name does not resolve', async () => {
    await expect(checkedAddress(new URL('https://hooks.example.com/x'), async () => ['93.184.215.14', '10.0.0.1'])).rejects.toMatchObject({ reason: 'private_address' });
    await expect(checkedAddress(new URL('https://hooks.example.com/x'), async () => [])).rejects.toMatchObject({ reason: 'unresolvable' });
    expect(await checkedAddress(new URL('https://hooks.example.com/x'), async () => ['93.184.215.14'])).toBe('93.184.215.14');
  });

  it('reads Retry-After as seconds or a date, capped at an hour', () => {
    const now = Date.UTC(2026, 11, 24, 10);
    expect(retryAfterSeconds('120', now)).toBe(120);
    expect(retryAfterSeconds(new Date(now + 90_000).toUTCString(), now)).toBe(90);
    expect(retryAfterSeconds('86400', now)).toBe(3600);
    expect(retryAfterSeconds(undefined, now)).toBeNull();
  });
});

describe('secrets shown once and stored hashed', () => {
  it.each([['api_key', 'thyk_'], ['scim_token', 'thyscim_'], ['calendar_feed', 'thycal_'], ['share_link', 'thyshr_']] as const)('%s', (kind, prefix) => {
    const a = issueSecret(kind); const b = issueSecret(kind);
    expect(a.secret.startsWith(prefix)).toBe(true);
    expect(a.secret).not.toBe(b.secret);
    expect(a.sha256).toBe(secretHash(a.secret));
    expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(a.sha256).not.toContain(a.secret.slice(prefix.length, prefix.length + 8));
    expect(secretKind(a.secret)).toBe(kind);
    expect(a.secret.startsWith(a.prefix)).toBe(true);
    expect(a.prefix.length).toBeLessThan(a.secret.length - 30);
  });

  it('recognises only its own secrets, and compares in constant time', () => {
    expect(secretKind('thyk_short')).toBeNull();
    expect(secretKind('eyJhbGciOi.a.b')).toBeNull();
    expect(bearer('Bearer abcdefgh123')).toBe('abcdefgh123');
    expect(bearer('Basic abc')).toBeNull();
    expect(bearer(undefined)).toBeNull();
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('iCalendar feeds (RFC 5545)', () => {
  it('escapes text, folds long lines at 75 octets, and lists titles only', () => {
    expect(icsText('a,b;c\\d\ne')).toBe('a\\,b\\;c\\\\d\\ne');
    const long = 'SUMMARY:' + 'é'.repeat(60);
    const folded = fold(long);
    for (const line of folded.split('\r\n')) expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(75);
    expect(folded.split('\r\n').map((l, i) => (i === 0 ? l : l.slice(1))).join('')).toBe(long);
    const ics = buildCalendar('THYRON', [
      { uid: 'publication-1@thyron', start: new Date('2026-12-30T09:00:00Z'), summary: 'Publication: Budget statement' },
      { uid: 'authorisation-2@thyron', start: new Date('2027-01-15T00:00:00Z'), allDay: true, summary: 'Authorisation expires: LA-7' },
    ], new Date('2026-12-24T00:00:00Z'));
    expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(ics).toContain('DTSTART:20261230T090000Z');
    expect(ics).toContain('DTSTART;VALUE=DATE:20270115');
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(ics).not.toMatch(/DESCRIPTION/);
  });
});

describe('watermarks and CSV', () => {
  const w: Watermark = { recipientKind: 'person', recipientId: randomUUID(), recipientLabel: 'Amara N.', at: new Date('2026-12-24T10:00:00Z') };
  it('names the person and the time, on CSV and JSON', () => {
    expect(watermarkLine(w)).toContain('Amara N.');
    expect(watermarkLine(w)).toContain('2026-12-24T10:00:00.000Z');
    expect(watermarkCsv('a,b\r\n', w).split('\r\n')[0]!.startsWith('#')).toBe(true);
    expect(watermarkJson({ x: 1 }, w).watermark.recipient).toBe('Amara N.');
  });
  it('escapes cells that a spreadsheet would run as a formula', () => {
    for (const v of ['=SUM(A1)', '+1', '-2', '@x', '\tx']) expect(csvField(v).replace(/^"/, '').startsWith("'")).toBe(true);
    expect(toCsv(['a', 'b'], [{ a: 'x,"y"', b: null }])).toBe('a,b\r\n"x,""y""",\r\n');
  });
});

describe('indicator import (CSV, JSON, STIX 2.1)', () => {
  it('reads CSV with quotes and skips the watermark line', () => {
    expect(parseCsv('# THYRON export\r\na,b\r\n"x,1","y""z"\r\n')).toEqual([['a', 'b'], ['x,1', 'y"z']]);
    const r = indicatorsFromCsv('indicator_type,value,confidence\nphishing_domain,login-ministry.example,80\nnonsense,x,1\nmalicious_url,https://x.example/a,101\n');
    expect(r.indicators).toEqual([{ indicator_type: 'phishing_domain', value: 'login-ministry.example', confidence: 80, description: null }]);
    expect(r.rejected.map((x) => x.reason)).toEqual(['unknown indicator_type', 'confidence must be 0-100']);
  });
  it('reads a JSON list', () => {
    expect(indicatorsFromJson([{ indicator_type: 'cyber', value: '203.0.113.9', confidence: 60 }]).indicators).toHaveLength(1);
    expect(() => indicatorsFromJson({ nope: true })).toThrow();
  });
  it('reads simple STIX patterns only, as THYRON exports them', () => {
    const bundle = { type: 'bundle', id: 'bundle--1', objects: [
      { type: 'indicator', spec_version: '2.1', id: 'indicator--1', pattern: "[domain-name:value = 'login-ministry.example']", pattern_type: 'stix', labels: ['phishing_domain'], confidence: 70 },
      { type: 'indicator', spec_version: '2.1', id: 'indicator--2', pattern: "[url:value = 'https://x.example/a']", pattern_type: 'stix', confidence: 40 },
      { type: 'indicator', spec_version: '2.1', id: 'indicator--3', pattern: "[file:hashes.MD5 = 'abc'] AND [ipv4-addr:value = '1.2.3.4']", pattern_type: 'stix' },
      { type: 'identity', id: 'identity--1', name: 'x' },
    ] };
    const r = indicatorsFromStix(bundle);
    expect(r.indicators.map((i) => [i.indicator_type, i.value])).toEqual([['phishing_domain', 'login-ministry.example'], ['malicious_url', 'https://x.example/a']]);
    expect(r.rejected).toHaveLength(1);
    expect(() => indicatorsFromStix({ type: 'not-a-bundle' })).toThrow();
  });
});

describe('live channel, simulators and rate limits', () => {
  it('delivers only to the channel subscribed, and stops after unsubscribing', () => {
    const live = new InProcessLiveChannel();
    const a = channelKey('t1', 'incident', 'i1'); const b = channelKey('t2', 'incident', 'i1');
    const got: string[] = [];
    const off = live.subscribe(a, (e) => got.push(e.id));
    live.publish({ channel: b, kind: 'message', id: 'x', at: '' });
    live.publish({ channel: a, kind: 'message', id: 'y', at: '' });
    off();
    live.publish({ channel: a, kind: 'message', id: 'z', at: '' });
    expect(got).toEqual(['y']);
  });

  it('workplace suites are registry entries, off until configured, simulated only outside production', async () => {
    const off = workplaceFromEnv({}, false);
    expect(off.entries().map((e) => [e.code, e.configured])).toEqual([['microsoft_365', false], ['google_workspace', false]]);
    const sim = workplaceFromEnv({ WORKPLACE_CONNECTOR_MICROSOFT_365_SIMULATED: 'true' }, false);
    expect(sim.entries().find((e) => e.code === 'microsoft_365')).toMatchObject({ configured: true, simulated: true });
    expect(() => workplaceFromEnv({ WORKPLACE_CONNECTOR_MICROSOFT_365_SIMULATED: 'true' }, true)).toThrow();
    const people = [1, 2, 3].map((n) => ({ externalId: `e${n}`, userName: `p${n}@example.org`, email: `p${n}@example.org`, displayName: null, active: true }));
    expect(await new SimulatedWorkplace('microsoft_365', 'Microsoft 365', people).listPeople(2)).toHaveLength(2);
  });

  it('the identity broker is off unless configured, and the simulator records providers and users', async () => {
    expect(brokerFromEnv({})).toBeNull();
    const b = new SimulatedIdentityBroker();
    await b.applyProvider({ tenantId: 't', alias: 'tabc-entra-123456', protocol: 'oidc', displayName: 'Entra', settings: { issuer: 'https://login.example.com' },
      clientSecret: null, emailDomains: [] });
    const s1 = await b.provisionUser({ alias: 'tabc-entra-123456', userName: 'amara@example.org', email: 'amara@example.org', displayName: null, externalId: null });
    expect(await b.provisionUser({ alias: 'tabc-entra-123456', userName: 'amara@example.org', email: 'amara@example.org', displayName: null, externalId: null })).toBe(s1);
    await b.setUserEnabled(s1, false);
    expect(b.users.get(s1)!.enabled).toBe(false);
    b.failNext = true;
    await expect(b.applyProvider({ tenantId: 't', alias: 'x', protocol: 'saml', displayName: 'x', settings: {}, clientSecret: null, emailDomains: [] })).rejects.toThrow();
  });

  it('a key\'s own limit is counted per key', async () => {
    const c = new MemoryRateCounter(60, () => 0);
    const takes = [];
    for (let i = 0; i < 3; i++) takes.push(await c.take('5a1d8f0e-0000-4000-8000-000000000001', 2));
    expect(takes.map((t) => t.allowed)).toEqual([true, true, false]);
    expect((await c.take('5a1d8f0e-0000-4000-8000-000000000002', 2)).allowed).toBe(true);
  });
});

describe('the deployment VAPID key script', () => {
  it('prints a valid pair that the sender accepts (and nothing else)', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { execFileSync } = require('node:child_process') as typeof import('node:child_process');
    const out = execFileSync(process.execPath, [require('node:path').join(__dirname, '../../scripts/vapid-keys.mjs')], { encoding: 'utf8' });
    const lines = out.trim().split('\n');
    expect(lines.map((l) => l.split('=')[0])).toEqual(['WEB_PUSH_VAPID_PUBLIC_KEY', 'WEB_PUSH_VAPID_PRIVATE_KEY']);
    const [publicKey, privateKey] = lines.map((l) => l.slice(l.indexOf('=') + 1));
    expect(() => assertVapidKeys({ publicKey: publicKey!, privateKey: privateKey!, subject: 'mailto:ops@example.org' })).not.toThrow();
  });
});
