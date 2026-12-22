import { promises as fs, readFileSync } from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as path from 'node:path';
import { initCa, issue, openCa, revoke } from '../src/ca';
import { generateKey, publicPem, writeAtomic, writePrivateKey } from '../src/keys';
import { HEARTBEAT_FORMAT, METRICS_FORMAT, OPERATIONS } from '../src/protocol';
import { DEPLOYMENT, LOCATIONS, makeEnv, OTHER, startGateway, tempDir, type ClientFiles, type Env } from './helpers';

interface Res { status: number; body: string; headers: http.IncomingHttpHeaders }

function call(url: string, env: Env, who: ClientFiles | null, method: string, p: string, body?: unknown, raw?: string, contentType = 'application/json'): Promise<Res> {
  const u = new URL(url);
  const data = raw ?? (body === undefined ? undefined : JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: u.hostname, port: u.port, method, path: p, ca: readFileSync(env.caCertFile), servername: 'localhost', agent: false,
      ...(who ? { cert: readFileSync(who.certFile), key: readFileSync(who.keyFile) } : {}),
      headers: data !== undefined ? { 'content-type': contentType, 'content-length': Buffer.byteLength(data) } : {},
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode!, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

export function heartbeat(code = DEPLOYMENT.code, extra: Record<string, unknown> = {}) {
  return {
    format: HEARTBEAT_FORMAT, deployment: code, sent_at: new Date().toISOString(), product_version: '1.0.0', status: 'healthy',
    components: { api: 'healthy', database: 'healthy' }, licence: { standing: 'in_term', licence_id: null }, locations: LOCATIONS,
    cancellation_list_sequence: null, certificate_not_after: new Date(Date.now() + 86_400_000).toISOString(), link: { offline_since: null, consecutive_failures: 0 },
    ...extra,
  };
}

function metrics(code = DEPLOYMENT.code, extra: Record<string, unknown> = {}) {
  return {
    format: METRICS_FORMAT, deployment: code, period_start: new Date(Date.now() - 60_000).toISOString(), period_end: new Date().toISOString(),
    gauges: { availability_pct: 99.9, queue_depth: 3 }, counters: { http_requests: 1200, http_errors: 2 }, states: { backup_status: 'ok' }, ...extra,
  };
}

const metricsText = (port: number) => new Promise<string>((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: '/metrics' }, (res) => {
    let s = '';
    res.on('data', (c) => (s += c));
    res.on('end', () => resolve(s));
  }).on('error', reject);
});

/** A connection the gateway refuses fails in the handshake or on the first request. */
async function refused(p: Promise<Res>): Promise<void> {
  await expect(p).rejects.toThrow(/certificate|alert|socket hang up|ECONNRESET|EPIPE|handshake|unknown ca|revoked|expired/i);
}

describe('gateway', () => {
  let env: Env;
  let gw: Awaited<ReturnType<typeof startGateway>>;

  beforeEach(async () => {
    env = await makeEnv();
    await env.writeRevocations(3);
    await env.addRelease('1.1.0');
    gw = await startGateway(env);
  });
  afterEach(async () => {
    await gw?.gateway.stop();
  });

  it('accepts a heartbeat and records it for the certificate\'s deployment', async () => {
    const r = await call(gw.url, env, env.client, 'POST', '/v1/heartbeat', heartbeat());
    expect(r.status).toBe(202);
    const body = JSON.parse(r.body);
    expect(body).toMatchObject({ accepted: true, cancellation_list_sequence: 3, latest_release: '1.1.0', location_drift: [] });
    expect(env.heartbeats).toEqual([{ deploymentId: DEPLOYMENT.id, productVersion: '1.0.0', status: 'healthy', metrics: {} }]);
    const a = env.audit.find((x) => x.operation === 'heartbeat')!;
    expect(a).toMatchObject({ deployment: DEPLOYMENT.code, certificate_serial: env.client.serial, outcome: 'ok', status: 202, method: 'POST' });
    expect(Object.keys(a).sort()).toEqual(['at', 'bytes_out', 'certificate_serial', 'deployment', 'method', 'operation', 'outcome', 'request_id', 'status', 'target', 'type']);
  });

  it('maps each certificate to its own deployment', async () => {
    expect((await call(gw.url, env, env.other, 'POST', '/v1/heartbeat', heartbeat(OTHER.code))).status).toBe(202);
    expect(env.heartbeats.map((h) => h.deploymentId)).toEqual([OTHER.id]);
  });

  it('refuses a body that names another deployment than the certificate', async () => {
    const r = await call(gw.url, env, env.client, 'POST', '/v1/heartbeat', heartbeat(OTHER.code));
    expect(r.status).toBe(403);
    expect(JSON.parse(r.body).error).toBe('refused_deployment_mismatch');
    const m = await call(gw.url, env, env.client, 'POST', '/v1/metrics', metrics(OTHER.code));
    expect(m.status).toBe(403);
    // Smuggling a deployment id field is refused by the schema.
    const s = await call(gw.url, env, env.client, 'POST', '/v1/heartbeat', heartbeat(DEPLOYMENT.code, { deployment_id: OTHER.id }));
    expect(s.status).toBe(422);
    expect(env.heartbeats).toEqual([]);
    expect(env.audit.filter((a) => a.outcome === 'refused_deployment_mismatch')).toHaveLength(2);
  });

  it('refuses a connection without a client certificate', async () => {
    await refused(call(gw.url, env, null, 'GET', '/v1/cancellation-list'));
    expect(await metricsText(gw.metricsPort!)).toMatch(/thyron_link_handshake_failures_total\{reason="no_certificate"\} 1/);
    expect(env.audit.some((a) => a.operation === 'handshake' && a.outcome === 'refused_no_certificate' && a.deployment === null)).toBe(true);
  });

  it('refuses a certificate from another CA, even for a known deployment code', async () => {
    const otherDir = path.join(await tempDir(), 'ca');
    await initCa(otherDir);
    const foreign = await openCa(otherDir);
    const k = generateKey();
    const r = await issue(foreign, { profile: 'client', deploymentCode: DEPLOYMENT.code, deploymentId: DEPLOYMENT.id, publicKeyPem: publicPem(k.publicKey) });
    const dir = await tempDir();
    await writePrivateKey(path.join(dir, 'k.pem'), k.privateKey);
    await writeAtomic(path.join(dir, 'c.pem'), r.certPem);
    await refused(call(gw.url, env, { certFile: path.join(dir, 'c.pem'), keyFile: path.join(dir, 'k.pem'), serial: r.serial }, 'GET', '/v1/cancellation-list'));
    expect(env.audit.some((a) => a.outcome === 'refused_untrusted')).toBe(true);
  });

  it('refuses a revoked certificate: in the handshake once the CRL lists it, and at once when the allow-list drops it', async () => {
    await revoke(env.ca, env.client.serial, 'keyCompromise');
    // Only the allow-list republished: the handshake passes, the request is refused.
    const crlBefore = await fs.readFile(env.crlFile);
    await env.publishTrust();
    await fs.writeFile(env.crlFile, crlBefore);
    await gw.gateway.reload();
    const r = await call(gw.url, env, env.client, 'GET', '/v1/cancellation-list');
    expect(r.status).toBe(403);
    expect(JSON.parse(r.body).error).toBe('refused_not_allowed');
    // CRL republished too: refused in the TLS handshake.
    await env.publishTrust();
    await gw.gateway.reload();
    await refused(call(gw.url, env, env.client, 'GET', '/v1/cancellation-list'));
    expect(await metricsText(gw.metricsPort!)).toMatch(/thyron_link_handshake_failures_total\{reason="revoked"\} 1/);
    // The other deployment is unaffected.
    expect((await call(gw.url, env, env.other, 'GET', '/v1/cancellation-list')).status).toBe(200);
  });

  it('refuses an expired certificate', async () => {
    const expired = await env.issueClient('zz-hybrid-03', '11111111-2222-4333-8444-555555555555', { now: new Date(Date.now() - 20 * 86_400_000), notBefore: new Date(Date.now() - 21 * 86_400_000), days: 10 });
    await refused(call(gw.url, env, expired, 'GET', '/v1/cancellation-list'));
    expect(env.audit.some((a) => a.outcome === 'refused_expired')).toBe(true);
  });

  it('refuses a certificate the CA issued but the allow-list does not name (a server certificate used as a client)', async () => {
    const gwCert = { certFile: env.serverCertFile, keyFile: env.serverKeyFile, serial: '' };
    // OpenSSL refuses a server-only certificate for client authentication.
    await refused(call(gw.url, env, gwCert, 'GET', '/v1/cancellation-list'));
    expect(env.audit.some((a) => a.outcome === 'refused_wrong_purpose')).toBe(true);
  });

  it('offers only the allow-listed operations', async () => {
    expect(OPERATIONS.map((o) => `${o.method} ${o.name}`)).toEqual(['POST heartbeat', 'POST metrics', 'GET cancellation_list', 'GET release_index', 'GET release_file']);
    for (const [method, p] of [['GET', '/'], ['GET', '/v1/admin'], ['POST', '/v1/cancellation-list'], ['GET', '/v1/heartbeat'], ['DELETE', '/v1/heartbeat'],
      ['PUT', '/v1/metrics'], ['GET', '/v1/tenants'], ['POST', '/v1/releases'], ['GET', '/api/v1/global/deployments'], ['GET', '/v1/releases/1.1.0/files/../../ca/ca.key.pem']] as const) {
      const r = await call(gw.url, env, env.client, method, p, method === 'POST' || method === 'PUT' ? {} : undefined);
      expect([p, r.status]).toEqual([p, 404]);
    }
    expect(env.audit.filter((a) => a.outcome === 'refused_operation').length).toBeGreaterThanOrEqual(9);
    // A file not listed in the signed manifest is never served, even if it is on disk.
    await fs.writeFile(path.join(env.releasesDir, '1.1.0', 'extra.txt'), 'not in the manifest');
    expect((await call(gw.url, env, env.client, 'GET', '/v1/releases/1.1.0/files/extra.txt')).status).toBe(404);
    expect((await call(gw.url, env, env.client, 'GET', '/v1/releases/9.9.9/files/thyron-release.json')).status).toBe(404);
  });

  it('accepts aggregate metrics and refuses free text in any form', async () => {
    expect((await call(gw.url, env, env.client, 'POST', '/v1/metrics', metrics())).status).toBe(202);
    const secret = 'Minister\'s private message about the case';
    const attempts: Record<string, unknown>[] = [
      metrics(DEPLOYMENT.code, { note: secret }),
      metrics(DEPLOYMENT.code, { gauges: { availability_pct: secret } }),
      metrics(DEPLOYMENT.code, { gauges: { [secret]: 1 } }),
      metrics(DEPLOYMENT.code, { counters: { http_requests: 1.5 } }),
      metrics(DEPLOYMENT.code, { counters: { tenant_names: 3 } }),
      metrics(DEPLOYMENT.code, { states: { backup_status: secret } }),
      metrics(DEPLOYMENT.code, { states: { comment: 'ok' } }),
      metrics(DEPLOYMENT.code, { gauges: { cpu_pct: 250 } }),
      metrics(DEPLOYMENT.code, { gauges: { queue_depth: { nested: secret } } }),
    ];
    for (const m of attempts) {
      const r = await call(gw.url, env, env.client, 'POST', '/v1/metrics', m);
      expect(r.status).toBe(422);
      expect(r.body).not.toContain(secret);
    }
    const hbAttempts: Record<string, unknown>[] = [
      heartbeat(DEPLOYMENT.code, { status: secret }),
      heartbeat(DEPLOYMENT.code, { message: secret }),
      heartbeat(DEPLOYMENT.code, { components: { api: secret } }),
      heartbeat(DEPLOYMENT.code, { components: { [secret]: 'healthy' } }),
      heartbeat(DEPLOYMENT.code, { licence: { standing: 'in_term', licence_id: secret } }),
      heartbeat(DEPLOYMENT.code, { licence: { standing: 'in_term', licence_id: null, holder: secret } }),
      heartbeat(DEPLOYMENT.code, { locations: { ...LOCATIONS, data_storage: [secret] } }),
      heartbeat(DEPLOYMENT.code, { product_version: secret }),
      heartbeat(DEPLOYMENT.code, { link: { offline_since: secret, consecutive_failures: 0 } }),
    ];
    for (const h of hbAttempts) {
      const r = await call(gw.url, env, env.client, 'POST', '/v1/heartbeat', h);
      expect(r.status).toBe(422);
      expect(r.body).not.toContain(secret);
    }
    expect(JSON.stringify(env.audit)).not.toContain(secret);
    expect(env.heartbeats).toEqual([]);
    // Not JSON, wrong type, or too large.
    expect((await call(gw.url, env, env.client, 'POST', '/v1/metrics', undefined, secret)).status).toBe(400);
    expect((await call(gw.url, env, env.client, 'POST', '/v1/metrics', undefined, secret, 'text/plain')).status).toBe(415);
    expect((await call(gw.url, env, env.client, 'POST', '/v1/metrics', undefined, JSON.stringify({ x: 'a'.repeat(9000) }))).status).toBe(413);
  });

  it('forwards the latest reported numbers with the next heartbeat', async () => {
    await call(gw.url, env, env.client, 'POST', '/v1/metrics', metrics());
    await call(gw.url, env, env.client, 'POST', '/v1/heartbeat', heartbeat());
    expect(env.heartbeats[0]!.metrics).toEqual({ availability_pct: 99.9, queue_depth: 3 });
  });

  it('flags locations outside the registration', async () => {
    const r = await call(gw.url, env, env.client, 'POST', '/v1/heartbeat', heartbeat(DEPLOYMENT.code, { locations: { ...LOCATIONS, ai_processing: ['us-east-1'] } }));
    expect(JSON.parse(r.body).location_drift).toEqual(['ai_processing']);
    expect(await metricsText(gw.metricsPort!)).toMatch(/thyron_link_location_drift\{deployment_id="gh-hybrid-01",kind="ai_processing"\} 1/);
  });

  it('rate-limits each deployment on its own', async () => {
    await gw.gateway.stop();
    gw = await startGateway(env, { rateLimitPerMinute: 1, rateLimitBurst: 3 });
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await call(gw.url, env, env.client, 'GET', '/v1/cancellation-list')).status);
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
    const r = await call(gw.url, env, env.client, 'GET', '/v1/cancellation-list');
    expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
    expect((await call(gw.url, env, env.other, 'GET', '/v1/cancellation-list')).status).toBe(200);
  });

  it('asks Plane B to retry when the control plane cannot record a heartbeat', async () => {
    env.controlPlane.failing = true;
    const r = await call(gw.url, env, env.client, 'POST', '/v1/heartbeat', heartbeat());
    expect(r.status).toBe(503);
    expect(r.headers['retry-after']).toBe('30');
  });

  it('serves the signed cancellation list and releases exactly as signed', async () => {
    const list = await call(gw.url, env, env.client, 'GET', '/v1/cancellation-list');
    expect(list.body).toBe(await fs.readFile(env.revocationsFile, 'utf8'));
    const index = JSON.parse((await call(gw.url, env, env.client, 'GET', '/v1/releases')).body);
    expect(index.releases.map((r: { version: string }) => r.version)).toEqual(['1.1.0']);
    const f = await call(gw.url, env, env.client, 'GET', '/v1/releases/1.1.0/files/images/core-api.tar');
    expect(f.body).toBe('image 1.1.0');
    for (let i = 0; i < 50 && !env.audit.some((a) => a.operation === 'release_file'); i++) await new Promise((r) => setTimeout(r, 10));
    expect(env.audit.find((a) => a.operation === 'release_file')).toMatchObject({ target: '1.1.0', bytes_out: 11 });
  });

  it('refuses to publish an older cancellation list or one that does not verify', async () => {
    await env.writeRevocations(2);
    await gw.gateway.reload();
    expect(JSON.parse((await call(gw.url, env, env.client, 'GET', '/v1/cancellation-list')).body).list.sequence).toBe(3);
    const f = JSON.parse(await fs.readFile(env.revocationsFile, 'utf8'));
    f.list.sequence = 9;
    await fs.writeFile(env.revocationsFile, JSON.stringify(f));
    await gw.gateway.reload();
    expect(JSON.parse((await call(gw.url, env, env.client, 'GET', '/v1/cancellation-list')).body).list.sequence).toBe(3);
  });

  it('keeps the trust material in use when a replacement is refused', async () => {
    const good = await fs.readFile(env.allowListFile, 'utf8');
    const bad = JSON.parse(good);
    bad.entries = [];
    await fs.writeFile(env.allowListFile, JSON.stringify(bad));
    await gw.gateway.reload();
    expect((await call(gw.url, env, env.client, 'GET', '/v1/cancellation-list')).status).toBe(200);
    expect(await metricsText(gw.metricsPort!)).toMatch(/thyron_link_trust_reload_failures_total 1/);
  });

  it('exposes the metrics named in METRICS.md', async () => {
    await call(gw.url, env, env.client, 'POST', '/v1/heartbeat', heartbeat(DEPLOYMENT.code, { cancellation_list_sequence: 3 }));
    const text = await metricsText(gw.metricsPort!);
    for (const name of ['thyron_link_requests_total', 'thyron_link_last_contact_timestamp_seconds', 'thyron_link_client_certificate_expiry_timestamp_seconds',
      'thyron_link_reported_cancellation_list_sequence', 'thyron_link_served_cancellation_list_sequence', 'thyron_link_reported_licence_standing',
      'thyron_link_crl_next_update_timestamp_seconds']) expect(text).toContain(`# TYPE ${name}`);
    expect(text).toContain('thyron_link_requests_total{deployment_id="gh-hybrid-01",operation="heartbeat",outcome="ok"} 1');
    const metricsMd = await fs.readFile(path.join(__dirname, '..', '..', '..', 'infra', 'monitoring', 'METRICS.md'), 'utf8');
    for (const m of text.matchAll(/^# TYPE (\S+)/gm)) expect(metricsMd).toContain(`\`${m[1]}\``);
  });
});
