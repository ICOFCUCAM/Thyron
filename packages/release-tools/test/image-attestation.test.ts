import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import {
  buildBundle, fileSigner, IMAGE_ATTESTATION_FILE, ociArchiveDigests, signImageAttestation, verifyBundle, verifyBundleImages,
  verifyImageAttestation, type ImageAttestation,
} from '../src';
import { main } from '../src/cli';
import { newKey, tempDir, trust } from './helpers';

const VERSION = '2.1.0';
const COMMIT = 'a'.repeat(40);
const digestOf = (n: number) => `sha256:${String(n).repeat(64).slice(0, 64)}`;
const NAMES = ['core-api', 'migrate'];

/** A minimal ustar archive (what an OCI image layout archive is). */
function tar(entries: { name: string; data: string; type?: string }[]): Buffer {
  const blocks: Buffer[] = [];
  for (const e of entries) {
    const data = Buffer.from(e.data);
    const h = Buffer.alloc(512);
    h.write(e.name.slice(0, 100), 0);
    h.write('0000644\0', 100);
    h.write('0000000\0', 108);
    h.write('0000000\0', 116);
    h.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
    h.write('00000000000\0', 136);
    h.write('        ', 148);
    h.write(e.type ?? '0', 156);
    h.write('ustar\0', 257);
    h.write('00', 263);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

const ociArchive = (digest: string) => tar([
  { name: 'oci-layout', data: '{"imageLayoutVersion":"1.0.0"}' },
  { name: 'blobs/sha256/' + digest.slice(7), data: '{}' },
  { name: 'index.json', data: JSON.stringify({ schemaVersion: 2, manifests: [{ mediaType: 'application/vnd.oci.image.index.v1+json', digest, size: 2 }] }) },
]);

const provenance = (name: string, digest: string) => JSON.stringify({
  _type: 'https://in-toto.io/Statement/v1', predicateType: 'https://slsa.dev/provenance/v1',
  subject: [{ name: `registry.example.invalid/thyron/${name}`, digest: { sha256: digest.slice(7) } }],
  predicate: { buildDefinition: { buildType: 'https://example.invalid/thyron/release-images/v1', externalParameters: {} }, runDetails: { builder: { id: 'test' } } },
});
const sbom = (name: string) => JSON.stringify({ spdxVersion: 'SPDX-2.3', SPDXID: 'SPDXRef-DOCUMENT', name, packages: [] });

/** Writes the image files into dir and returns an unsigned attestation for them. */
async function imageFiles(dir: string, version = VERSION): Promise<ImageAttestation> {
  for (const sub of ['images', 'sbom', 'provenance', 'signatures']) await fs.mkdir(path.join(dir, sub), { recursive: true });
  const images = [];
  for (const [i, name] of NAMES.entries()) {
    const d = digestOf(i + 1);
    await fs.writeFile(path.join(dir, `images/${name}.oci.tar`), ociArchive(d));
    await fs.writeFile(path.join(dir, `sbom/${name}.spdx.json`), sbom(name));
    await fs.writeFile(path.join(dir, `provenance/${name}.intoto.json`), provenance(name, d));
    await fs.writeFile(path.join(dir, `signatures/${name}.sig.oci.tar`), tar([{ name: 'index.json', data: '{"manifests":[]}' }]));
    await fs.writeFile(path.join(dir, `signatures/${name}.att.oci.tar`), tar([{ name: 'index.json', data: '{"manifests":[]}' }]));
    images.push({
      name, image: `registry.example.invalid/thyron/${name}`, digest: d,
      archive: { path: `images/${name}.oci.tar`, sha256: '' }, sbom: { path: `sbom/${name}.spdx.json`, sha256: '', format: 'spdx-json' as const },
      provenance: { path: `provenance/${name}.intoto.json`, sha256: '', predicate_type: 'https://slsa.dev/provenance/v1' as const },
      signature_archive: { path: `signatures/${name}.sig.oci.tar`, sha256: '' },
      attestations_archive: { path: `signatures/${name}.att.oci.tar`, sha256: '' },
      base_images: [`node:22.12.0-bookworm-slim@sha256:${'b'.repeat(64)}`],
    });
  }
  return {
    format: 'thyron.image-attestation/1', product: 'THYRON', release: version, created_at: '2026-12-01T00:00:00.000Z',
    source: { repository: 'example.invalid/thyron', commit: COMMIT, ref: `refs/tags/v${version}` },
    builder: { id: 'example.invalid/thyron/.github/workflows/release-images.yml', run: '1' },
    admission_keys: [{ kind: 'cosign', public_key_sha256: 'c'.repeat(64) }], images,
  };
}

const components = (att: ImageAttestation) => att.images.map((i) => ({ name: i.name, version: att.release, kind: 'image' as const, image: i.image, image_digest: i.digest,
  files: [i.archive!.path] }));

describe('image attestations (M15: signed images with provenance)', () => {
  const key = newKey();
  const trusted = trust([{ key, purposes: ['image'] }]);
  let dir: string;
  beforeEach(async () => { dir = await tempDir(); });
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  it('reads the digest an OCI image layout archive names, and refuses what is not one', async () => {
    const d = digestOf(7);
    await fs.writeFile(path.join(dir, 'a.tar'), ociArchive(d));
    expect(await ociArchiveDigests(path.join(dir, 'a.tar'))).toEqual([d]);
    await fs.writeFile(path.join(dir, 'b.tar'), tar([{ name: './index.json', data: JSON.stringify({ manifests: [{ digest: d }] }) }]));
    expect(await ociArchiveDigests(path.join(dir, 'b.tar'))).toEqual([d]);
    const long = 'x'.repeat(120);
    await fs.writeFile(path.join(dir, 'c.tar'), tar([{ name: '././@LongLink', data: long, type: 'L' }, { name: long.slice(0, 100), data: 'skip' },
      { name: 'index.json', data: JSON.stringify({ manifests: [{ digest: d }] }) }]));
    expect(await ociArchiveDigests(path.join(dir, 'c.tar'))).toEqual([d]);
    await fs.writeFile(path.join(dir, 'd.tar'), tar([{ name: 'oci-layout', data: '{}' }]));
    await expect(ociArchiveDigests(path.join(dir, 'd.tar'))).rejects.toThrow(/no index.json/);
    await fs.writeFile(path.join(dir, 'e.tar'), 'not a tar archive at all');
    await expect(ociArchiveDigests(path.join(dir, 'e.tar'))).rejects.toThrow();
  });

  it('signs with the file hashes taken from the directory and verifies offline', async () => {
    const f = await signImageAttestation(await imageFiles(dir), fileSigner(key.priv), { baseDir: dir });
    expect(f.signature).toMatchObject({ purpose: 'image', key_id: key.id });
    expect(f.attestation.images[0]!.sbom.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await verifyImageAttestation(JSON.stringify(f), { trustedKeys: trusted, baseDir: dir, release: VERSION })).toMatchObject({ valid: true, filesChecked: true, keyId: key.id });
  });

  it('refuses to sign without file hashes, a provenance for another digest, a non-SPDX SBOM or an unpinned base image', async () => {
    const att = await imageFiles(dir);
    await expect(signImageAttestation(att, fileSigner(key.priv))).rejects.toThrow(/sha256 must be a SHA-256/);
    await fs.writeFile(path.join(dir, 'provenance/core-api.intoto.json'), provenance('core-api', digestOf(9)));
    await expect(signImageAttestation(att, fileSigner(key.priv), { baseDir: dir })).rejects.toThrow(/does not name the image digest/);
    await fs.writeFile(path.join(dir, 'provenance/core-api.intoto.json'), provenance('core-api', digestOf(1)));
    await fs.writeFile(path.join(dir, 'sbom/core-api.spdx.json'), '{"bomFormat":"CycloneDX"}');
    await expect(signImageAttestation(att, fileSigner(key.priv), { baseDir: dir })).rejects.toThrow(/SBOM is not spdx-json/);
    await fs.writeFile(path.join(dir, 'sbom/core-api.spdx.json'), sbom('core-api'));
    att.images[0]!.base_images = ['node:22.12.0-bookworm-slim'];
    await expect(signImageAttestation(att, fileSigner(key.priv), { baseDir: dir })).rejects.toThrow(/pinned by digest/);
    att.images[0]!.base_images = [];
    att.images[0]!.digest = digestOf(5);
    await expect(signImageAttestation(att, fileSigner(key.priv), { baseDir: dir })).rejects.toThrow(/OCI archive images\/core-api.oci.tar holds/);
  });

  it('detects an altered attestation or file, another release, an untrusted key, and a key trusted for releases only', async () => {
    const f = await signImageAttestation(await imageFiles(dir), fileSigner(key.priv), { baseDir: dir });
    const altered = JSON.parse(JSON.stringify(f));
    altered.attestation.images[0].digest = digestOf(4);
    expect((await verifyImageAttestation(altered, { trustedKeys: trusted })).problems).toEqual(expect.arrayContaining([expect.stringMatching(/does not cover this document/)]));
    expect((await verifyImageAttestation(f, { trustedKeys: trusted, release: '2.2.0' })).problems).toEqual([expect.stringMatching(/for release 2.1.0, not 2.2.0/)]);
    expect((await verifyImageAttestation(f, { trustedKeys: trust([{ key: newKey(), purposes: ['image'] }]) })).valid).toBe(false);
    expect((await verifyImageAttestation(f, { trustedKeys: trust([{ key, purposes: ['release', 'licence'] }]) })).problems)
      .toEqual([expect.stringMatching(/not trusted to sign image documents/)]);
    await fs.appendFile(path.join(dir, 'sbom/migrate.spdx.json'), ' ');
    expect((await verifyImageAttestation(f, { trustedKeys: trusted, baseDir: dir })).problems).toEqual([expect.stringMatching(/migrate: SBOM sbom\/migrate.spdx.json differs/)]);
    await fs.rm(path.join(dir, 'signatures/core-api.sig.oci.tar'));
    expect((await verifyImageAttestation(f, { trustedKeys: trusted, baseDir: dir })).problems).toEqual(expect.arrayContaining([expect.stringMatching(/signature archive signatures\/core-api.sig.oci.tar is missing/)]));
    expect(await verifyImageAttestation('{', { trustedKeys: trusted })).toMatchObject({ valid: false });
  });

  it('keeps purposes apart: a key trusted for image cannot sign a release bundle', async () => {
    await fs.writeFile(path.join(dir, 'a.txt'), 'a');
    await buildBundle(dir, { version: VERSION, signingKey: key.priv });
    expect((await verifyBundle(dir, trusted)).problems).toEqual(expect.arrayContaining([expect.stringMatching(/not trusted to sign release documents/)]));
  });

  describe('in a release bundle', () => {
    const both = trust([{ key, purposes: ['release', 'image'] }]);
    async function bundle(mutate?: (att: ImageAttestation) => void, sign = true) {
      const att = await imageFiles(dir);
      const comps = components(att);
      if (sign) {
        const f = await signImageAttestation(att, fileSigner(key.priv), { baseDir: dir });
        mutate?.(f.attestation);
        await fs.writeFile(path.join(dir, IMAGE_ATTESTATION_FILE), JSON.stringify(f));
      }
      await buildBundle(dir, { version: VERSION, signingKey: key.priv, components: comps });
    }

    it('verifies every image component against the bundle\'s signed attestation', async () => {
      await bundle();
      expect((await verifyBundle(dir, both)).valid).toBe(true);
      expect(await verifyBundleImages(dir, both)).toMatchObject({ present: true, valid: true, images: [{ name: 'core-api', digest: digestOf(1) }, { name: 'migrate', digest: digestOf(2) }] });
    });

    it('reports a bundle without an attestation as unsigned', async () => {
      await bundle(undefined, false);
      expect(await verifyBundleImages(dir, both)).toMatchObject({ present: false, valid: false, problems: [expect.stringMatching(/images are unsigned/)] });
    });

    it('refuses a manifest digest that is not the attested one, and an image that is attested but not delivered', async () => {
      const att = await imageFiles(dir);
      const f = await signImageAttestation(att, fileSigner(key.priv), { baseDir: dir });
      await fs.writeFile(path.join(dir, IMAGE_ATTESTATION_FILE), JSON.stringify(f));
      const comps = components(att).slice(0, 1);
      comps[0]!.image_digest = digestOf(8);
      await buildBundle(dir, { version: VERSION, signingKey: key.priv, components: comps });
      const r = await verifyBundleImages(dir, both);
      expect(r.valid).toBe(false);
      expect(r.problems).toEqual(expect.arrayContaining([expect.stringMatching(/manifest's digest .* is not the attested/), expect.stringMatching(/image migrate is attested but is not a component/)]));
    });

    it('refuses an attestation for another release', async () => {
      const att = await imageFiles(dir, '2.0.0');
      const f = await signImageAttestation(att, fileSigner(key.priv), { baseDir: dir });
      await fs.writeFile(path.join(dir, IMAGE_ATTESTATION_FILE), JSON.stringify(f));
      await buildBundle(dir, { version: VERSION, signingKey: key.priv, components: components(att) });
      expect((await verifyBundleImages(dir, both)).problems).toEqual([expect.stringMatching(/for release 2.0.0, not 2.1.0/)]);
    });

    it('the CLI signs, verifies, requires signed images on request and reports them in verify-site', async () => {
      const out: string[] = [], err: string[] = [];
      const run = async (...args: string[]) => { out.length = 0; err.length = 0; return main(args, (s) => out.push(s), (s) => err.push(s)); };
      const keys = path.join(dir, '..', `${path.basename(dir)}-keys`);
      await fs.mkdir(keys);
      try {
        const k = (n: string) => path.join(keys, n);
        expect(await run('keygen', '--private', k('s.key'), '--public', k('s.pub'))).toBe(0);
        expect(await run('trust', '--keys', k('trusted.json'), '--public', k('s.pub'), '--purposes', 'release,image', '--valid-from', '2020-01-01T00:00:00Z')).toBe(0);
        const att = await imageFiles(dir);
        await fs.writeFile(k('att.json'), JSON.stringify(att));
        await fs.writeFile(k('components.json'), JSON.stringify(components(att)));
        // An unsigned bundle verifies as a bundle, but not with --require-signed-images.
        expect(await run('bundle', 'build', '--dir', dir, '--version', VERSION, '--key', k('s.key'), '--components', k('components.json'))).toBe(0);
        expect(await run('bundle', 'verify', '--dir', dir, '--trusted-keys', k('trusted.json'))).toBe(0);
        expect(await run('bundle', 'verify', '--dir', dir, '--trusted-keys', k('trusted.json'), '--require-signed-images')).toBe(1);
        expect(out.join('\n')).toMatch(/images are unsigned/);
        expect(await run('images', 'verify', '--bundle', dir, '--trusted-keys', k('trusted.json'))).toBe(1);
        expect(out.join('\n')).toMatch(/^UNSIGNED images/);

        expect(await run('images', 'sign', '--in', k('att.json'), '--key', k('s.key'), '--out', path.join(dir, IMAGE_ATTESTATION_FILE), '--base', dir)).toBe(0);
        expect(out.join('\n')).toMatch(/signed image attestation for release 2.1.0: core-api@sha256:1111111111/);
        expect(await run('images', 'verify', '--attestation', path.join(dir, IMAGE_ATTESTATION_FILE), '--trusted-keys', k('trusted.json'), '--base', dir, '--release', VERSION)).toBe(0);
        expect(out.join('\n')).toMatch(/^VALID image attestation for release 2.1.0: 2 images, every file matches/);
        expect(await run('bundle', 'build', '--dir', dir, '--version', VERSION, '--key', k('s.key'), '--components', k('components.json'))).toBe(0);
        expect(await run('bundle', 'verify', '--dir', dir, '--trusted-keys', k('trusted.json'), '--require-signed-images')).toBe(0);
        expect(out.join('\n')).toMatch(/2 images signed with SBOM and provenance/);
        expect(await run('images', 'verify', '--bundle', dir, '--trusted-keys', k('trusted.json'), '--json')).toBe(0);
        expect(JSON.parse(out.join('\n'))).toMatchObject({ valid: true, present: true });

        const site = JSON.parse(await fs.readFile(path.join(__dirname, '..', 'examples', 'site-description.json'), 'utf8'));
        await fs.writeFile(k('site.json'), JSON.stringify(site));
        await run('verify-site', '--site', k('site.json'), '--bundle', dir, '--trusted-keys', k('trusted.json'), '--json');
        const report = JSON.parse(out.join('\n'));
        expect(report.findings).toEqual(expect.arrayContaining([expect.objectContaining({ check: 'signed images', status: 'pass', basis: 'verified' })]));
        // An attested file altered after the bundle was built fails the bundle and is never reported as signed images.
        await fs.appendFile(path.join(dir, 'sbom/core-api.spdx.json'), ' ');
        await run('verify-site', '--site', k('site.json'), '--bundle', dir, '--trusted-keys', k('trusted.json'), '--json');
        const failed = JSON.parse(out.join('\n'));
        expect(failed.findings).toEqual(expect.arrayContaining([expect.objectContaining({ check: 'release bundle', status: 'fail' })]));
        expect(failed.findings.some((x: { check: string }) => x.check === 'signed images')).toBe(false);
        expect(await run('images', 'nonsense')).toBe(2);
      } finally {
        await fs.rm(keys, { recursive: true, force: true });
      }
    });
  });
});
