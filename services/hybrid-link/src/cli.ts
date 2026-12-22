#!/usr/bin/env node
import { promises as fs } from 'node:fs';
import { Agent, type AgentConfig } from './agent';
import { dueForRotation, initCa, issue, makeAllowList, makeCrl, openCa, revoke } from './ca';
import { clientCredentialsTokenSource, coreApiControlPlane, fileTokenSource } from './control-plane';
import { Gateway } from './gateway';
import { generateKey, publicPem, writeAtomic, writePrivateKey } from './keys';
import { log } from './telemetry';
import { REVOCATION_REASONS, type RevocationReason } from './x509';

/**
 * hybrid-link: the private CA, the Plane A gateway and the Plane B agent.
 * Output names serials, files and dates; it never prints a key.
 */

const USAGE = `usage:
  hybrid-link key generate --key-out FILE --public-out FILE
  hybrid-link ca init --dir DIR [--days N]
  hybrid-link ca issue client --dir DIR --deployment-code CODE --deployment-id UUID --public-key FILE --out FILE [--days N] [--expected-locations FILE]
  hybrid-link ca issue server --dir DIR (--dns NAME | --ip ADDRESS)... (--public-key FILE | --key-out FILE) --out FILE [--days N]
  hybrid-link ca revoke --dir DIR --serial SERIAL --reason ${Object.keys(REVOCATION_REASONS).join('|')}
  hybrid-link ca crl --dir DIR --out FILE [--days N]
  hybrid-link ca allow-list --dir DIR --out FILE
  hybrid-link ca list --dir DIR [--expiring-within-days N]
  hybrid-link gateway          (configured by LINK_* environment variables, see README)
  hybrid-link agent [--once]   (configured by LINK_* environment variables, see README)`;

function args(argv: string[]) {
  const pos: string[] = [];
  const opts = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const v = argv[i + 1] !== undefined && !argv[i + 1]!.startsWith('--') ? argv[++i]! : 'true';
      opts.set(k, [...(opts.get(k) ?? []), v]);
    } else pos.push(a);
  }
  const one = (k: string) => opts.get(k)?.[0];
  const need = (k: string) => {
    const v = one(k);
    if (!v || v === 'true') throw new Error(`--${k} is required`);
    return v;
  };
  const num = (k: string) => (one(k) === undefined ? undefined : Number(one(k)));
  return { pos, opts, one, need, num, all: (k: string) => opts.get(k) ?? [] };
}

const env = (k: string, fallback?: string) => {
  const v = process.env[k];
  if (v === undefined || v === '') {
    if (fallback !== undefined) return fallback;
    throw new Error(`${k} is required`);
  }
  return v;
};
const optEnv = (k: string) => (process.env[k] ? process.env[k] : undefined);
const numEnv = (k: string, fallback: number) => {
  const v = optEnv(k);
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${k} must be a number`);
  return n;
};

async function caCommand(a: ReturnType<typeof args>) {
  const sub = a.pos[1];
  const dir = a.need('dir');
  if (sub === 'init') {
    await initCa(dir, { days: a.num('days') });
    console.log(`link CA created in ${dir} (certificate ca.cert.pem; the key ca.key.pem stays on this host)`);
    return;
  }
  const ca = await openCa(dir);
  switch (sub) {
    case 'issue': {
      const profile = a.pos[2];
      if (profile !== 'client' && profile !== 'server') throw new Error('ca issue client|server');
      const pub = a.one('public-key');
      const locFile = a.one('expected-locations');
      const r = await issue(ca, {
        profile, publicKeyPem: pub ? await fs.readFile(pub, 'utf8') : undefined, keyOut: a.one('key-out'), days: a.num('days'),
        deploymentCode: a.one('deployment-code'), deploymentId: a.one('deployment-id'),
        expectedLocations: locFile ? JSON.parse(await fs.readFile(locFile, 'utf8')) : undefined,
        dns: a.all('dns'), ip: a.all('ip'),
      });
      const out = a.need('out');
      await writeAtomic(out, r.certPem);
      console.log(`issued ${profile} certificate serial ${r.serial}, valid until ${r.notAfter}, written to ${out}`);
      console.log('next: regenerate the allow-list (ca allow-list) and publish it with the CRL to the gateway');
      return;
    }
    case 'revoke': {
      const reason = a.need('reason') as RevocationReason;
      const e = await revoke(ca, a.need('serial'), reason);
      console.log(`revoked ${e.serial} (${e.deployment_code ?? e.subject}) for ${reason}; now publish a new CRL and allow-list`);
      return;
    }
    case 'crl': {
      const out = a.need('out');
      await writeAtomic(out, await makeCrl(ca, { days: a.num('days') }));
      console.log(`CRL number ${ca.register.crl_number} written to ${out}`);
      return;
    }
    case 'allow-list': {
      const out = a.need('out');
      const list = makeAllowList(ca);
      await writeAtomic(out, JSON.stringify(list, null, 2) + '\n');
      console.log(`allow-list with ${list.entries.length} active client certificate(s) written to ${out}`);
      return;
    }
    case 'list': {
      const within = a.num('expiring-within-days');
      const rows = within === undefined ? ca.register.certificates : dueForRotation(ca, within);
      for (const c of rows) console.log([c.serial, c.profile, c.deployment_code ?? '-', c.status, c.not_after].join('\t'));
      return;
    }
    default:
      throw new Error(USAGE);
  }
}

async function gatewayCommand() {
  const tokenFile = optEnv('CONTROL_PLANE_TOKEN_FILE');
  const token = tokenFile ? fileTokenSource(tokenFile) : clientCredentialsTokenSource({
    tokenUrl: env('STAFF_TOKEN_URL'), clientId: env('STAFF_CLIENT_ID'), clientSecretFile: env('STAFF_CLIENT_SECRET_FILE'),
    audience: optEnv('STAFF_TOKEN_AUDIENCE'), scope: optEnv('STAFF_TOKEN_SCOPE'),
  });
  const g = new Gateway({
    host: env('LINK_LISTEN_HOST', '0.0.0.0'), port: numEnv('LINK_PORT', 8443),
    metricsHost: env('LINK_METRICS_HOST', '0.0.0.0'), metricsPort: numEnv('LINK_METRICS_PORT', 9464),
    serverCertFile: env('LINK_TLS_CERT_FILE'), serverKeyFile: env('LINK_TLS_KEY_FILE'), caCertFile: env('LINK_CA_CERT_FILE'),
    crlFile: env('LINK_CRL_FILE'), allowListFile: env('LINK_ALLOW_LIST_FILE'),
    revocationsFile: optEnv('LINK_REVOCATIONS_FILE'), releasesDir: optEnv('LINK_RELEASES_DIR'), trustedKeysFile: optEnv('LINK_TRUSTED_KEYS_FILE'),
    controlPlane: coreApiControlPlane({ baseUrl: env('CONTROL_PLANE_URL'), token }),
    rateLimitPerMinute: numEnv('LINK_RATE_LIMIT_PER_MINUTE', 120), rateLimitBurst: numEnv('LINK_RATE_LIMIT_BURST', 60),
    reloadIntervalMs: numEnv('LINK_RELOAD_SECONDS', 30) * 1000, auditFile: optEnv('LINK_AUDIT_FILE'),
  });
  const { port, metricsPort } = await g.start();
  log('info', 'hybrid link gateway listening (mutual TLS only)', { port, metrics_port: metricsPort });
  const stop = () => void g.stop().then(() => process.exit(0));
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

async function agentCommand(once: boolean) {
  const locations = optEnv('LINK_LOCATIONS');
  const cfg: AgentConfig = {
    deployment: env('LINK_DEPLOYMENT'),
    link: {
      gatewayUrl: env('LINK_GATEWAY_URL'), serverName: optEnv('LINK_SERVER_NAME'), caFile: env('LINK_CA_CERT_FILE'),
      certFile: env('LINK_TLS_CERT_FILE'), keyFile: env('LINK_TLS_KEY_FILE'),
    },
    trustedKeysFile: env('LINK_TRUSTED_KEYS_FILE'), stateDir: env('LINK_STATE_DIR'),
    revocationsOut: optEnv('LINK_REVOCATIONS_OUT'), updatesDir: optEnv('LINK_UPDATES_DIR'),
    productVersion: env('THYRON_PRODUCT_VERSION'), licenceFile: optEnv('LINK_LICENCE_FILE'), factsFile: optEnv('LINK_FACTS_FILE'),
    locations: locations ? JSON.parse(locations) : undefined,
    intervalMs: numEnv('LINK_INTERVAL_SECONDS', 60) * 1000, releaseIntervalMs: numEnv('LINK_RELEASE_INTERVAL_SECONDS', 21600) * 1000,
    maxBackoffMs: numEnv('LINK_MAX_BACKOFF_SECONDS', 900) * 1000,
  };
  const agent = new Agent(cfg);
  await agent.init();
  if (once) {
    const r = await agent.cycle();
    log(r.ok ? 'info' : 'warn', 'link cycle finished', { ok: r.ok, heartbeat: r.heartbeat, cancellation_list: r.cancellationList, releases: r.releases });
    process.exitCode = r.ok ? 0 : 1;
    return;
  }
  process.once('SIGTERM', () => agent.stop());
  process.once('SIGINT', () => agent.stop());
  log('info', 'hybrid link agent started (outbound only)', { deployment: cfg.deployment });
  await agent.run();
}

export async function main(argv: string[]): Promise<void> {
  const a = args(argv);
  switch (a.pos[0]) {
    case 'key': {
      if (a.pos[1] !== 'generate') throw new Error(USAGE);
      const { privateKey, publicKey } = generateKey();
      await writePrivateKey(a.need('key-out'), privateKey);
      await writeAtomic(a.need('public-out'), publicPem(publicKey));
      console.log(`key written to ${a.need('key-out')} (mode 0600, never leaves this host); public key written to ${a.need('public-out')}`);
      return;
    }
    case 'ca':
      return caCommand(a);
    case 'gateway':
      return gatewayCommand();
    case 'agent':
      return agentCommand(a.one('once') === 'true');
    default:
      throw new Error(USAGE);
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => {
    console.error((e as Error).message);
    process.exit(2);
  });
}
