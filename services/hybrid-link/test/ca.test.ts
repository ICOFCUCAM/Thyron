import { spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { checkAllowList, dueForRotation, initCa, issue, LIMITS, makeAllowList, makeCrl, openCa, revoke } from '../src/ca';
import { main } from '../src/cli';
import * as der from '../src/der';
import { generateKey, publicPem } from '../src/keys';
import { OID, readCrl } from '../src/x509';
import { DEPLOYMENT, LOCATIONS, OTHER, tempDir } from './helpers';

const DAY = 86_400_000;

async function freshCa() {
  const dir = path.join(await tempDir(), 'ca');
  // Started 60 days ago, so tests can issue certificates that have already expired.
  await initCa(dir, { days: 365, now: new Date(Date.now() - 60 * DAY) });
  return openCa(dir);
}

const pub = () => publicPem(generateKey().publicKey);

describe('link CA', () => {
  it('creates a CA whose key is private to the CA host and never replaces it', async () => {
    const ca = await freshCa();
    const st = await fs.stat(path.join(ca.dir, 'ca.key.pem'));
    expect(st.mode & 0o777).toBe(0o600);
    expect(ca.cert.ca).toBe(true);
    expect(ca.cert.keyUsage).toBeUndefined(); // no extended key usage: the CA signs certificates and CRLs only
    await expect(initCa(ca.dir)).rejects.toThrow(/already exists/);
    const register = await fs.readFile(path.join(ca.dir, 'register.json'), 'utf8');
    expect(register).not.toMatch(/PRIVATE KEY/);
  });

  it('issues a short-lived client certificate naming exactly one deployment', async () => {
    const ca = await freshCa();
    const now = new Date();
    const r = await issue(ca, { profile: 'client', deploymentCode: DEPLOYMENT.code, deploymentId: DEPLOYMENT.id, publicKeyPem: pub(), now, expectedLocations: LOCATIONS });
    const c = new X509Certificate(r.certPem);
    expect(c.verify(ca.cert.publicKey)).toBe(true);
    expect(c.checkIssued(ca.cert)).toBe(true);
    expect(c.subject).toContain(`CN=${DEPLOYMENT.code}`);
    expect(c.subjectAltName).toBe(`URI:urn:thyron:deployment:${DEPLOYMENT.code}`);
    expect(c.keyUsage).toEqual([OID.clientAuth]);
    expect(c.ca).toBe(false);
    expect(c.serialNumber).toBe(r.serial);
    const days = (Date.parse(c.validTo) - now.getTime()) / DAY;
    expect(days).toBeGreaterThan(LIMITS.clientDaysDefault - 1);
    expect(days).toBeLessThanOrEqual(LIMITS.clientDaysDefault);
    const entry = ca.register.certificates.find((e) => e.serial === r.serial)!;
    expect(entry).toMatchObject({ profile: 'client', deployment_code: DEPLOYMENT.code, deployment_id: DEPLOYMENT.id, status: 'active' });
  });

  it('issues a server certificate for the gateway and can generate its key locally', async () => {
    const ca = await freshCa();
    const keyOut = path.join(ca.dir, '..', 'gw', 'tls.key');
    const r = await issue(ca, { profile: 'server', dns: ['link.thyron.example.invalid'], ip: ['127.0.0.1'], keyOut });
    const c = new X509Certificate(r.certPem);
    expect(c.keyUsage).toEqual([OID.serverAuth]);
    expect(c.subjectAltName).toBe('DNS:link.thyron.example.invalid, IP Address:127.0.0.1');
    expect((await fs.stat(keyOut)).mode & 0o777).toBe(0o600);
  });

  it('refuses certificates that break the rules', async () => {
    const ca = await freshCa();
    const base = { profile: 'client' as const, deploymentCode: DEPLOYMENT.code, deploymentId: DEPLOYMENT.id };
    await expect(issue(ca, { ...base, publicKeyPem: pub(), days: LIMITS.clientDaysMax + 1 })).rejects.toThrow(/at most 90 days/);
    await expect(issue(ca, { profile: 'server', dns: ['a.example.invalid'], publicKeyPem: pub(), days: 398 })).rejects.toThrow(/at most 397/);
    await expect(issue(ca, { ...base, deploymentId: undefined, publicKeyPem: pub() })).rejects.toThrow(/deployment's id/);
    await expect(issue(ca, { ...base, deploymentCode: 'Not A Code', publicKeyPem: pub() })).rejects.toThrow(/one deployment/);
    await expect(issue(ca, { ...base, publicKeyPem: pub(), dns: ['x.example.invalid'] })).rejects.toThrow(/no host names/);
    await expect(issue(ca, { profile: 'server', publicKeyPem: pub() })).rejects.toThrow(/host name/);
    await expect(issue(ca, { profile: 'server', dns: ['a.example.invalid'], deploymentCode: DEPLOYMENT.code, publicKeyPem: pub() })).rejects.toThrow(/names no deployment/);
    await expect(issue(ca, { ...base, publicKeyPem: generateKey().publicKey.export({ type: 'spki', format: 'pem' }).toString().replace('PUBLIC', 'X') })).rejects.toThrow();
    await expect(issue(ca, { ...base, publicKeyPem: pub(), days: 400 })).rejects.toThrow();
    // One key, one certificate.
    const key = pub();
    await issue(ca, { ...base, publicKeyPem: key });
    await expect(issue(ca, { ...base, publicKeyPem: key })).rejects.toThrow(/already has an active certificate/);
    // At most the current certificate and its replacement.
    await issue(ca, { ...base, publicKeyPem: pub() });
    await expect(issue(ca, { ...base, publicKeyPem: pub() })).rejects.toThrow(/already has 2 active/);
    // A code keeps its id, and an id keeps its code.
    await expect(issue(ca, { ...base, deploymentId: OTHER.id, publicKeyPem: pub() })).rejects.toThrow(/another id/);
    await expect(issue(ca, { ...base, deploymentCode: OTHER.code, publicKeyPem: pub() })).rejects.toThrow(/another code/);
    // Not beyond the CA's own validity.
    await expect(issue(ca, { profile: 'server', dns: ['a.example.invalid'], publicKeyPem: pub(), now: new Date(Date.now() + 250 * DAY) })).rejects.toThrow(/outlive the CA/);
  });

  it('revokes: the CRL lists the serial and the allow-list drops it', async () => {
    const ca = await freshCa();
    const a = await issue(ca, { profile: 'client', deploymentCode: DEPLOYMENT.code, deploymentId: DEPLOYMENT.id, publicKeyPem: pub() });
    const b = await issue(ca, { profile: 'client', deploymentCode: OTHER.code, deploymentId: OTHER.id, publicKeyPem: pub() });
    const first = readCrl(der.unpem('X509 CRL', await makeCrl(ca)));
    expect(first.revokedSerials).toEqual([]);
    expect(ca.register.crl_number).toBe(1);
    await revoke(ca, a.serial.toLowerCase(), 'keyCompromise');
    await expect(revoke(ca, a.serial, 'keyCompromise')).rejects.toThrow(/already revoked/);
    await expect(revoke(ca, 'ABCDEF', 'superseded')).rejects.toThrow(/no certificate/);
    const crl = readCrl(der.unpem('X509 CRL', await makeCrl(ca, { days: 7 })));
    expect(crl.revokedSerials).toEqual([a.serial]);
    expect(ca.register.crl_number).toBe(2);
    expect(crl.nextUpdate.getTime() - crl.thisUpdate.getTime()).toBeGreaterThan(7 * DAY - 120_000);
    await expect(makeCrl(ca, { days: 32 })).rejects.toThrow(/at most 31/);
    const list = makeAllowList(ca);
    expect(list.entries.map((e) => e.serial)).toEqual([b.serial]);
    expect(list.entries[0]).toMatchObject({ deployment_code: OTHER.code, deployment_id: OTHER.id });
  });

  it('signs the allow-list so the gateway refuses a changed or foreign one', async () => {
    const ca = await freshCa();
    await issue(ca, { profile: 'client', deploymentCode: DEPLOYMENT.code, deploymentId: DEPLOYMENT.id, publicKeyPem: pub() });
    const list = makeAllowList(ca);
    expect(checkAllowList(list, ca.cert).problems).toEqual([]);
    const tampered = JSON.parse(JSON.stringify(list));
    tampered.entries[0].deployment_id = OTHER.id;
    expect(checkAllowList(tampered, ca.cert).problems).toEqual(['the allow-list signature does not verify with the CA certificate']);
    const other = await freshCa();
    expect(checkAllowList(list, other.cert).problems).toContain('the allow-list was not made by this CA');
    expect(checkAllowList({ ...list, signature: undefined }, ca.cert).list).toBeUndefined();
  });

  it('leaves expired certificates out of the allow-list and lists those due for rotation', async () => {
    const ca = await freshCa();
    const past = new Date(Date.now() - 40 * DAY);
    const expired = await issue(ca, { profile: 'client', deploymentCode: DEPLOYMENT.code, deploymentId: DEPLOYMENT.id, publicKeyPem: pub(), now: new Date(Date.now() - 30 * DAY), notBefore: past, days: 10 });
    expect(Date.parse(new X509Certificate(expired.certPem).validTo)).toBeLessThan(Date.now());
    expect(makeAllowList(ca).entries).toEqual([]);
    const soon = await issue(ca, { profile: 'client', deploymentCode: DEPLOYMENT.code, deploymentId: DEPLOYMENT.id, publicKeyPem: pub(), days: 5 });
    await issue(ca, { profile: 'client', deploymentCode: OTHER.code, deploymentId: OTHER.id, publicKeyPem: pub(), days: 30 });
    expect(dueForRotation(ca, 10).map((e) => e.serial)).toEqual([soon.serial]);
  });

  it('produces certificates and CRLs that OpenSSL accepts and checks', async () => {
    const has = spawnSync('openssl', ['version']);
    if (has.status !== 0) return; // openssl is optional; Node's own checks above always run
    const ca = await freshCa();
    const a = await issue(ca, { profile: 'client', deploymentCode: DEPLOYMENT.code, deploymentId: DEPLOYMENT.id, publicKeyPem: pub() });
    const dir = path.dirname(ca.dir);
    await fs.writeFile(path.join(dir, 'a.pem'), a.certPem);
    await fs.writeFile(path.join(dir, 'crl0.pem'), await makeCrl(ca));
    const ok = spawnSync('openssl', ['verify', '-crl_check', '-purpose', 'sslclient', '-CAfile', path.join(ca.dir, 'ca.cert.pem'), '-CRLfile', path.join(dir, 'crl0.pem'), path.join(dir, 'a.pem')]);
    expect(ok.stdout.toString()).toContain('OK');
    await revoke(ca, a.serial, 'superseded');
    await fs.writeFile(path.join(dir, 'crl1.pem'), await makeCrl(ca));
    const bad = spawnSync('openssl', ['verify', '-crl_check', '-CAfile', path.join(ca.dir, 'ca.cert.pem'), '-CRLfile', path.join(dir, 'crl1.pem'), path.join(dir, 'a.pem')]);
    expect(bad.status).not.toBe(0);
    expect(`${bad.stdout}${bad.stderr}`).toMatch(/revoked/);
  });
});

describe('hybrid-link CLI', () => {
  it('runs the CA ceremony without ever printing a key', async () => {
    const root = await tempDir();
    const out: string[] = [];
    const spy = jest.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')));
    try {
      const ca = path.join(root, 'ca');
      await main(['ca', 'init', '--dir', ca, '--days', '400']);
      await main(['key', 'generate', '--key-out', path.join(root, 'agent', 'tls.key'), '--public-out', path.join(root, 'agent', 'tls.pub')]);
      await fs.writeFile(path.join(root, 'loc.json'), JSON.stringify(LOCATIONS));
      await main(['ca', 'issue', 'client', '--dir', ca, '--deployment-code', DEPLOYMENT.code, '--deployment-id', DEPLOYMENT.id,
        '--public-key', path.join(root, 'agent', 'tls.pub'), '--expected-locations', path.join(root, 'loc.json'), '--out', path.join(root, 'agent', 'tls.crt')]);
      await main(['ca', 'issue', 'server', '--dir', ca, '--dns', 'localhost', '--ip', '127.0.0.1', '--key-out', path.join(root, 'gw', 'tls.key'), '--out', path.join(root, 'gw', 'tls.crt')]);
      await main(['ca', 'crl', '--dir', ca, '--out', path.join(root, 'gw', 'crl.pem')]);
      await main(['ca', 'allow-list', '--dir', ca, '--out', path.join(root, 'gw', 'allow-list.json')]);
      await main(['ca', 'list', '--dir', ca, '--expiring-within-days', '45']);
      const serial = new X509Certificate(await fs.readFile(path.join(root, 'agent', 'tls.crt'))).serialNumber;
      await main(['ca', 'revoke', '--dir', ca, '--serial', serial, '--reason', 'superseded']);
      await expect(main(['ca', 'revoke', '--dir', ca, '--serial', serial, '--reason', 'whim'])).rejects.toThrow(/reason must be/);
    } finally {
      spy.mockRestore();
    }
    const text = out.join('\n');
    expect(text).toContain('issued client certificate serial');
    expect(text).not.toMatch(/PRIVATE KEY|BEGIN/);
    const keyText = await fs.readFile(path.join(root, 'agent', 'tls.key'), 'utf8');
    const body = keyText.split('\n').filter((l) => l && !l.startsWith('-----')).join('');
    expect(text).not.toContain(body.slice(0, 24));
  });
});
