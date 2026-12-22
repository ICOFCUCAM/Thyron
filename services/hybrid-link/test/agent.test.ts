import { promises as fs } from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { Agent, backoffDelay } from '../src/agent';
import { LinkError, type LinkClient, type LinkResponse } from '../src/client';
import { checkHeartbeat } from '../src/protocol';
import { agentConfig, DEPLOYMENT, licenceFile, makeAgent, makeEnv, startGateway, tempDir, type Env } from './helpers';

/** A stand-in for the link that serves what a test puts in it, or fails like an unreachable Plane A. */
class FakeLink {
  down = false;
  list: string | null = null;
  heartbeats: Record<string, unknown>[] = [];
  async request(method: string, p: string, json?: unknown): Promise<LinkResponse> {
    if (this.down) throw new LinkError('the gateway cannot be reached: ECONNREFUSED', 'connect');
    const ok = (status: number, body: string): LinkResponse => ({ status, headers: {}, body: Buffer.from(body) });
    if (method === 'POST' && p === '/v1/heartbeat') {
      this.heartbeats.push(json as Record<string, unknown>);
      return ok(202, JSON.stringify({ accepted: true, latest_release: null }));
    }
    if (p === '/v1/cancellation-list') return this.list ? ok(200, this.list) : ok(404, '{}');
    if (p === '/v1/releases') return ok(200, JSON.stringify({ format: 'thyron.link-release-index/1', generated_at: new Date().toISOString(), releases: [] }));
    return ok(404, '{}');
  }
  async download(): Promise<{ status: number; size: number; sha256: string }> {
    return { status: 404, size: 0, sha256: '' };
  }
}

async function fakeAgent(env: Env, link: FakeLink, extra = {}) {
  const stateDir = await tempDir('thyron-link-agent-');
  const agent = new Agent(agentConfig(env, 'https://link.example.invalid', stateDir, extra), link as unknown as LinkClient);
  await agent.init();
  return { agent, stateDir };
}

describe('agent: cancellation lists', () => {
  let env: Env;
  beforeEach(async () => {
    env = await makeEnv();
  });

  it('accepts a list signed by a trusted key and writes it, as signed, where the platform reads it', async () => {
    const link = new FakeLink();
    link.list = await env.writeRevocations(3, [{ licence_id: '9b2d7c1e-0f4a-4b8e-9c3d-2a1b0c9d8e7f', status: 'suspended', effective_at: '2026-01-01T00:00:00Z', reason: 'contract suspended' }]);
    const { agent, stateDir } = await fakeAgent(env, link);
    const r = await agent.cycle();
    expect(r).toMatchObject({ ok: true, heartbeat: 'sent', cancellationList: 'accepted' });
    expect(await fs.readFile(path.join(stateDir, 'thyron-revocations.json'), 'utf8')).toBe(link.list);
    expect(agent.acceptedSequence).toBe(3);
    expect((await agent.cycle()).cancellationList).toBe('unchanged');
    // The next heartbeat reports the sequence it holds.
    expect(link.heartbeats[1]!.cancellation_list_sequence).toBe(3);
  });

  it('refuses a tampered list and keeps the last verified one', async () => {
    const link = new FakeLink();
    link.list = await env.writeRevocations(3);
    const { agent, stateDir } = await fakeAgent(env, link);
    await agent.cycle();
    const good = await fs.readFile(path.join(stateDir, 'thyron-revocations.json'), 'utf8');
    const tampered = JSON.parse(await env.writeRevocations(4, [{ licence_id: '9b2d7c1e-0f4a-4b8e-9c3d-2a1b0c9d8e7f', status: 'terminated', effective_at: '2026-01-01T00:00:00Z', reason: 'contract ended' }]));
    tampered.list.entries = []; // a cancellation removed after signing
    link.list = JSON.stringify(tampered);
    expect((await agent.cycle()).cancellationList).toBe('refused');
    expect(agent.acceptedSequence).toBe(3);
    expect(await fs.readFile(path.join(stateDir, 'thyron-revocations.json'), 'utf8')).toBe(good);
    expect(agent.metrics.render()).toContain('thyron_link_agent_refused_total{deployment_id="gh-hybrid-01",kind="cancellation_list",reason="invalid_signature_or_shape"} 1');
  });

  it('refuses an older list, also after a restart', async () => {
    const link = new FakeLink();
    link.list = await env.writeRevocations(5);
    const { agent, stateDir } = await fakeAgent(env, link);
    await agent.cycle();
    link.list = await env.writeRevocations(4);
    expect((await agent.cycle()).cancellationList).toBe('refused');
    expect(agent.metrics.render()).toContain('reason="older_sequence"');
    // Restarted, with the older list copied over the stored one: still refused.
    await fs.writeFile(path.join(stateDir, 'thyron-revocations.json'), link.list);
    const again = new Agent(agentConfig(env, 'https://link.example.invalid', stateDir), link as unknown as LinkClient);
    await again.init();
    expect(again.acceptedSequence).toBe(5);
    expect((await again.cycle()).cancellationList).toBe('refused');
  });

  it('refuses a list signed by a key that is not trusted for cancellation lists', async () => {
    const link = new FakeLink();
    const { issueRevocationList, fileSigner, REVOCATION_LIST_FORMAT } = await import('@thyron/release-tools');
    const f = await issueRevocationList({ format: REVOCATION_LIST_FORMAT, sequence: 7, issued_at: new Date().toISOString(), entries: [] }, fileSigner(env.releaseKey));
    link.list = JSON.stringify(f);
    const { agent } = await fakeAgent(env, link);
    expect((await agent.cycle()).cancellationList).toBe('refused');
    expect(agent.acceptedSequence).toBeNull();
  });

  it('reports the licence standing it computes from the licence file and the verified list', async () => {
    const id = '9b2d7c1e-0f4a-4b8e-9c3d-2a1b0c9d8e7f';
    const dir = await tempDir();
    const lf = path.join(dir, 'licence.json');
    await fs.writeFile(lf, JSON.stringify(licenceFile(env, id)));
    const link = new FakeLink();
    link.list = await env.writeRevocations(1);
    const { agent } = await fakeAgent(env, link, { licenceFile: lf });
    await agent.cycle();
    await agent.cycle();
    expect(link.heartbeats[1]!.licence).toEqual({ standing: 'in_term', licence_id: id });
    link.list = await env.writeRevocations(2, [{ licence_id: id, status: 'terminated', effective_at: '2026-01-01T00:00:00Z', reason: 'contract terminated' }]);
    await agent.cycle();
    await agent.cycle();
    expect(link.heartbeats[3]!.licence).toEqual({ standing: 'cancelled', licence_id: id });
  });
});

describe('agent: offline behaviour', () => {
  it('backs off exponentially with jitter, up to a ceiling', () => {
    expect(backoffDelay(0, 60_000, 900_000)).toBe(60_000);
    expect([1, 2, 3, 4, 5, 6].map((n) => backoffDelay(n, 60_000, 900_000, () => 1))).toEqual([60_000, 120_000, 240_000, 480_000, 900_000, 900_000]);
    expect(backoffDelay(3, 60_000, 900_000, () => 0)).toBe(120_000);
    expect(backoffDelay(10_000, 60_000, 900_000, () => 1)).toBe(900_000);
  });

  it('survives Plane A being unreachable, keeps the last verified list and reports the outage when contact returns', async () => {
    const env = await makeEnv();
    const link = new FakeLink();
    link.list = await env.writeRevocations(2);
    let clock = Date.parse('2026-12-01T10:00:00Z');
    const { agent, stateDir } = await fakeAgent(env, link, { now: () => new Date(clock), intervalMs: 60_000, maxBackoffMs: 900_000 });
    await agent.cycle();
    const kept = await fs.readFile(path.join(stateDir, 'thyron-revocations.json'), 'utf8');
    link.down = true;
    const delays: number[] = [];
    for (let i = 0; i < 6; i++) {
      clock += 60_000;
      const r = await agent.cycle();
      expect(r.ok).toBe(false);
      delays.push(agent.nextDelay());
    }
    expect(delays).toEqual([60_000, 120_000, 240_000, 480_000, 900_000, 900_000]);
    expect(agent.offlineSince).toBe('2026-12-01T10:01:00.000Z');
    expect(agent.acceptedSequence).toBe(2);
    expect(await fs.readFile(path.join(stateDir, 'thyron-revocations.json'), 'utf8')).toBe(kept);
    const status = JSON.parse(await fs.readFile(path.join(stateDir, 'status.json'), 'utf8'));
    expect(status).toMatchObject({ ok: false, offline_since: '2026-12-01T10:01:00.000Z', consecutive_failures: 6, accepted_sequence: 2 });
    // Contact returns: the first heartbeat says since when the agent was cut off; then the state clears.
    link.down = false;
    clock += 60_000;
    expect((await agent.cycle()).ok).toBe(true);
    const back = link.heartbeats.at(-1)!;
    expect(back.link).toEqual({ offline_since: '2026-12-01T10:01:00.000Z', consecutive_failures: 6 });
    expect(checkHeartbeat(back).problems).toEqual([]);
    expect(agent.offlineSince).toBeNull();
    expect(agent.nextDelay()).toBe(60_000);
    await agent.cycle();
    expect((link.heartbeats.at(-1)!.link as { offline_since: unknown }).offline_since).toBeNull();
  });

  it('stops promptly and does not report healthy without facts from the platform', async () => {
    const env = await makeEnv();
    const link = new FakeLink();
    const { agent } = await fakeAgent(env, link, { intervalMs: 60_000 });
    const run = agent.run();
    for (let i = 0; i < 100 && link.heartbeats.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    agent.stop();
    await run;
    expect(link.heartbeats[0]!.status).toBe('degraded');
  });

  it('reports health, components, locations and metrics the platform writes to the facts file', async () => {
    const env = await makeEnv();
    const dir = await tempDir();
    const facts = path.join(dir, 'facts.json');
    await fs.writeFile(facts, JSON.stringify({ status: 'healthy', components: { api: 'healthy', database: 'degraded' }, gauges: { queue_depth: 4 }, counters: { http_requests: 10 }, states: { backup_status: 'ok' } }));
    const link = new FakeLink();
    const posted: unknown[] = [];
    const orig = link.request.bind(link);
    link.request = async (m, p, j) => {
      if (p === '/v1/metrics') posted.push(j);
      return p === '/v1/metrics' ? { status: 202, headers: {}, body: Buffer.from('{}') } : orig(m, p, j);
    };
    const { agent } = await fakeAgent(env, link, { factsFile: facts });
    await agent.cycle();
    expect(link.heartbeats[0]).toMatchObject({ status: 'healthy', components: { api: 'healthy', database: 'degraded' } });
    expect(posted[0]).toMatchObject({ gauges: { queue_depth: 4 }, counters: { http_requests: 10 } });
    // Free text in the facts file never leaves Plane B.
    await fs.writeFile(facts, JSON.stringify({ status: 'healthy', components: { api: 'case 42 notes' }, states: { backup_status: 'see the minister\'s email' } }));
    await agent.cycle();
    expect(JSON.stringify(link.heartbeats[1])).not.toContain('case 42');
    expect(link.heartbeats[1]!.status).toBe('degraded');
    expect(posted).toHaveLength(1);
  });
});

describe('agent against the gateway', () => {
  let env: Env;
  let gw: Awaited<ReturnType<typeof startGateway>>;
  beforeEach(async () => {
    env = await makeEnv();
    await env.writeRevocations(1);
    gw = await startGateway(env);
  });
  afterEach(async () => {
    await gw?.gateway.stop();
  });

  it('opens no listening socket', async () => {
    const listens: unknown[] = [];
    const orig = net.Server.prototype.listen;
    net.Server.prototype.listen = function (this: net.Server, ...a: unknown[]) {
      listens.push(a);
      return (orig as (...x: unknown[]) => net.Server).apply(this, a);
    } as typeof orig;
    try {
      const { agent } = await makeAgent(env, gw.url);
      expect((await agent.cycle()).ok).toBe(true);
    } finally {
      net.Server.prototype.listen = orig;
    }
    expect(listens).toEqual([]);
    // Nothing in the agent's code creates a server.
    for (const f of ['agent.ts', 'client.ts']) {
      expect(await fs.readFile(path.join(__dirname, '..', 'src', f), 'utf8')).not.toMatch(/createServer|\.listen\(/);
    }
  });

  it('downloads a newer signed release for approval and never installs it; refuses an altered one', async () => {
    await env.addRelease('1.2.0', { 'images/core-api.tar': 'image 1.2.0', 'docs/notes.md': 'release notes' });
    await env.addRelease('0.9.0');
    const bad = await env.addRelease('1.3.0');
    await fs.writeFile(path.join(bad, 'images', 'core-api.tar'), 'altered after signing');
    await gw.gateway.reload();
    const { agent, stateDir } = await makeAgent(env, gw.url);
    const r = await agent.cycle();
    expect(r.problems).toEqual([]);
    expect(r).toMatchObject({ ok: true, releases: 'checked' });
    const updates = path.join(stateDir, 'updates');
    expect((await fs.readdir(updates)).sort()).toEqual(['1.2.0', 'awaiting-approval.json']);
    const { verifyBundle } = await import('@thyron/release-tools');
    expect((await verifyBundle(path.join(updates, '1.2.0'), env.trusted)).valid).toBe(true);
    const pending = JSON.parse(await fs.readFile(path.join(updates, 'awaiting-approval.json'), 'utf8'));
    expect(pending.releases).toEqual([expect.objectContaining({ version: '1.2.0', status: 'awaiting_operator_approval' })]);
    expect(agent.metrics.render()).toContain('reason="file_hash"');
    // The next cycle does not download them again.
    const before = env.audit.filter((a) => a.operation === 'release_file').length;
    await agent.cycle();
    expect(env.audit.filter((a) => a.operation === 'release_file').length).toBe(before);
  });

  it('works through an HTTPS proxy, and treats a refusing proxy as an outage', async () => {
    const seen: string[] = [];
    let allow = true;
    const proxy = net.createServer((client) => {
      client.once('data', (head) => {
        const line = head.toString('latin1').split('\r\n')[0]!;
        seen.push(line);
        const m = /^CONNECT ([^:]+):(\d+) HTTP/.exec(line);
        if (!m || !allow) return client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        const upstream = net.connect(Number(m[2]), m[1], () => {
          client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          upstream.pipe(client);
          client.pipe(upstream);
        });
        upstream.on('error', () => client.destroy());
        client.on('error', () => upstream.destroy());
      });
    });
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', () => r()));
    const proxyUrl = `http://127.0.0.1:${(proxy.address() as net.AddressInfo).port}`;
    try {
      // The proxy is used for every request.
      const { agent } = await makeAgent(env, gw.url, { link: { ...agentConfig(env, gw.url, '').link, proxy: proxyUrl } });
      expect((await agent.cycle()).ok).toBe(true);
      expect(seen.length).toBeGreaterThanOrEqual(2);
      expect(seen.every((l) => l.startsWith(`CONNECT 127.0.0.1:${gw.port} `))).toBe(true);
      allow = false;
      const r = await agent.cycle();
      expect(r.ok).toBe(false);
      expect(r.problems.join(' ')).toMatch(/proxy refused the tunnel/);
      expect(agent.offlineSince).not.toBeNull();
    } finally {
      proxy.close();
    }
  });

  it('does not trust a gateway whose certificate the link CA did not issue', async () => {
    const other = await makeEnv();
    const { agent } = await makeAgent(env, gw.url, { link: { ...agentConfig(env, gw.url, '').link, caFile: other.caCertFile } });
    const r = await agent.cycle();
    expect(r.ok).toBe(false);
    expect(r.problems.join(' ')).toMatch(/certificate|self.signed|issuer/i);
    expect(env.heartbeats).toEqual([]);
    expect(DEPLOYMENT.code).toBe('gh-hybrid-01');
  });
});
