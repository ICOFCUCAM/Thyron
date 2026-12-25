import { execFileSync, spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { ed25519PublicKeyFrom,
  canonicalHash, commandSigner, fileSigner, issueLicenceWith, issueRevocationList, keyIdOf, pkcs11Signer, verifyLicence,
  verifyRevocationList, verifySignature, signPayloadWith, type Licence, type RevocationList,
} from '../src';
import { main } from '../src/cli';
import { newKey, tempDir, trust } from './helpers';

const LID = '6f1c1c3e-1d2b-4c55-9a8e-2b3c4d5e6f80';
const key = newKey();
const other = newKey();
const trusted = trust([{ key, purposes: ['release', 'licence', 'revocation'] }]);
const signedAt = new Date('2026-12-01T00:00:00Z');

const licence: Licence = {
  format: 'thyron.licence/1', licence_id: LID, licence_model: 'subscription', edition: 'national',
  licensed_entity: 'Ministry of Information', term_months: 12, term_start: '2026-12-01', term_end: '2027-12-01',
  deployment_model: 'hybrid', jurisdictions: ['KE'], environments: 2, institutional_users: 200, modules: ['monitoring'],
  issued_at: '2026-12-01T00:00:00Z',
};
const list = (sequence: number, entries: RevocationList['entries'] = []): RevocationList => ({
  format: 'thyron.licence-revocations/1', sequence, issued_at: '2027-03-01T00:00:00Z', entries,
});
const at = (d: string) => new Date(`${d}T12:00:00Z`);

let dir: string;
let signScript: string;
beforeAll(async () => {
  dir = await tempDir();
  // A stand-in for an HSM client: reads the data on stdin, writes the signature on stdout.
  signScript = path.join(dir, 'sign.js');
  await fs.writeFile(path.join(dir, 'k.pem'), key.privPem, { mode: 0o600 });
  await fs.writeFile(signScript, `const c=require('crypto'),fs=require('fs');const d=fs.readFileSync(0);
const s=c.sign(null,d,c.createPrivateKey(fs.readFileSync(process.argv[2],'utf8')));
process.stdout.write(process.argv[3]==='b64'?s.toString('base64')+'\\n':process.argv[3]==='short'?s.subarray(0,10):s);process.exit(Number(process.argv[4]||0));`);
});
afterAll(async () => { await fs.rm(dir, { recursive: true, force: true }); });

describe('signers', () => {
  const data = Buffer.from('payload');
  it('a command signer signs through an external client, raw or base64, and the result verifies', async () => {
    for (const mode of ['raw', 'b64']) {
      const s = commandSigner({ command: [process.execPath, signScript, path.join(dir, 'k.pem'), mode], publicKeyPem: key.pub });
      expect(s.hardwareBacked).toBe(true);
      const env = await signPayloadWith(canonicalHash({ a: 1 }), 'licence', s, signedAt);
      expect(env.key_id).toBe(key.id);
      expect(verifySignature(env, canonicalHash({ a: 1 }), 'licence', trusted)).toMatchObject({ valid: true });
    }
    expect((await fileSigner(key.priv).sign(data)).length).toBe(64);
  });
  it('refuses a signature its public key does not verify, a short answer, a failing or missing command', async () => {
    const wrong = commandSigner({ command: [process.execPath, signScript, path.join(dir, 'k.pem'), 'raw'], publicKeyPem: other.pub });
    await expect(wrong.sign(data)).rejects.toThrow(/does not verify: wrong key/);
    await expect(commandSigner({ command: [process.execPath, signScript, path.join(dir, 'k.pem'), 'short'], publicKeyPem: key.pub }).sign(data))
      .rejects.toThrow(/not a 64-byte Ed25519 signature/);
    await expect(commandSigner({ command: [process.execPath, signScript, path.join(dir, 'k.pem'), 'raw', '3'], publicKeyPem: key.pub }).sign(data))
      .rejects.toThrow(/exit code 3/);
    await expect(commandSigner({ command: [path.join(dir, 'no-such-tool')], publicKeyPem: key.pub }).sign(data)).rejects.toThrow(/could not be started/);
    expect(() => commandSigner({ command: [], publicKeyPem: key.pub })).toThrow(/empty/);
  });
  it('a PKCS#11 signer never takes the PIN as an argument', () => {
    expect(() => pkcs11Signer({ module: 'x.so', tokenLabel: 't', keyId: '01', pinEnv: 'THYRON_TEST_UNSET_PIN', publicKeyPem: key.pub })).toThrow(/is not set/);
    expect(() => pkcs11Signer({ module: 'x.so', tokenLabel: 't', keyId: '01', pinEnv: '1234; rm', publicKeyPem: key.pub })).toThrow(/not a valid environment variable name/);
    expect(() => pkcs11Signer({ module: 'x.so', tokenLabel: 't', keyId: 'zz', pinEnv: 'PATH', publicKeyPem: key.pub })).toThrow(/hex/);
  });
});

// Runs only where SoftHSM and OpenSC are installed (they are not needed elsewhere).
const hasHsm = spawnSync('softhsm2-util', ['--version']).status === 0 && spawnSync('pkcs11-tool', ['--help']).error === undefined;
(hasHsm ? describe : describe.skip)('signing inside a PKCS#11 HSM (SoftHSM)', () => {
  it('issues a licence whose key never leaves the token, and the licence verifies offline', async () => {
    const hsm = path.join(dir, 'hsm');
    await fs.mkdir(path.join(hsm, 'tokens'), { recursive: true });
    await fs.writeFile(path.join(hsm, 'softhsm2.conf'), `directories.tokendir = ${path.join(hsm, 'tokens')}\nobjectstore.backend = file\n`);
    const env = { ...process.env, SOFTHSM2_CONF: path.join(hsm, 'softhsm2.conf'), THYRON_TEST_HSM_PIN: '246810' };
    const lib = ['/usr/lib/softhsm/libsofthsm2.so', '/usr/lib/x86_64-linux-gnu/softhsm/libsofthsm2.so'].find((f) => spawnSync('test', ['-e', f]).status === 0)!;
    execFileSync('softhsm2-util', ['--init-token', '--free', '--label', 'thyron-ci', '--pin', '246810', '--so-pin', '135790'], { env, stdio: 'ignore' });
    execFileSync('pkcs11-tool', ['--module', lib, '--token-label', 'thyron-ci', '--login', '--pin', 'env:THYRON_TEST_HSM_PIN', '--keypairgen', '--key-type', 'EC:edwards25519', '--id', 'a1', '--label', 'licence'], { env, stdio: 'ignore' });
    const pubFile = path.join(hsm, 'pub.pem');
    execFileSync('pkcs11-tool', ['--module', lib, '--token-label', 'thyron-ci', '--read-object', '--type', 'pubkey', '--id', 'a1', '--output-file', pubFile], { env, stdio: 'ignore' });
    // As the tools wrote it (PEM or DER, by OpenSC version), then in the standard form for the trusted keys.
    const publicKeyPem = ed25519PublicKeyFrom(await fs.readFile(pubFile)).export({ format: 'pem', type: 'spki' }).toString();
    const saved = { ...process.env };
    Object.assign(process.env, env);
    try {
      const signer = pkcs11Signer({ module: lib, tokenLabel: 'thyron-ci', keyId: 'a1', pinEnv: 'THYRON_TEST_HSM_PIN', publicKeyPem });
      expect(signer.description).toBe('pkcs11:thyron-ci/a1');
      const file = await issueLicenceWith(licence, signer, signedAt);
      const hsmKey = { id: keyIdOf(signer.publicKey), pub: publicKeyPem } as never;
      expect(verifyLicence(file, { trustedKeys: trust([{ key: hsmKey }]), at: at('2027-01-01') })).toMatchObject({ valid: true });
    } finally {
      process.env = saved;
    }
  });
});

describe('cancellation lists', () => {
  it('refuse a listed licence from its effective date, warn before it, and never apply grace to it', async () => {
    const lf = await issueLicenceWith(licence, fileSigner(key.priv), signedAt);
    const rf = await issueRevocationList(list(4, [{ licence_id: '6f1c1c3e-1d2b-4c55-9a8e-2b3c4d5e6f80', status: 'suspended', effective_at: '2027-03-10T00:00:00Z', reason: 'Unpaid invoices' }]), fileSigner(key.priv));
    const r = verifyRevocationList(rf, trusted);
    expect(r.valid).toBe(true);
    const before = verifyLicence(lf, { trustedKeys: trusted, at: at('2027-03-05'), revocations: r.list });
    expect(before).toMatchObject({ valid: true });
    expect(before.warnings).toEqual(['the licence will be suspended on 2027-03-10T00:00:00Z: Unpaid invoices']);
    expect(verifyLicence(lf, { trustedKeys: trusted, at: at('2027-03-10'), revocations: r.list }).reasons)
      .toEqual(['the licence was suspended on 2027-03-10T00:00:00Z (cancellation list 4): Unpaid invoices']);
    expect(verifyLicence(lf, { trustedKeys: trusted, at: at('2027-03-10'), revocations: list(5) }).valid).toBe(true);
  });
  it('are refused when tampered with, signed for another purpose, by an untrusted key, older than one accepted, or malformed', async () => {
    const rf = await issueRevocationList(list(7, [{ licence_id: '6f1c1c3e-1d2b-4c55-9a8e-2b3c4d5e6f80', status: 'terminated', effective_at: '2027-03-10T00:00:00Z', reason: 'Contract ended' }]), fileSigner(key.priv));
    expect(verifyRevocationList({ ...rf, list: { ...rf.list, entries: [] } }, trusted).problems).toContain('the signature does not cover this document (its hash differs)');
    expect(verifyRevocationList(rf, trust([{ key, purposes: ['licence'] }])).problems).toContain(`key ${key.id} is not trusted to sign revocation documents`);
    expect(verifyRevocationList(rf, trust([{ key: other, purposes: ['revocation'] }])).valid).toBe(false);
    expect(verifyRevocationList(rf, trusted, { minSequence: 8 }).problems[0]).toMatch(/older than list 8/);
    expect(verifyRevocationList(rf, trusted, { minSequence: 7 }).valid).toBe(true);
    const lic = await issueLicenceWith(licence, fileSigner(key.priv));
    expect(verifyRevocationList(lic, trusted).valid).toBe(false);
    expect(verifyRevocationList('not json', trusted).valid).toBe(false);
    await expect(issueRevocationList(list(0), fileSigner(key.priv))).rejects.toThrow(/sequence/);
    await expect(issueRevocationList(list(2, [
      { licence_id: 'a', status: 'suspended', effective_at: '2027-01-01T00:00:00Z', reason: 'One' },
      { licence_id: 'a', status: 'terminated', effective_at: '2027-01-01T00:00:00Z', reason: 'Two' },
    ]), fileSigner(key.priv))).rejects.toThrow(/listed twice/);
  });
});

describe('the renew-by date', () => {
  const withRefresh = { ...licence, refresh_by: '2027-03-01' };
  it('runs the licence in grace from refresh_by, and stops it 30 days later', async () => {
    const f = await issueLicenceWith(withRefresh, fileSigner(key.priv), signedAt);
    expect(verifyLicence(f, { trustedKeys: trusted, at: at('2027-02-28') })).toMatchObject({ valid: true, inGrace: false, validUntil: '2027-03-01', graceUntil: '2027-03-31' });
    const g = verifyLicence(f, { trustedKeys: trusted, at: at('2027-03-15') });
    expect(g).toMatchObject({ valid: true, inGrace: true });
    expect(g.warnings[0]).toMatch(/due to be refreshed by 2027-03-01.*obtain a fresh licence file/);
    expect(verifyLicence(f, { trustedKeys: trusted, at: at('2027-03-31') }).reasons[0]).toMatch(/grace period ended on 2027-03-31/);
  });
  it('is only for subscriptions, inside the term', async () => {
    await expect(issueLicenceWith({ ...withRefresh, refresh_by: '2028-01-01' }, fileSigner(key.priv))).rejects.toThrow(/no later than term_end/);
    await expect(issueLicenceWith({ ...withRefresh, licence_model: 'perpetual', term_months: undefined, term_end: undefined, licensed_version_scope: '^2.0.0' },
      fileSigner(key.priv))).rejects.toThrow(/perpetual licences must keep running/);
  });
});

describe('the CLI', () => {
  async function run(...args: string[]) {
    const out: string[] = [], err: string[] = [];
    const code = await main(args, (s) => out.push(s), (s) => err.push(s));
    return { code, out: out.join('\n'), err: err.join('\n') };
  }
  it('signs through a command, refuses a key file under --require-hardware, and keeps the newest list accepted', async () => {
    const p = (f: string) => path.join(dir, f);
    await fs.writeFile(p('pub.pem'), key.pub);
    await fs.writeFile(p('trusted.json'), JSON.stringify(trusted));
    const cmd = JSON.stringify([process.execPath, signScript, p('k.pem'), 'b64']);
    await fs.writeFile(p('l5.json'), JSON.stringify(list(5, [{ licence_id: '6f1c1c3e-1d2b-4c55-9a8e-2b3c4d5e6f80', status: 'suspended', effective_at: '2027-03-10T00:00:00Z', reason: 'Unpaid invoices' }])));
    await fs.writeFile(p('l3.json'), JSON.stringify(list(3)));
    expect((await run('revocations', 'issue', '--in', p('l5.json'), '--out', p('r5.json'), '--sign-command', cmd, '--public', p('pub.pem'))).code).toBe(0);
    const kf = await run('revocations', 'issue', '--in', p('l3.json'), '--out', p('r3.json'), '--key', p('k.pem'), '--require-hardware');
    expect(kf.code).toBe(2);
    expect(kf.err).toMatch(/refuses a key file/);
    const plain = await run('revocations', 'issue', '--in', p('l3.json'), '--out', p('r3.json'), '--key', p('k.pem'));
    expect(plain.code).toBe(0);
    expect(plain.err).toMatch(/warning: signing with a key file/);
    expect((await run('revocations', 'verify', '--list', p('r5.json'), '--trusted-keys', p('trusted.json'), '--state', p('state.json'))).code).toBe(0);
    expect(JSON.parse(await fs.readFile(p('state.json'), 'utf8'))).toEqual({ highest_revocation_sequence: 5 });
    const old = await run('revocations', 'verify', '--list', p('r3.json'), '--trusted-keys', p('trusted.json'), '--state', p('state.json'));
    expect(old.code).toBe(1);
    expect(old.err).toMatch(/older than list 5/);
    await fs.writeFile(p('lic.in.json'), JSON.stringify(licence));
    expect((await run('licence', 'issue', '--in', p('lic.in.json'), '--out', p('lic.json'), '--sign-command', cmd, '--public', p('pub.pem'))).code).toBe(0);
    const v = await run('licence', 'verify', '--licence', p('lic.json'), '--trusted-keys', p('trusted.json'), '--revocations', p('r5.json'), '--at', '2027-04-01T00:00:00Z');
    expect(v.code).toBe(1);
    expect(v.out).toMatch(/suspended on 2027-03-10/);
  });
});
