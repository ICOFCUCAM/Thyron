import { spawn, spawnSync } from 'node:child_process';
import { existsSync, promises as fs, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import * as path from 'node:path';
import { buildBundle, fileSigner, generateSigningKey, issueRevocationList, REVOCATION_LIST_FORMAT, TRUSTED_KEYS_FORMAT, verifyRevocationList } from '@thyron/release-tools';
import { createPrivateKey, X509Certificate } from 'node:crypto';
import { Agent } from '../src/agent';
import { main } from '../src/cli';
import type { HeartbeatRecord } from '../src/control-plane';
import { Gateway } from '../src/gateway';
import type { AuditRecord } from '../src/telemetry';
import { DEPLOYMENT, LOCATIONS, tempDir } from './helpers';

/**
 * The whole link on 127.0.0.1: the CA ceremony through the command line,
 * the gateway, and the agent, end to end; then a revocation cuts the agent
 * off. Every key is generated during the test.
 */

const quiet = async (argv: string[]) => {
  const spy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  try {
    await main(argv);
  } finally {
    spy.mockRestore();
  }
};

async function ceremony(root: string) {
  const ca = path.join(root, 'ca-host');
  const gw = path.join(root, 'plane-a');
  const pb = path.join(root, 'plane-b');
  await quiet(['ca', 'init', '--dir', ca]);
  // Plane B makes its own key; only the public key goes to the CA.
  await quiet(['key', 'generate', '--key-out', path.join(pb, 'tls.key'), '--public-out', path.join(pb, 'tls.pub')]);
  await fs.writeFile(path.join(root, 'locations.json'), JSON.stringify(LOCATIONS));
  await quiet(['ca', 'issue', 'client', '--dir', ca, '--deployment-code', DEPLOYMENT.code, '--deployment-id', DEPLOYMENT.id, '--public-key', path.join(pb, 'tls.pub'),
    '--expected-locations', path.join(root, 'locations.json'), '--out', path.join(pb, 'tls.crt')]);
  await quiet(['key', 'generate', '--key-out', path.join(gw, 'tls.key'), '--public-out', path.join(gw, 'tls.pub')]);
  await quiet(['ca', 'issue', 'server', '--dir', ca, '--dns', 'localhost', '--ip', '127.0.0.1', '--public-key', path.join(gw, 'tls.pub'), '--out', path.join(gw, 'tls.crt')]);
  await quiet(['ca', 'crl', '--dir', ca, '--out', path.join(gw, 'crl.pem')]);
  await quiet(['ca', 'allow-list', '--dir', ca, '--out', path.join(gw, 'allow-list.json')]);
  await fs.copyFile(path.join(ca, 'ca.cert.pem'), path.join(gw, 'ca.pem'));
  await fs.copyFile(path.join(ca, 'ca.cert.pem'), path.join(pb, 'ca.pem'));

  // THYRON's release and cancellation-list signing (release-tools), with the customer's trusted keys.
  const rev = generateSigningKey();
  const rel = generateSigningKey();
  const trusted = { format: TRUSTED_KEYS_FORMAT, keys: [
    { key_id: rev.keyId, public_key: rev.publicKeyPem, purposes: ['revocation'], valid_from: '2020-01-01T00:00:00Z', valid_until: null },
    { key_id: rel.keyId, public_key: rel.publicKeyPem, purposes: ['release'], valid_from: '2020-01-01T00:00:00Z', valid_until: null },
  ] };
  await fs.writeFile(path.join(gw, 'trusted-keys.json'), JSON.stringify(trusted));
  await fs.writeFile(path.join(pb, 'trusted-keys.json'), JSON.stringify(trusted));
  const list = await issueRevocationList({ format: REVOCATION_LIST_FORMAT, sequence: 12, issued_at: new Date().toISOString(),
    entries: [{ licence_id: '3f0e8d2c-1b4a-4c9d-8e7f-6a5b4c3d2e1f', status: 'terminated', effective_at: '2026-06-01T00:00:00Z', reason: 'contract terminated' }] }, fileSigner(createPrivateKey(rev.privateKeyPem)));
  await fs.writeFile(path.join(gw, 'thyron-revocations.json'), JSON.stringify(list, null, 2));
  const bundle = path.join(gw, 'releases', '1.1.0');
  await fs.mkdir(path.join(bundle, 'migrations'), { recursive: true });
  await fs.writeFile(path.join(bundle, 'migrations', '0028.sql'), 'SELECT 1;');
  await buildBundle(bundle, { version: '1.1.0', signingKey: createPrivateKey(rel.privateKeyPem), components: [{ name: 'migrations', version: '1.1.0', kind: 'migrations', files: ['migrations/0028.sql'] }] });
  return { ca, gw, pb };
}

function gatewayFor(gw: string, heartbeats: HeartbeatRecord[], audit: AuditRecord[]) {
  return new Gateway({
    host: '127.0.0.1', port: 0, metricsPort: null,
    serverCertFile: path.join(gw, 'tls.crt'), serverKeyFile: path.join(gw, 'tls.key'), caCertFile: path.join(gw, 'ca.pem'),
    crlFile: path.join(gw, 'crl.pem'), allowListFile: path.join(gw, 'allow-list.json'), revocationsFile: path.join(gw, 'thyron-revocations.json'),
    releasesDir: path.join(gw, 'releases'), trustedKeysFile: path.join(gw, 'trusted-keys.json'), reloadIntervalMs: 0,
    controlPlane: { async recordHeartbeat(h) { heartbeats.push(h); } }, audit: (r) => audit.push(r),
  });
}

describe('hybrid link end to end on 127.0.0.1', () => {
  it('CA, gateway and agent: heartbeat recorded, list verified, release staged; revocation cuts the agent off', async () => {
    const root = await tempDir();
    const { ca, gw, pb } = await ceremony(root);
    const heartbeats: HeartbeatRecord[] = [];
    const audit: AuditRecord[] = [];
    const gateway = gatewayFor(gw, heartbeats, audit);
    const { port } = await gateway.start();
    try {
      const agent = new Agent({
        deployment: DEPLOYMENT.code,
        link: { gatewayUrl: `https://127.0.0.1:${port}`, caFile: path.join(pb, 'ca.pem'), certFile: path.join(pb, 'tls.crt'), keyFile: path.join(pb, 'tls.key'), proxy: null },
        trustedKeysFile: path.join(pb, 'trusted-keys.json'), stateDir: path.join(pb, 'state'), productVersion: '1.0.0', locations: LOCATIONS, releaseIntervalMs: 0,
      });
      await agent.init();
      const r = await agent.cycle();
      expect(r).toEqual({ ok: true, heartbeat: 'sent', cancellationList: 'accepted', releases: 'checked', problems: [] });
      expect(heartbeats).toEqual([{ deploymentId: DEPLOYMENT.id, productVersion: '1.0.0', status: 'degraded', metrics: {} }]);
      const stored = await fs.readFile(path.join(pb, 'state', 'thyron-revocations.json'), 'utf8');
      const trusted = JSON.parse(await fs.readFile(path.join(pb, 'trusted-keys.json'), 'utf8'));
      expect(verifyRevocationList(stored, trusted).list?.sequence).toBe(12);
      expect(await fs.readdir(path.join(pb, 'state', 'updates'))).toEqual(expect.arrayContaining(['1.1.0', 'awaiting-approval.json']));
      expect(new Set(audit.map((a) => a.deployment))).toEqual(new Set([DEPLOYMENT.code]));
      expect(audit.every((a) => a.outcome === 'ok')).toBe(true);

      // Revocation at the CA, published to the gateway: the agent is refused and goes offline, keeping its list.
      const serial = new X509Certificate(await fs.readFile(path.join(pb, 'tls.crt'))).serialNumber;
      await quiet(['ca', 'revoke', '--dir', ca, '--serial', serial, '--reason', 'keyCompromise']);
      await quiet(['ca', 'crl', '--dir', ca, '--out', path.join(gw, 'crl.pem')]);
      await quiet(['ca', 'allow-list', '--dir', ca, '--out', path.join(gw, 'allow-list.json')]);
      await gateway.reload();
      const after = await agent.cycle();
      expect(after.ok).toBe(false);
      expect(agent.offlineSince).not.toBeNull();
      expect(agent.acceptedSequence).toBe(12);
      expect(heartbeats).toHaveLength(1);
      expect(audit.some((a) => a.operation === 'handshake' && a.outcome === 'refused_revoked')).toBe(true);
    } finally {
      await gateway.stop();
    }
  });
});

/** Socket inodes in LISTEN state, from /proc/net/tcp and tcp6 (Linux). */
function listeningInodes(): Set<string> {
  const out = new Set<string>();
  for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) {
    if (!existsSync(f)) continue;
    for (const line of readFileSync(f, 'utf8').split('\n').slice(1)) {
      const cols = line.trim().split(/\s+/);
      if (cols[3] === '0A') out.add(cols[9]!);
    }
  }
  return out;
}

function socketInodes(pid: number): string[] {
  const dir = `/proc/${pid}/fd`;
  const out: string[] = [];
  for (const fd of readdirSync(dir)) {
    try {
      const m = /^socket:\[(\d+)\]$/.exec(readlinkSync(path.join(dir, fd)));
      if (m) out.push(m[1]!);
    } catch {
      /* closed meanwhile */
    }
  }
  return out;
}

const linux = process.platform === 'linux' && existsSync('/proc/net/tcp');

(linux ? describe : describe.skip)('the agent process', () => {
  it('holds no listening socket while it runs (checked from /proc)', async () => {
    const here = path.join(__dirname, '..');
    const releaseTools = path.join(here, '..', '..', 'packages', 'release-tools');
    for (const [dir, out] of [[releaseTools, 'dist/index.js'], [here, 'dist/cli.js']] as const) {
      if (!existsSync(path.join(dir, out))) {
        const b = spawnSync('npx', ['tsc', '-p', 'tsconfig.build.json'], { cwd: dir, stdio: 'inherit' });
        expect(b.status).toBe(0);
      }
    }
    const root = await tempDir();
    const { gw, pb } = await ceremony(root);
    const gateway = gatewayFor(gw, [], []);
    const { port } = await gateway.start();
    const child = spawn(process.execPath, [path.join(here, 'dist', 'cli.js'), 'agent'], {
      env: {
        PATH: process.env.PATH ?? '', LINK_DEPLOYMENT: DEPLOYMENT.code, LINK_GATEWAY_URL: `https://127.0.0.1:${port}`,
        LINK_CA_CERT_FILE: path.join(pb, 'ca.pem'), LINK_TLS_CERT_FILE: path.join(pb, 'tls.crt'), LINK_TLS_KEY_FILE: path.join(pb, 'tls.key'),
        LINK_TRUSTED_KEYS_FILE: path.join(pb, 'trusted-keys.json'), LINK_STATE_DIR: path.join(pb, 'state'), THYRON_PRODUCT_VERSION: '1.0.0',
        LINK_LOCATIONS: JSON.stringify(LOCATIONS), LINK_INTERVAL_SECONDS: '60',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr!.on('data', (c) => (stderr += c));
    try {
      const status = path.join(pb, 'state', 'status.json');
      let seen: string[] = [];
      for (let i = 0; i < 300 && !existsSync(status); i++) {
        seen = [...new Set([...seen, ...socketInodes(child.pid!)])];
        const listening = listeningInodes();
        expect(seen.filter((s) => listening.has(s))).toEqual([]);
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(existsSync(status)).toBe(true);
      expect(JSON.parse(await fs.readFile(status, 'utf8')).ok).toBe(true);
      const listening = listeningInodes();
      expect(socketInodes(child.pid!).filter((s) => listening.has(s))).toEqual([]);
    } finally {
      child.kill('SIGTERM');
      await new Promise((r) => child.once('exit', r));
      await gateway.stop();
    }
    expect(stderr).not.toMatch(/PRIVATE KEY/);
  });
});
