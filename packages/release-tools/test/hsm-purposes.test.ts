import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import * as path from 'node:path';
import { canonicalHash, PURPOSES, type Purpose } from '../src';
import { main } from '../src/cli';
import { ociArchive, tar, tempDir } from './helpers';

/**
 * Every signing purpose, signed inside a PKCS#11 token (SoftHSM standing in for
 * the production HSM, whichever product the owner chooses) through the CLI with
 * --require-hardware, and verified offline against a trusted-keys file that
 * trusts each key for its own purpose only (KEY-CEREMONY.md). Runs only where
 * SoftHSM and OpenSC are installed (CI installs them).
 */
const LIB = ['/usr/lib/softhsm/libsofthsm2.so', '/usr/lib/x86_64-linux-gnu/softhsm/libsofthsm2.so'].find((f) => existsSync(f));
const hasHsm = LIB !== undefined && spawnSync('softhsm2-util', ['--version']).status === 0 && spawnSync('pkcs11-tool', ['--help']).error === undefined;

const TOKEN = 'thyron-ceremony-test';
const PIN_ENV = 'THYRON_TEST_CEREMONY_PIN';
// Test-only values for a throw-away token made in a temporary directory.
const PIN = '482915';
const SO_PIN = '73920461';
const KEY_IDS: Record<Purpose, string> = { release: 'c1', licence: 'c2', revocation: 'c3', model_pack: 'c4', deletion: 'c5', image: 'c6' };
const VERSION = '2.1.0';
const NAMES = ['core-api', 'migrate'];

async function run(...args: string[]) {
  const out: string[] = [], err: string[] = [];
  const code = await main(args, (s) => out.push(s), (s) => err.push(s));
  return { code, out: out.join('\n'), err: err.join('\n') };
}

(hasHsm ? describe : describe.skip)('every signing purpose inside a PKCS#11 HSM (SoftHSM)', () => {
  let dir: string;
  let saved: NodeJS.ProcessEnv;
  const p = (...f: string[]) => path.join(dir, ...f);
  const pkcs11 = (args: string[]) => execFileSync('pkcs11-tool', ['--module', LIB!, '--token-label', TOKEN, ...args], { env: process.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  /** The SIGNER options for the HSM key of a purpose. */
  const hsm = (purpose: Purpose, pinEnv = PIN_ENV) => ['--pkcs11-module', LIB!, '--pkcs11-token', TOKEN, '--pkcs11-key-id', KEY_IDS[purpose],
    '--pkcs11-pin-env', pinEnv, '--public', p(`${purpose}.pub.pem`), '--require-hardware'];
  const signedBy = async (file: string) => (JSON.parse(await fs.readFile(file, 'utf8')).signature.key_id as string);
  const keyIdOfPurpose = async (purpose: Purpose) => {
    const keys = JSON.parse(await fs.readFile(p('trusted-keys.json'), 'utf8')).keys as { key_id: string; purposes: string[] }[];
    return keys.find((k) => k.purposes.length === 1 && k.purposes[0] === purpose)!.key_id;
  };

  beforeAll(async () => {
    dir = await tempDir();
    saved = { ...process.env };
    await fs.mkdir(p('tokens'));
    await fs.writeFile(p('softhsm2.conf'), `directories.tokendir = ${p('tokens')}\nobjectstore.backend = file\n`);
    process.env.SOFTHSM2_CONF = p('softhsm2.conf');
    process.env[PIN_ENV] = PIN;
    execFileSync('softhsm2-util', ['--init-token', '--free', '--label', TOKEN, '--pin', PIN, '--so-pin', SO_PIN], { env: process.env, stdio: 'ignore' });
    // Key generation as the ceremony does it (section 3): on the token, Ed25519, sensitive, signing only, not extractable.
    for (const purpose of PURPOSES) {
      pkcs11(['--login', '--pin', `env:${PIN_ENV}`, '--keypairgen', '--key-type', 'EC:edwards25519', '--id', KEY_IDS[purpose], '--label', purpose,
        '--sensitive', '--usage-sign']);
      pkcs11(['--read-object', '--type', 'pubkey', '--id', KEY_IDS[purpose], '--output-file', p(`${purpose}.pub.pem`)]);
      const t = await run('trust', '--keys', p('trusted-keys.json'), '--public', p(`${purpose}.pub.pem`), '--purposes', purpose, '--valid-from', '2020-01-01T00:00:00Z');
      expect(t.code).toBe(0);
    }
  });
  afterAll(async () => {
    process.env = saved;
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('holds one key per purpose on the token, each sensitive and never extractable; only public keys leave it', async () => {
    const listing = pkcs11(['--login', '--pin', `env:${PIN_ENV}`, '--list-objects', '--type', 'privkey']);
    const objects = listing.split(/Private Key Object/).slice(1);
    expect(objects).toHaveLength(PURPOSES.length);
    for (const o of objects) expect(o).toMatch(/Access:\s+sensitive, always sensitive, never extractable, local/);
    const ids = new Set<string>();
    for (const purpose of PURPOSES) ids.add(await keyIdOfPurpose(purpose));
    expect(ids.size).toBe(PURPOSES.length);
  });

  it('licence: issued inside the HSM, verifies offline', async () => {
    await fs.writeFile(p('licence.json'), JSON.stringify({
      format: 'thyron.licence/1', licence_id: '6f1c1c3e-1d2b-4c55-9a8e-2b3c4d5e6f80', licence_model: 'perpetual', edition: 'sovereign',
      licensed_entity: 'Example institution', licensed_version_scope: '>=2.0.0 <3.0.0', term_start: '2026-12-01', deployment_model: 'customer_operated',
      jurisdictions: ['TL'], environments: 1, institutional_users: 100, modules: ['comms_ops'], issued_at: '2026-12-01T00:00:00Z',
    }));
    expect((await run('licence', 'issue', '--in', p('licence.json'), ...hsm('licence'), '--out', p('licence.signed.json'))).code).toBe(0);
    expect(await signedBy(p('licence.signed.json'))).toBe(await keyIdOfPurpose('licence'));
    const v = await run('licence', 'verify', '--licence', p('licence.signed.json'), '--trusted-keys', p('trusted-keys.json'), '--running-version', VERSION, '--at', '2027-01-01T00:00:00Z');
    expect(v).toMatchObject({ code: 0 });
  });

  it('revocation: a cancellation list signed inside the HSM verifies offline', async () => {
    await fs.writeFile(p('list.json'), JSON.stringify({ format: 'thyron.licence-revocations/1', sequence: 3, issued_at: '2026-12-01T00:00:00Z', entries: [] }));
    expect((await run('revocations', 'issue', '--in', p('list.json'), ...hsm('revocation'), '--out', p('thyron-revocations.json'))).code).toBe(0);
    expect((await run('revocations', 'verify', '--list', p('thyron-revocations.json'), '--trusted-keys', p('trusted-keys.json'))).code).toBe(0);
    expect(await signedBy(p('thyron-revocations.json'))).toBe(await keyIdOfPurpose('revocation'));
  });

  it('model_pack: a model pack signed inside the HSM verifies offline with its weights', async () => {
    await fs.mkdir(p('weights'));
    await fs.writeFile(p('weights', 'part-1.bin'), 'test weights');
    await fs.writeFile(p('pack.json'), JSON.stringify({
      format: 'thyron.model-pack/1', model: { name: 'site-approved-model', version: '1.0.0' },
      licence: { name: 'Test-Licence-1.0', text_reference: 'LICENCE.txt', reviewed_by: 'Test counsel' },
      evaluation: { record: 'EVAL-TEST-0001', performed_by: 'Test evaluators', performed_at: '2026-12-01T00:00:00Z',
        suites: [{ name: 'schema conformance', result: '100/100', passed: true }], passed: true },
      approved_by: [{ name: 'Test approver', role: 'AI governance', approved_at: '2026-12-02T00:00:00Z' }], created_at: '2026-12-02T00:00:00Z',
    }));
    expect((await run('model-pack', 'sign', '--in', p('pack.json'), ...hsm('model_pack'), '--out', p('pack.signed.json'), '--weights', p('weights'))).code).toBe(0);
    expect((await run('model-pack', 'verify', '--pack', p('pack.signed.json'), '--trusted-keys', p('trusted-keys.json'), '--weights', p('weights'),
      '--model', 'site-approved-model')).code).toBe(0);
    expect(await signedBy(p('pack.signed.json'))).toBe(await keyIdOfPurpose('model_pack'));
  });

  it('deletion: a deletion certificate signed inside the HSM verifies offline', async () => {
    const c = {
      format: 'thyron.deletion-certificate/1', deletion_id: 'a0000000-0000-0000-0000-0000000000d1', tenant_id: 'a0000000-0000-0000-0000-000000000000',
      issued_by: '99999999-0000-0000-0000-000000000001', issued_at: '2026-12-22T10:00:00.000Z',
      execution: { started_at: '2026-12-21T10:00:00.000Z', executed_at: '2026-12-21T10:05:00.000Z', executed_by: 'data-deletion-worker' },
      legal_holds: [],
      tables: [{ table: 'content.assets', disposition: 'delete', reason: 'Live data', rows_before: 12, rows_after: 0, deleted_rows: 12, anonymised_rows: 0 }],
      objects: [],
      key_destruction: { outcome: 'scheduled_for_destruction', key_id: 'key-a', destroy_at: '2027-01-21T00:00:00.000Z', evidence: 'Request kd-1' },
    };
    await fs.writeFile(p('certificate.json'), JSON.stringify({ certificate: c, certificate_sha256: canonicalHash(c) }));
    expect((await run('certificate', 'sign', '--in', p('certificate.json'), ...hsm('deletion'), '--out', p('certificate.signed.json'))).code).toBe(0);
    expect((await run('certificate', 'verify', '--certificate', p('certificate.signed.json'), '--trusted-keys', p('trusted-keys.json'))).code).toBe(0);
    expect(await signedBy(p('certificate.signed.json'))).toBe(await keyIdOfPurpose('deletion'));
  });

  it('image and release: the image attestation and the bundle are signed inside the HSM; the bundle verifies with --require-signed-images', async () => {
    const b = p('bundle');
    for (const sub of ['images', 'sbom', 'provenance', 'signatures']) await fs.mkdir(path.join(b, sub), { recursive: true });
    const images = [];
    const components = [];
    for (const [i, name] of NAMES.entries()) {
      const digest = `sha256:${String(i + 1).repeat(64)}`;
      const image = `registry.example.invalid/thyron/${name}`;
      await fs.writeFile(path.join(b, `images/${name}.oci.tar`), ociArchive(digest));
      await fs.writeFile(path.join(b, `sbom/${name}.spdx.json`), JSON.stringify({ spdxVersion: 'SPDX-2.3', SPDXID: 'SPDXRef-DOCUMENT', name, packages: [] }));
      await fs.writeFile(path.join(b, `provenance/${name}.intoto.json`), JSON.stringify({ _type: 'https://in-toto.io/Statement/v1',
        predicateType: 'https://slsa.dev/provenance/v1', subject: [{ name: image, digest: { sha256: digest.slice(7) } }], predicate: {} }));
      await fs.writeFile(path.join(b, `signatures/${name}.sig.oci.tar`), tar([{ name: 'index.json', data: '{"manifests":[]}' }]));
      await fs.writeFile(path.join(b, `signatures/${name}.att.oci.tar`), tar([{ name: 'index.json', data: '{"manifests":[]}' }]));
      images.push({ name, image, digest, archive: { path: `images/${name}.oci.tar`, sha256: '' },
        sbom: { path: `sbom/${name}.spdx.json`, sha256: '', format: 'spdx-json' },
        provenance: { path: `provenance/${name}.intoto.json`, sha256: '', predicate_type: 'https://slsa.dev/provenance/v1' },
        signature_archive: { path: `signatures/${name}.sig.oci.tar`, sha256: '' }, attestations_archive: { path: `signatures/${name}.att.oci.tar`, sha256: '' },
        base_images: [] });
      components.push({ name, version: VERSION, kind: 'image', image, image_digest: digest, files: [`images/${name}.oci.tar`] });
    }
    await fs.writeFile(p('images.unsigned.json'), JSON.stringify({ format: 'thyron.image-attestation/1', product: 'THYRON', release: VERSION,
      created_at: '2026-12-01T00:00:00Z', source: { repository: 'https://example.invalid/thyron', commit: 'd'.repeat(40) }, builder: { id: 'test' },
      admission_keys: [], images }));
    await fs.writeFile(p('components.json'), JSON.stringify(components));
    expect((await run('images', 'sign', '--in', p('images.unsigned.json'), ...hsm('image'), '--out', path.join(b, 'thyron-images.json'), '--base', b)).code).toBe(0);
    await fs.copyFile(p('thyron-revocations.json'), path.join(b, 'thyron-revocations.json'));
    expect((await run('bundle', 'build', '--dir', b, '--version', VERSION, ...hsm('release'), '--components', p('components.json'))).code).toBe(0);
    const v = await run('bundle', 'verify', '--dir', b, '--trusted-keys', p('trusted-keys.json'), '--require-signed-images');
    expect(v).toMatchObject({ code: 0 });
    expect(v.out).toMatch(/^VALID bundle 2\.1\.0/);
    expect(JSON.parse(await fs.readFile(path.join(b, 'thyron-release.sig.json'), 'utf8')).key_id).toBe(await keyIdOfPurpose('release'));
    expect(await signedBy(path.join(b, 'thyron-images.json'))).toBe(await keyIdOfPurpose('image'));
    expect((await run('images', 'verify', '--bundle', b, '--trusted-keys', p('trusted-keys.json'))).code).toBe(0);
  });

  it('keeps the purposes apart: a document signed with another purpose\'s HSM key is refused', async () => {
    // A licence signed with the release key, a cancellation list with the licence key, a certificate with the image key.
    expect((await run('licence', 'issue', '--in', p('licence.json'), ...hsm('release'), '--out', p('x-licence.json'))).code).toBe(0);
    const l = await run('licence', 'verify', '--licence', p('x-licence.json'), '--trusted-keys', p('trusted-keys.json'), '--at', '2027-01-01T00:00:00Z');
    expect(l.code).toBe(1);
    expect(l.out + l.err).toMatch(/not trusted to sign licence documents/);
    expect((await run('revocations', 'issue', '--in', p('list.json'), ...hsm('licence'), '--out', p('x-list.json'))).code).toBe(0);
    expect((await run('revocations', 'verify', '--list', p('x-list.json'), '--trusted-keys', p('trusted-keys.json'))).code).toBe(1);
    expect((await run('certificate', 'sign', '--in', p('certificate.json'), ...hsm('image'), '--out', p('x-cert.json'))).code).toBe(0);
    expect((await run('certificate', 'verify', '--certificate', p('x-cert.json'), '--trusted-keys', p('trusted-keys.json'))).code).toBe(1);
  });

  it('refuses a key file on the signing host, signs nothing with a wrong PIN or key id, and never prints the PIN', async () => {
    expect((await run('keygen', '--private', p('dev.key'), '--public', p('dev.pub'))).code).toBe(0);
    const file = await run('licence', 'issue', '--in', p('licence.json'), '--key', p('dev.key'), '--require-hardware', '--out', p('y.json'));
    expect(file.code).toBe(2);
    expect(file.err).toMatch(/--require-hardware refuses a key file/);
    process.env.THYRON_TEST_WRONG_PIN = '000000';
    const wrongPin = await run('licence', 'issue', '--in', p('licence.json'), ...hsm('licence', 'THYRON_TEST_WRONG_PIN'), '--out', p('y.json'));
    expect(wrongPin.code).not.toBe(0);
    const wrongKey = await run('licence', 'issue', '--in', p('licence.json'), ...hsm('licence').map((a) => (a === KEY_IDS.licence ? KEY_IDS.release : a)), '--out', p('z.json'));
    expect(wrongKey.code).not.toBe(0);
    expect(wrongKey.err).toMatch(/does not verify: wrong key/);
    await expect(fs.access(p('y.json'))).rejects.toThrow();
    await expect(fs.access(p('z.json'))).rejects.toThrow();
    for (const r of [wrongPin, wrongKey]) expect(r.out + r.err).not.toContain(PIN);
  });
});
