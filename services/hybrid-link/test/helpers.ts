import { createPrivateKey, type KeyObject } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  addMonths, buildBundle, fileSigner, generateSigningKey, issueLicence, issueRevocationList, REVOCATION_LIST_FORMAT, TRUSTED_KEYS_FORMAT,
  type RevocationEntry, type TrustedKeys,
} from '@thyron/release-tools';
import { Agent, type AgentConfig } from '../src/agent';
import { initCa, issue, makeAllowList, makeCrl, openCa, type CaHandle } from '../src/ca';
import type { ControlPlane, HeartbeatRecord } from '../src/control-plane';
import { Gateway, type GatewayConfig } from '../src/gateway';
import { generateKey, publicPem, writeAtomic, writePrivateKey } from '../src/keys';
import type { AuditRecord } from '../src/telemetry';

/** Every key in these tests is generated at run time; none is stored in the repository. */

export async function tempDir(prefix = 'thyron-link-test-'): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

export const DEPLOYMENT = { code: 'gh-hybrid-01', id: '6f1c1e0a-2b8e-4d55-9a8e-0c4d7e2f9b11' };
export const OTHER = { code: 'ke-hybrid-02', id: '0a7c9d52-55a4-4f1b-8f0e-3a1d2c4b5e66' };
export const LOCATIONS = { data_storage: ['af-south-1'], processing: ['af-south-1'], backup: ['eu-west-1'], ai_processing: ['af-south-1'] };

export interface ClientFiles {
  certFile: string;
  keyFile: string;
  serial: string;
}

export interface Env {
  root: string;
  caDir: string;
  ca: CaHandle;
  caCertFile: string;
  crlFile: string;
  allowListFile: string;
  serverCertFile: string;
  serverKeyFile: string;
  trustedKeysFile: string;
  trusted: TrustedKeys;
  revocationKey: KeyObject;
  releaseKey: KeyObject;
  revocationsFile: string;
  releasesDir: string;
  client: ClientFiles;
  other: ClientFiles;
  heartbeats: HeartbeatRecord[];
  audit: AuditRecord[];
  controlPlane: ControlPlane & { failing: boolean };
  /** Re-sign the CRL and allow-list from the register. */
  publishTrust(): Promise<void>;
  issueClient(code: string, id: string, opts?: { days?: number; notBefore?: Date; now?: Date }): Promise<ClientFiles>;
  writeRevocations(sequence: number, entries?: RevocationEntry[]): Promise<string>;
  addRelease(version: string, files?: Record<string, string>): Promise<string>;
}

export async function makeEnv(): Promise<Env> {
  const root = await tempDir();
  const caDir = path.join(root, 'ca');
  // The CA started 60 days ago, so tests can hold certificates that have already expired.
  await initCa(caDir, { days: 365, now: new Date(Date.now() - 60 * 86_400_000) });
  const ca = await openCa(caDir);
  const caCertFile = path.join(caDir, 'ca.cert.pem');
  const gw = path.join(root, 'gateway');
  const serverKeyFile = path.join(gw, 'tls.key');
  const serverCertFile = path.join(gw, 'tls.crt');
  const server = await issue(ca, { profile: 'server', dns: ['localhost'], ip: ['127.0.0.1'], keyOut: serverKeyFile });
  await writeAtomic(serverCertFile, server.certPem);

  const issueClient = async (code: string, id: string, opts: { days?: number; notBefore?: Date; now?: Date } = {}): Promise<ClientFiles> => {
    const dir = path.join(root, `agent-${code}-${Math.random().toString(16).slice(2)}`);
    const k = generateKey();
    const keyFile = path.join(dir, 'tls.key');
    await writePrivateKey(keyFile, k.privateKey);
    const r = await issue(ca, { profile: 'client', deploymentCode: code, deploymentId: id, publicKeyPem: publicPem(k.publicKey), expectedLocations: LOCATIONS, ...opts });
    const certFile = path.join(dir, 'tls.crt');
    await writeAtomic(certFile, r.certPem);
    return { certFile, keyFile, serial: r.serial };
  };
  const client = await issueClient(DEPLOYMENT.code, DEPLOYMENT.id);
  const other = await issueClient(OTHER.code, OTHER.id);

  const crlFile = path.join(gw, 'crl.pem');
  const allowListFile = path.join(gw, 'allow-list.json');
  const publishTrust = async () => {
    await writeAtomic(crlFile, await makeCrl(ca));
    await writeAtomic(allowListFile, JSON.stringify(makeAllowList(ca), null, 2));
  };
  await publishTrust();

  const rev = generateSigningKey();
  const rel = generateSigningKey();
  const trusted: TrustedKeys = {
    format: TRUSTED_KEYS_FORMAT,
    keys: [
      { key_id: rev.keyId, public_key: rev.publicKeyPem, purposes: ['revocation', 'licence'], valid_from: '2020-01-01T00:00:00Z', valid_until: null },
      { key_id: rel.keyId, public_key: rel.publicKeyPem, purposes: ['release'], valid_from: '2020-01-01T00:00:00Z', valid_until: null },
    ],
  };
  const trustedKeysFile = path.join(root, 'trusted-keys.json');
  await writeAtomic(trustedKeysFile, JSON.stringify(trusted, null, 2));
  const revocationKey = createPrivateKey(rev.privateKeyPem);
  const releaseKey = createPrivateKey(rel.privateKeyPem);

  const revocationsFile = path.join(gw, 'thyron-revocations.json');
  const writeRevocations = async (sequence: number, entries: RevocationEntry[] = []) => {
    const f = await issueRevocationList({ format: REVOCATION_LIST_FORMAT, sequence, issued_at: new Date().toISOString(), entries }, fileSigner(revocationKey));
    const text = JSON.stringify(f, null, 2);
    await writeAtomic(revocationsFile, text);
    return text;
  };
  const releasesDir = path.join(gw, 'releases');
  const addRelease = async (version: string, files: Record<string, string> = { 'images/core-api.tar': `image ${version}`, 'migrations/0001.sql': 'SELECT 1;' }) => {
    const dir = path.join(releasesDir, version);
    for (const [p, content] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(dir, p)), { recursive: true });
      await fs.writeFile(path.join(dir, p), content);
    }
    await buildBundle(dir, { version, signingKey: releaseKey, components: [{ name: 'core-api', version, kind: 'image', image: 'registry.example.invalid/thyron/core-api', image_digest: `sha256:${'0'.repeat(64)}`, files: ['images/core-api.tar'] }] });
    return dir;
  };

  const heartbeats: HeartbeatRecord[] = [];
  const controlPlane = {
    failing: false,
    async recordHeartbeat(h: HeartbeatRecord) {
      if (controlPlane.failing) throw new Error('control plane down');
      heartbeats.push(h);
    },
  };
  return {
    root, caDir, ca, caCertFile, crlFile, allowListFile, serverCertFile, serverKeyFile, trustedKeysFile, trusted, revocationKey, releaseKey,
    revocationsFile, releasesDir, client, other, heartbeats, audit: [], controlPlane, publishTrust, issueClient, writeRevocations, addRelease,
  };
}

export async function startGateway(env: Env, extra: Partial<GatewayConfig> = {}) {
  const g = new Gateway({
    host: '127.0.0.1', port: 0, metricsHost: '127.0.0.1', metricsPort: 0,
    serverCertFile: env.serverCertFile, serverKeyFile: env.serverKeyFile, caCertFile: env.caCertFile, crlFile: env.crlFile, allowListFile: env.allowListFile,
    revocationsFile: env.revocationsFile, releasesDir: env.releasesDir, trustedKeysFile: env.trustedKeysFile,
    controlPlane: env.controlPlane, reloadIntervalMs: 0, audit: (r) => env.audit.push(r), ...extra,
  });
  const ports = await g.start();
  return { gateway: g, ...ports, url: `https://127.0.0.1:${ports.port}` };
}

export function agentConfig(env: Env, url: string, stateDir: string, extra: Partial<AgentConfig> = {}): AgentConfig {
  return {
    deployment: DEPLOYMENT.code,
    link: { gatewayUrl: url, caFile: env.caCertFile, certFile: env.client.certFile, keyFile: env.client.keyFile, proxy: null, timeoutMs: 5000 },
    trustedKeysFile: env.trustedKeysFile, stateDir, productVersion: '1.0.0', locations: LOCATIONS,
    intervalMs: 1000, releaseIntervalMs: 0, random: () => 1, ...extra,
  };
}

export async function makeAgent(env: Env, url: string, extra: Partial<AgentConfig> = {}) {
  const stateDir = await tempDir('thyron-link-agent-');
  const agent = new Agent(agentConfig(env, url, stateDir, extra));
  await agent.init();
  return { agent, stateDir };
}

export function licenceFile(env: Env, licenceId: string) {
  const today = new Date();
  const start = new Date(today.getTime() - 30 * 86_400_000).toISOString().slice(0, 10);
  const end = addMonths(start, 12);
  return issueLicence({
    format: 'thyron.licence/1', licence_id: licenceId, licence_model: 'subscription', edition: 'national', licensed_entity: 'Test institution',
    term_months: 12, term_start: start, term_end: end, deployment_model: 'hybrid', jurisdictions: ['GH'], environments: 1, institutional_users: 10,
    modules: ['core'], issued_at: new Date().toISOString(),
  }, env.revocationKey);
}
