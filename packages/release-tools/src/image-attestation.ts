import { createHash } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import * as path from 'node:path';
import { canonicalHash, isObject, isTimestamp, tryParseJson } from './canonical';
import type { Signer } from './signer';
import { signPayloadWith, verifySignature, type SignatureEnvelope, type TrustedKeys } from './keys';
import { isValidVersion } from './semver';

/**
 * Signed image attestations (M15: signed images with provenance).
 *
 * A release's container images are identified by their OCI digests. The
 * attestation (`thyron.image-attestation/1`) lists, for each image of a
 * release, its digest, the software bill of materials (SBOM) and the build
 * provenance (an in-toto statement with a SLSA v1 predicate) the release
 * pipeline produced for it, by the SHA-256 of each file, and the OCI archive
 * and cosign signature archive a release bundle carries. THYRON signs it with
 * a key trusted for the purpose `image`, in the same Ed25519 key model as
 * releases and licences, so that a site that never reaches a public
 * transparency log can verify every image offline against the trusted-keys
 * file it already holds.
 *
 * The cluster's admission controller checks a second, cosign-format
 * signature on each image (infra/k8s/components/image-signatures). The
 * attestation names the SHA-256 of the cosign public key(s) the release was
 * signed with (`admission_keys`), so the Ed25519-signed document also
 * vouches for the key the cluster is told to trust.
 */
export const IMAGE_ATTESTATION_FORMAT = 'thyron.image-attestation/1';
export const IMAGE_ATTESTATION_FILE_FORMAT = 'thyron.image-attestation-file/1';
/** The signed attestation's file name inside a release bundle. */
export const IMAGE_ATTESTATION_FILE = 'thyron-images.json';
export const SLSA_PROVENANCE_V1 = 'https://slsa.dev/provenance/v1';
export const IN_TOTO_STATEMENT_V1 = 'https://in-toto.io/Statement/v1';
const SBOM_FORMATS = ['spdx-json', 'cyclonedx-json'] as const;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const SHA = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const NAME = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const REFERENCE = /^[a-z0-9.-]+(:[0-9]{1,5})?(\/[a-z0-9._-]+)+$/;
const BASE_IMAGE = /^[a-z0-9.:/_-]+(:[A-Za-z0-9._-]+)?@sha256:[0-9a-f]{64}$/;

export interface AttestedFile { path: string; sha256: string; size?: number }

export interface AttestedImage {
  /** Short name, the last path segment of `image`: core-api, migrate, web, hybrid-link. */
  name: string;
  /** The image reference as the manifests name it, without tag or digest. */
  image: string;
  /** OCI digest of the image (its manifest or index), as pushed. */
  digest: string;
  /** The OCI archive in a release bundle (oci-archive), whose index.json names `digest`. */
  archive?: AttestedFile;
  sbom: AttestedFile & { format: (typeof SBOM_FORMATS)[number] };
  provenance: AttestedFile & { predicate_type: typeof SLSA_PROVENANCE_V1 };
  /** The cosign signature of the image (tag sha256-<hex>.sig), as an OCI archive, for the site registry. */
  signature_archive?: AttestedFile;
  /** The cosign-signed SBOM and provenance attestations (tag sha256-<hex>.att), as an OCI archive, for the site registry. */
  attestations_archive?: AttestedFile;
  /** Base images, each pinned by digest (name:tag@sha256:...). */
  base_images: string[];
}

export interface ImageAttestation {
  format: typeof IMAGE_ATTESTATION_FORMAT;
  product: 'THYRON';
  release: string;
  created_at: string;
  source: { repository: string; commit: string; ref?: string };
  builder: { id: string; run?: string };
  /** SHA-256 of each cosign public key (PEM, as distributed) the images were signed with for admission control. */
  admission_keys: { kind: 'cosign'; public_key_sha256: string; comment?: string }[];
  images: AttestedImage[];
}

export interface ImageAttestationFile {
  format: typeof IMAGE_ATTESTATION_FILE_FORMAT;
  attestation: ImageAttestation;
  signature: SignatureEnvelope;
}

function badPath(p: unknown): string | null {
  if (typeof p !== 'string' || p === '' || p.startsWith('/') || p.includes('\\') || p.includes('\0')) return 'must be a relative POSIX path';
  if (p.split('/').some((s) => s === '' || s === '.' || s === '..')) return 'must not contain empty, . or .. segments';
  return null;
}

function checkFile(f: unknown, at: string, p: string[], hashed: boolean) {
  if (!isObject(f)) { p.push(`${at} must be { path, sha256 }`); return; }
  const bad = badPath(f.path);
  if (bad) p.push(`${at}.path ${bad}`);
  if (hashed && (typeof f.sha256 !== 'string' || !SHA.test(f.sha256))) p.push(`${at}.sha256 must be a SHA-256 hex digest`);
  if (f.size !== undefined && (typeof f.size !== 'number' || !Number.isSafeInteger(f.size) || f.size < 0)) p.push(`${at}.size must be a whole number of bytes`);
}

/** Structural checks. With `hashed` false the file hashes may still be missing (they are filled in at signing). */
export function checkImageAttestation(input: unknown, hashed = true): string[] {
  if (!isObject(input)) return ['the image attestation is not a JSON object'];
  const a = input;
  const p: string[] = [];
  if (a.format !== IMAGE_ATTESTATION_FORMAT) p.push(`the image attestation format must be ${IMAGE_ATTESTATION_FORMAT}`);
  if (a.product !== 'THYRON') p.push('the image attestation is not for THYRON');
  if (typeof a.release !== 'string' || !isValidVersion(a.release)) p.push('release must be a semantic version');
  if (!isTimestamp(a.created_at)) p.push('created_at must be a UTC timestamp');
  if (!isObject(a.source) || typeof a.source.repository !== 'string' || !a.source.repository.trim()) p.push('source.repository is required');
  else if (typeof a.source.commit !== 'string' || !COMMIT.test(a.source.commit)) p.push('source.commit must be a full 40-character commit id');
  if (!isObject(a.builder) || typeof a.builder.id !== 'string' || !a.builder.id.trim()) p.push('builder.id is required (the release workflow that built the images)');
  if (!Array.isArray(a.admission_keys)) p.push('admission_keys must be a list (empty when no cosign signature was made)');
  else a.admission_keys.forEach((k: unknown, i: number) => {
    if (!isObject(k) || k.kind !== 'cosign' || typeof k.public_key_sha256 !== 'string' || !SHA.test(k.public_key_sha256))
      p.push(`admission_keys[${i}] must be { kind: "cosign", public_key_sha256 }`);
  });
  if (!Array.isArray(a.images) || a.images.length === 0) return [...p, 'images must be a non-empty list'];
  const names = new Set<string>();
  a.images.forEach((img: unknown, i: number) => {
    const at = isObject(img) && typeof img.name === 'string' ? `image ${img.name}` : `images[${i}]`;
    if (!isObject(img)) { p.push(`${at} is not an object`); return; }
    if (typeof img.name !== 'string' || !NAME.test(img.name)) p.push(`${at}: name must be a short image name`);
    else if (names.has(img.name)) p.push(`${at} is listed twice`);
    else names.add(img.name);
    if (typeof img.image !== 'string' || !REFERENCE.test(img.image)) p.push(`${at}: image must be a reference without tag or digest`);
    else if (typeof img.name === 'string' && img.image.split('/').pop() !== img.name) p.push(`${at}: name must be the last segment of ${img.image}`);
    if (typeof img.digest !== 'string' || !DIGEST.test(img.digest)) p.push(`${at}: digest must be sha256:<64 hex>`);
    checkFile(img.sbom, `${at}.sbom`, p, hashed);
    if (isObject(img.sbom) && !SBOM_FORMATS.includes(img.sbom.format as never)) p.push(`${at}.sbom.format must be ${SBOM_FORMATS.join(' or ')}`);
    checkFile(img.provenance, `${at}.provenance`, p, hashed);
    if (isObject(img.provenance) && img.provenance.predicate_type !== SLSA_PROVENANCE_V1) p.push(`${at}.provenance.predicate_type must be ${SLSA_PROVENANCE_V1}`);
    if (img.archive !== undefined) checkFile(img.archive, `${at}.archive`, p, hashed);
    if (img.signature_archive !== undefined) checkFile(img.signature_archive, `${at}.signature_archive`, p, hashed);
    if (img.attestations_archive !== undefined) checkFile(img.attestations_archive, `${at}.attestations_archive`, p, hashed);
    if (!Array.isArray(img.base_images) || !img.base_images.every((b: unknown) => typeof b === 'string' && BASE_IMAGE.test(b)))
      p.push(`${at}: base_images must list every base image pinned by digest (name:tag@sha256:...)`);
  });
  return p;
}

async function hashFile(file: string): Promise<{ size: number; sha256: string }> {
  const h = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(file)) {
    h.update(chunk as Buffer);
    size += (chunk as Buffer).length;
  }
  return { size, sha256: h.digest('hex') };
}

/**
 * Reads index.json from an OCI image layout archive (a tar file, as written by
 * `skopeo copy ... oci-archive:` or `docker buildx build --output type=oci`)
 * and returns the digests it names. Only tar headers are read; the layers are skipped.
 */
export async function ociArchiveDigests(file: string): Promise<string[]> {
  const fh = await fs.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const header = Buffer.alloc(512);
    let pos = 0;
    let longName: string | null = null;
    while (pos + 512 <= size) {
      await fh.read(header, 0, 512, pos);
      if (header.every((b) => b === 0)) break;
      const field = (from: number, len: number) => header.subarray(from, from + len).toString('utf8').replace(/\0.*$/s, '');
      const len = parseInt(field(124, 12).trim() || '0', 8);
      if (!Number.isSafeInteger(len) || len < 0) throw new Error('not a tar archive (bad entry size)');
      const type = String.fromCharCode(header[156]!);
      const magic = field(257, 6);
      let name = longName ?? ((magic.startsWith('ustar') && field(345, 155) ? `${field(345, 155)}/` : '') + field(0, 100));
      longName = null;
      const dataAt = pos + 512;
      pos = dataAt + Math.ceil(len / 512) * 512;
      if (type === 'L') {
        const b = Buffer.alloc(len);
        await fh.read(b, 0, len, dataAt);
        longName = b.toString('utf8').replace(/\0.*$/s, '');
        continue;
      }
      name = name.replace(/^\.\//, '');
      if ((type === '0' || type === '\0') && name === 'index.json') {
        if (len > 1 << 20) throw new Error('index.json is too large');
        const b = Buffer.alloc(len);
        await fh.read(b, 0, len, dataAt);
        const idx = tryParseJson(b.toString('utf8'));
        if (!isObject(idx) || !Array.isArray(idx.manifests)) throw new Error('index.json is not an OCI image index');
        return idx.manifests.filter((m: unknown) => isObject(m) && typeof m.digest === 'string').map((m) => (m as { digest: string }).digest);
      }
    }
    throw new Error('the archive holds no index.json (not an OCI image layout)');
  } finally {
    await fh.close();
  }
}

/**
 * Checks the files an attestation names against a directory (a release bundle,
 * or the release pipeline's output): each exists with its SHA-256; the
 * provenance is an in-toto statement whose subject is the image's digest; the
 * SBOM is SPDX or CycloneDX JSON; the OCI archive names the image's digest.
 */
export async function checkImageFiles(att: ImageAttestation, baseDir: string): Promise<string[]> {
  const p: string[] = [];
  const read = async (f: AttestedFile, at: string): Promise<Buffer | null> => {
    const full = path.join(baseDir, f.path);
    try {
      const st = await fs.lstat(full);
      if (!st.isFile()) { p.push(`${at} ${f.path} is not a regular file`); return null; }
      const got = await hashFile(full);
      if (got.sha256 !== f.sha256 || (f.size !== undefined && got.size !== f.size)) { p.push(`${at} ${f.path} differs from the attestation (size or SHA-256)`); return null; }
      return st.size <= 64 << 20 ? await fs.readFile(full) : Buffer.alloc(0);
    } catch {
      p.push(`${at} ${f.path} is missing`);
      return null;
    }
  };
  for (const img of att.images) {
    const at = `image ${img.name}`;
    const prov = await read(img.provenance, `${at}: provenance`);
    if (prov) {
      const st = tryParseJson(prov.toString('utf8'));
      const hex = img.digest.slice('sha256:'.length);
      if (!isObject(st) || st._type !== IN_TOTO_STATEMENT_V1) p.push(`${at}: the provenance is not an in-toto statement (${IN_TOTO_STATEMENT_V1})`);
      else {
        if (st.predicateType !== SLSA_PROVENANCE_V1) p.push(`${at}: the provenance predicate is not SLSA provenance v1`);
        const subjects = Array.isArray(st.subject) ? st.subject : [];
        if (!subjects.some((s: unknown) => isObject(s) && isObject(s.digest) && s.digest.sha256 === hex))
          p.push(`${at}: the provenance does not name the image digest ${img.digest} as its subject`);
      }
    }
    const sbom = await read(img.sbom, `${at}: SBOM`);
    if (sbom) {
      const doc = tryParseJson(sbom.toString('utf8'));
      const ok = img.sbom.format === 'spdx-json'
        ? isObject(doc) && typeof doc.spdxVersion === 'string' && doc.spdxVersion.startsWith('SPDX-')
        : isObject(doc) && doc.bomFormat === 'CycloneDX';
      if (!ok) p.push(`${at}: the SBOM is not ${img.sbom.format}`);
    }
    if (img.archive) {
      if (await read(img.archive, `${at}: archive`)) {
        try {
          const digests = await ociArchiveDigests(path.join(baseDir, img.archive.path));
          if (!digests.includes(img.digest)) p.push(`${at}: the OCI archive ${img.archive.path} holds ${digests.join(', ') || 'no image'}, not ${img.digest}`);
        } catch (e) {
          p.push(`${at}: the OCI archive ${img.archive.path} cannot be read: ${(e as Error).message}`);
        }
      }
    }
    if (img.signature_archive) await read(img.signature_archive, `${at}: signature archive`);
    if (img.attestations_archive) await read(img.attestations_archive, `${at}: attestations archive`);
  }
  return p;
}

/** Fills in the SHA-256 and size of every file the attestation names, from baseDir. */
export async function describeImageFiles(att: ImageAttestation, baseDir: string): Promise<ImageAttestation> {
  const out = JSON.parse(JSON.stringify(att)) as ImageAttestation;
  for (const img of out.images) {
    for (const f of [img.sbom, img.provenance, img.archive, img.signature_archive, img.attestations_archive]) {
      if (!f) continue;
      const bad = badPath(f.path);
      if (bad) throw new Error(`image ${img.name}: ${f.path} ${bad}`);
      Object.assign(f, await hashFile(path.join(baseDir, f.path)).catch(() => { throw new Error(`image ${img.name}: ${f.path} cannot be read`); }));
    }
  }
  return out;
}

/**
 * Signs an attestation with a key trusted for `image`. With `baseDir`, the file
 * hashes are taken from it and every file is checked first. Throws when the
 * attestation breaks the rules (it is THYRON's own signing step).
 */
export async function signImageAttestation(input: ImageAttestation, signer: Signer, opts: { baseDir?: string; signedAt?: Date } = {}): Promise<ImageAttestationFile> {
  const shape = checkImageAttestation(input, false);
  if (shape.length) throw new Error(`the image attestation cannot be signed: ${shape.join('; ')}`);
  const att = opts.baseDir ? await describeImageFiles(input, opts.baseDir) : input;
  const problems = checkImageAttestation(att, true);
  if (opts.baseDir) problems.push(...await checkImageFiles(att, opts.baseDir));
  if (problems.length) throw new Error(`the image attestation cannot be signed: ${problems.join('; ')}`);
  return { format: IMAGE_ATTESTATION_FILE_FORMAT, attestation: att, signature: await signPayloadWith(canonicalHash(att), 'image', signer, opts.signedAt) };
}

export interface ImageAttestationCheck {
  valid: boolean;
  problems: string[];
  attestation?: ImageAttestation;
  keyId?: string;
  signedAt?: string;
  filesChecked?: boolean;
}

/** Verifies a signed image attestation offline; with baseDir, also the files it names. Never throws. */
export async function verifyImageAttestation(file: unknown, opts: { trustedKeys: TrustedKeys; baseDir?: string; release?: string }): Promise<ImageAttestationCheck> {
  try {
    const f = typeof file === 'string' ? tryParseJson(file) : file;
    if (!isObject(f)) return { valid: false, problems: ['the image attestation file is not a JSON object'] };
    if (f.format !== IMAGE_ATTESTATION_FILE_FORMAT) return { valid: false, problems: [`the image attestation file format must be ${IMAGE_ATTESTATION_FILE_FORMAT}`] };
    const problems = checkImageAttestation(f.attestation, true);
    if (problems.length) return { valid: false, problems };
    const att = f.attestation as unknown as ImageAttestation;
    const sig = verifySignature(f.signature, canonicalHash(att), 'image', opts.trustedKeys);
    problems.push(...sig.problems);
    if (opts.release !== undefined && att.release !== opts.release) problems.push(`the image attestation is for release ${att.release}, not ${opts.release}`);
    if (opts.baseDir) problems.push(...await checkImageFiles(att, opts.baseDir));
    return { valid: problems.length === 0, problems, attestation: att, keyId: sig.keyId, signedAt: sig.signedAt, filesChecked: !!opts.baseDir };
  } catch (e) {
    return { valid: false, problems: [`the image attestation could not be checked: ${(e as Error).message}`] };
  }
}

export interface BundleImagesCheck {
  /** Whether the bundle carries an image attestation at all. */
  present: boolean;
  valid: boolean;
  problems: string[];
  images?: { name: string; digest: string }[];
  keyId?: string;
}

/**
 * The images of a release bundle: the bundle's signed attestation
 * (thyron-images.json) must cover every image component of the manifest with
 * the same digest and archive, and every file it names must match. Call it
 * after verifyBundle, which proves the manifest itself. Never throws.
 */
export async function verifyBundleImages(dir: string, trusted: TrustedKeys): Promise<BundleImagesCheck> {
  let manifest: unknown;
  try {
    manifest = tryParseJson(await fs.readFile(path.join(dir, 'thyron-release.json'), 'utf8'));
  } catch {
    return { present: false, valid: false, problems: ['thyron-release.json is missing'] };
  }
  const m = isObject(manifest) ? manifest : {};
  const components = (Array.isArray(m.components) ? m.components : []).filter((c: unknown) => isObject(c) && c.kind === 'image') as
    { name: string; image?: string; image_digest?: string; files?: string[] }[];
  let text: string;
  try {
    text = await fs.readFile(path.join(dir, IMAGE_ATTESTATION_FILE), 'utf8');
  } catch {
    return { present: false, valid: false, problems: [`the bundle has no signed image attestation (${IMAGE_ATTESTATION_FILE}): its images are unsigned`] };
  }
  const r = await verifyImageAttestation(text, { trustedKeys: trusted, baseDir: dir, release: typeof m.version === 'string' ? m.version : undefined });
  const problems = [...r.problems];
  if (r.attestation) {
    const byName = new Map(r.attestation.images.map((i) => [i.name, i]));
    for (const c of components) {
      const img = byName.get(String(c.image ?? '').split('/').pop() ?? '');
      if (!img) { problems.push(`image component ${c.name} is not in the image attestation (unsigned image)`); continue; }
      byName.delete(img.name);
      if (c.image_digest !== img.digest) problems.push(`image component ${c.name}: the manifest's digest ${String(c.image_digest)} is not the attested ${img.digest}`);
      if (c.image !== img.image) problems.push(`image component ${c.name}: the manifest names ${String(c.image)}, the attestation ${img.image}`);
      if (!img.archive) problems.push(`image ${img.name}: the attestation names no OCI archive in the bundle`);
      else if (!(c.files ?? []).includes(img.archive.path)) problems.push(`image component ${c.name} does not hold the attested archive ${img.archive.path}`);
    }
    for (const extra of byName.keys()) problems.push(`image ${extra} is attested but is not a component of the bundle`);
  }
  return { present: true, valid: problems.length === 0, problems, keyId: r.keyId,
    images: r.attestation?.images.map((i) => ({ name: i.name, digest: i.digest })) };
}
