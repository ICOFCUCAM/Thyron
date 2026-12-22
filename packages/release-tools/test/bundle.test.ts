import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { buildBundle, canonicalJson, MANIFEST_FILE, SIGNATURE_FILE, signPayload, canonicalHash, verifyBundle, type BundleComponent, type ReleaseManifest } from '../src';
import { newKey, tempDir, trust } from './helpers';

const key = newKey();
const trusted = trust([{ key }]);
const components: BundleComponent[] = [
  { name: 'core-api', version: '2.1.0', kind: 'image', image: 'registry.local/thyron/core-api', image_digest: `sha256:${'1'.repeat(64)}`, files: ['images/core-api.tar'] },
  { name: 'migrations', version: '0022', kind: 'migrations', files: ['database/0001_roles.sql', 'database/0022_incidents.sql'] },
];

async function makeBundle(): Promise<string> {
  const dir = await tempDir();
  await fs.mkdir(path.join(dir, 'images'));
  await fs.mkdir(path.join(dir, 'database'));
  await fs.writeFile(path.join(dir, 'images/core-api.tar'), Buffer.alloc(200_000, 7));
  await fs.writeFile(path.join(dir, 'database/0001_roles.sql'), 'CREATE ROLE thyron_owner;\n');
  await fs.writeFile(path.join(dir, 'database/0022_incidents.sql'), 'SELECT 1;\n');
  await fs.writeFile(path.join(dir, 'README.txt'), 'THYRON release\n');
  await buildBundle(dir, { version: '2.1.0', components, signingKey: key.priv, createdAt: new Date('2026-12-01T00:00:00Z'), signedAt: new Date('2026-12-01T00:00:00Z') });
  return dir;
}

const readManifest = async (dir: string) => JSON.parse(await fs.readFile(path.join(dir, MANIFEST_FILE), 'utf8')) as ReleaseManifest;

describe('release bundles', () => {
  let dir: string;
  beforeEach(async () => { dir = await makeBundle(); });
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  it('list every file with its size and SHA-256, in path order, in canonical JSON', async () => {
    const text = await fs.readFile(path.join(dir, MANIFEST_FILE), 'utf8');
    const m = JSON.parse(text) as ReleaseManifest;
    expect(text).toBe(canonicalJson(m) + '\n');
    expect(m).toMatchObject({ format: 'thyron.release-manifest/1', product: 'THYRON', version: '2.1.0', created_at: '2026-12-01T00:00:00.000Z' });
    expect(m.files.map((f) => f.path)).toEqual(['README.txt', 'database/0001_roles.sql', 'database/0022_incidents.sql', 'images/core-api.tar']);
    expect(m.files[3]).toEqual({ path: 'images/core-api.tar', size: 200_000, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(m.components.map((c) => c.name)).toEqual(['core-api', 'migrations']);
  });

  it('verify when nothing has changed', async () => {
    const r = await verifyBundle(dir, trusted);
    expect(r).toMatchObject({ valid: true, problems: [], version: '2.1.0', keyId: key.id, files: 4 });
  });

  it('refuse an altered file', async () => {
    await fs.writeFile(path.join(dir, 'database/0022_incidents.sql'), 'SELECT 2;\n');
    expect((await verifyBundle(dir, trusted)).problems).toEqual(['database/0022_incidents.sql has been altered (size or SHA-256 differs from the manifest)']);
  });

  it('refuse a file altered without changing its size', async () => {
    const f = path.join(dir, 'images/core-api.tar');
    const b = await fs.readFile(f);
    b[100_000] = 8;
    await fs.writeFile(f, b);
    expect((await verifyBundle(dir, trusted)).valid).toBe(false);
  });

  it('refuse a missing file', async () => {
    await fs.rm(path.join(dir, 'README.txt'));
    expect((await verifyBundle(dir, trusted)).problems).toEqual(['README.txt is missing']);
  });

  it('refuse an added file, also in a new directory', async () => {
    await fs.mkdir(path.join(dir, 'extra'));
    await fs.writeFile(path.join(dir, 'extra/backdoor.sh'), '#!/bin/sh\n');
    expect((await verifyBundle(dir, trusted)).problems).toEqual(['extra/backdoor.sh is not in the manifest (added file)']);
  });

  it('refuse a symbolic link', async () => {
    await fs.symlink('/etc/passwd', path.join(dir, 'link'));
    expect((await verifyBundle(dir, trusted)).problems).toContain('link is not a regular file');
  });

  it('refuse a manifest edited to match an altered file', async () => {
    await fs.writeFile(path.join(dir, 'README.txt'), 'changed\n');
    const m = await readManifest(dir);
    m.files[0] = { path: 'README.txt', size: 8, sha256: canonicalHash('x') };
    await fs.writeFile(path.join(dir, MANIFEST_FILE), canonicalJson(m) + '\n');
    const r = await verifyBundle(dir, trusted);
    expect(r.valid).toBe(false);
    expect(r.problems).toContain('the signature does not cover this document (its hash differs)');
  });

  it('refuse a manifest that is re-signed by an untrusted key', async () => {
    const attacker = newKey();
    await fs.writeFile(path.join(dir, 'README.txt'), 'changed\n');
    await buildBundle(dir, { version: '2.1.0', components, signingKey: attacker.priv });
    expect((await verifyBundle(dir, trusted)).problems).toEqual([`key ${attacker.id} is not in the trusted keys`]);
  });

  it('refuse a manifest that is not in canonical form', async () => {
    const m = await readManifest(dir);
    await fs.writeFile(path.join(dir, MANIFEST_FILE), JSON.stringify(m, null, 2));
    expect((await verifyBundle(dir, trusted)).problems).toEqual([expect.stringMatching(/not in canonical form/)]);
  });

  it('refuse a signature by a rotated-out or revoked key', async () => {
    expect((await verifyBundle(dir, trust([{ key, until: '2026-11-01T00:00:00Z' }]))).problems).toEqual([expect.stringContaining('had expired')]);
    expect((await verifyBundle(dir, trust([{ key, revoked: true }]))).problems).toEqual([`key ${key.id} is revoked`]);
    expect((await verifyBundle(dir, trust([{ key, purposes: ['licence'] }]))).problems).toEqual([expect.stringContaining('not trusted to sign release')]);
  });

  it('refuse a licence signature put in place of the release signature', async () => {
    const m = await readManifest(dir);
    const sig = signPayload(canonicalHash(m), 'licence', key.priv);
    await fs.writeFile(path.join(dir, SIGNATURE_FILE), JSON.stringify(sig));
    expect((await verifyBundle(dir, trusted)).problems).toEqual(['the signature is for licence, not release']);
  });

  it('report missing or garbled manifest and signature files', async () => {
    await fs.writeFile(path.join(dir, SIGNATURE_FILE), 'garbage');
    expect((await verifyBundle(dir, trusted)).problems).toEqual(['the signature is not a JSON object']);
    await fs.rm(path.join(dir, SIGNATURE_FILE));
    expect((await verifyBundle(dir, trusted)).problems).toEqual([`${SIGNATURE_FILE} is missing`]);
    await fs.writeFile(path.join(dir, SIGNATURE_FILE), '{}');
    await fs.writeFile(path.join(dir, MANIFEST_FILE), '{');
    expect((await verifyBundle(dir, trusted)).problems).toEqual(['the manifest is not valid JSON']);
    await fs.rm(path.join(dir, MANIFEST_FILE));
    expect((await verifyBundle(dir, trusted)).problems).toEqual([`${MANIFEST_FILE} is missing`]);
    expect((await verifyBundle(path.join(dir, 'nope'), trusted)).valid).toBe(false);
  });

  it('report a signed manifest with unsafe paths or bad entries', async () => {
    const m = await readManifest(dir) as unknown as Record<string, unknown>;
    m.files = [{ path: '../etc/passwd', size: -1, sha256: 'zz' }, { path: '/abs', size: 1, sha256: 'a'.repeat(64) }];
    await fs.writeFile(path.join(dir, MANIFEST_FILE), canonicalJson(m) + '\n');
    await fs.writeFile(path.join(dir, SIGNATURE_FILE), JSON.stringify(signPayload(canonicalHash(m), 'release', key.priv)));
    const r = await verifyBundle(dir, trusted);
    expect(r.valid).toBe(false);
    expect(r.problems.join('\n')).toMatch(/\.\.\/etc\/passwd must not contain/);
    expect(r.problems.join('\n')).toMatch(/\/abs must be a relative POSIX path/);
    expect(r.problems.join('\n')).toMatch(/not a whole number/);
    expect(r.problems.join('\n')).toMatch(/refers to images\/core-api.tar, which the manifest does not list/);
  });
});

describe('building bundles', () => {
  it('refuses an invalid version, a symbolic link and a component naming a missing file', async () => {
    const dir = await tempDir();
    await fs.writeFile(path.join(dir, 'a.txt'), 'a');
    await expect(buildBundle(dir, { version: '2.1', signingKey: key.priv })).rejects.toThrow('not a semantic version');
    await expect(buildBundle(dir, { version: '2.1.0', signingKey: key.priv, components: [{ name: 'x', version: '1', kind: 'other', files: ['b.txt'] }] }))
      .rejects.toThrow('refers to b.txt');
    await expect(buildBundle(dir, { version: '2.1.0', signingKey: key.priv, components: [{ name: 'x', version: '1', kind: 'image', files: ['a.txt'] }] }))
      .rejects.toThrow('names no image reference');
    await fs.symlink('a.txt', path.join(dir, 'b.txt'));
    await expect(buildBundle(dir, { version: '2.1.0', signingKey: key.priv })).rejects.toThrow('regular files only');
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('does not list its own manifest and signature on a rebuild', async () => {
    const dir = await tempDir();
    await fs.writeFile(path.join(dir, 'a.txt'), 'a');
    await buildBundle(dir, { version: '1.0.0', signingKey: key.priv });
    const { manifest } = await buildBundle(dir, { version: '1.0.1', signingKey: key.priv });
    expect(manifest.files.map((f) => f.path)).toEqual(['a.txt']);
    expect((await verifyBundle(dir, trusted)).valid).toBe(true);
    await fs.rm(dir, { recursive: true, force: true });
  });
});
