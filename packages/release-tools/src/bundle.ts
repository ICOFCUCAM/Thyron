import { createHash, type KeyObject } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import * as path from 'node:path';
import { canonicalHash, canonicalJson, isObject, isTimestamp, parseCanonical, tryParseJson } from './canonical';
import { fileSigner, type Signer } from './signer';
import { signPayloadWith, verifySignature, type SignatureEnvelope, type TrustedKeys } from './keys';
import { isValidVersion } from './semver';

/**
 * Signed release bundles for offline or controlled-transfer delivery
 * (spec 10 §6.3 "Runs disconnected"). A bundle is a directory: the payload
 * files, the manifest `thyron-release.json` (canonical JSON listing every
 * file with its size and SHA-256) and the detached signature
 * `thyron-release.sig.json`. Verification refuses any added, missing or
 * altered file, an untrusted or wrong key, and a changed manifest.
 */

export const MANIFEST_FORMAT = 'thyron.release-manifest/1';
export const MANIFEST_FILE = 'thyron-release.json';
export const SIGNATURE_FILE = 'thyron-release.sig.json';
const RESERVED = new Set([MANIFEST_FILE, SIGNATURE_FILE]);

export interface BundleFile { path: string; size: number; sha256: string }

/** A component the bundle delivers: a container image archive, a chart, the migrations, and so on. */
export interface BundleComponent {
  name: string;
  version: string;
  kind: 'image' | 'chart' | 'migrations' | 'documentation' | 'other';
  /** Image reference, for kind image, e.g. registry.example/thyron/core-api. */
  image?: string;
  /** OCI digest of the image (sha256:...), recorded as built; not recomputed here. */
  image_digest?: string;
  /** Files of the bundle that hold the component. */
  files: string[];
}

export interface ReleaseManifest {
  format: typeof MANIFEST_FORMAT;
  product: 'THYRON';
  version: string;
  created_at: string;
  components: BundleComponent[];
  files: BundleFile[];
}

const COMPONENT_KINDS = ['image', 'chart', 'migrations', 'documentation', 'other'];

/** Byte-wise ordering, so the order is the same on every platform and locale. */
const byPath = (a: { path: string }, b: { path: string }) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path));

function badPath(p: string): string | null {
  if (p === '' || p.startsWith('/') || p.includes('\\') || p.includes('\0')) return 'must be a relative POSIX path';
  if (p.split('/').some((s) => s === '' || s === '.' || s === '..')) return 'must not contain empty, . or .. segments';
  return null;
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

interface Walked { files: string[]; others: string[] }

/** Lists regular files under root (relative POSIX paths); anything else (links, devices) is reported. */
async function walk(root: string, rel = ''): Promise<Walked> {
  const out: Walked = { files: [], others: [] };
  const entries = await fs.readdir(path.join(root, rel), { withFileTypes: true });
  for (const e of entries) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      const sub = await walk(root, r);
      out.files.push(...sub.files);
      out.others.push(...sub.others);
    } else if (e.isFile()) out.files.push(r);
    else out.others.push(r);
  }
  return out;
}

export interface BuildOptions {
  version: string;
  components?: BundleComponent[];
  createdAt?: Date;
  /** A Signer (HSM or key service); or, in development, a private key. */
  signer?: Signer;
  signingKey?: KeyObject;
  signedAt?: Date;
}

/** Writes the manifest and signature into dir and returns them. Throws on unusable input (it is the vendor's build step). */
export async function buildBundle(dir: string, opts: BuildOptions): Promise<{ manifest: ReleaseManifest; signature: SignatureEnvelope }> {
  if (!isValidVersion(opts.version)) throw new Error(`release version ${opts.version} is not a semantic version`);
  const listed = await walk(dir);
  if (listed.others.length) throw new Error(`a bundle holds regular files only; found ${listed.others.join(', ')}`);
  const files: BundleFile[] = [];
  for (const p of listed.files.filter((f) => !RESERVED.has(f))) {
    const bad = badPath(p);
    if (bad) throw new Error(`file ${p} ${bad}`);
    files.push({ path: p, ...(await hashFile(path.join(dir, p))) });
  }
  files.sort(byPath);
  const components = (opts.components ?? []).map((c) => ({ ...c, files: [...c.files].sort() }));
  const manifest: ReleaseManifest = {
    format: MANIFEST_FORMAT, product: 'THYRON', version: opts.version,
    created_at: (opts.createdAt ?? new Date()).toISOString(), components, files,
  };
  const problems = checkManifestShape(manifest);
  if (problems.length) throw new Error(problems.join('; '));
  const signer = opts.signer ?? (opts.signingKey ? fileSigner(opts.signingKey) : undefined);
  if (!signer) throw new Error('a bundle needs a signer');
  const signature = await signPayloadWith(canonicalHash(manifest), 'release', signer, opts.signedAt);
  await fs.writeFile(path.join(dir, MANIFEST_FILE), canonicalJson(manifest) + '\n');
  await fs.writeFile(path.join(dir, SIGNATURE_FILE), JSON.stringify(signature, null, 2) + '\n');
  return { manifest, signature };
}

/** Structural checks of a manifest. Returns the problems found. */
export function checkManifestShape(m: unknown): string[] {
  const p: string[] = [];
  if (!isObject(m)) return ['the manifest is not a JSON object'];
  if (m.format !== MANIFEST_FORMAT) p.push(`the manifest format must be ${MANIFEST_FORMAT}`);
  if (m.product !== 'THYRON') p.push('the manifest is not for THYRON');
  if (typeof m.version !== 'string' || !isValidVersion(m.version)) p.push('the manifest version is not a semantic version');
  if (!isTimestamp(m.created_at)) p.push('the manifest created_at is not a UTC timestamp');
  if (!Array.isArray(m.files)) return [...p, 'the manifest has no files list'];
  const seen = new Set<string>();
  m.files.forEach((f, i) => {
    if (!isObject(f) || typeof f.path !== 'string') { p.push(`manifest file entry ${i + 1} has no path`); return; }
    const bad = badPath(f.path);
    if (bad) p.push(`manifest path ${f.path} ${bad}`);
    if (RESERVED.has(f.path)) p.push(`manifest lists the reserved file ${f.path}`);
    if (seen.has(f.path)) p.push(`manifest lists ${f.path} twice`);
    seen.add(f.path);
    if (typeof f.size !== 'number' || !Number.isSafeInteger(f.size) || f.size < 0) p.push(`manifest size of ${f.path} is not a whole number of bytes`);
    if (typeof f.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(f.sha256)) p.push(`manifest hash of ${f.path} is not a SHA-256 hex digest`);
  });
  const entries = m.files as unknown[];
  if (entries.every((f) => isObject(f) && typeof f.path === 'string')) {
    const list = entries as BundleFile[];
    if (list.some((f, i) => i > 0 && byPath(list[i - 1]!, f) >= 0)) p.push('the manifest files are not in path order');
  }
  if (!Array.isArray(m.components)) return [...p, 'the manifest has no components list'];
  const names = new Set<string>();
  m.components.forEach((c, i) => {
    const at = isObject(c) && typeof c.name === 'string' ? `component ${c.name}` : `component ${i + 1}`;
    if (!isObject(c) || typeof c.name !== 'string' || c.name === '') { p.push(`${at} has no name`); return; }
    if (names.has(c.name)) p.push(`${at} is listed twice`);
    names.add(c.name);
    if (typeof c.version !== 'string' || c.version === '') p.push(`${at} has no version`);
    if (!COMPONENT_KINDS.includes(c.kind as string)) p.push(`${at} kind must be one of ${COMPONENT_KINDS.join(', ')}`);
    if (c.image_digest !== undefined && (typeof c.image_digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(c.image_digest))) p.push(`${at} image_digest must be sha256:<64 hex>`);
    if (c.kind === 'image' && typeof c.image !== 'string') p.push(`${at} is an image but names no image reference`);
    if (!Array.isArray(c.files) || !c.files.every((f) => typeof f === 'string')) { p.push(`${at} files must be a list of paths`); return; }
    for (const f of c.files as string[]) if (!seen.has(f)) p.push(`${at} refers to ${f}, which the manifest does not list`);
  });
  return p;
}

export interface BundleVerification {
  valid: boolean;
  problems: string[];
  version?: string;
  keyId?: string;
  signedAt?: string;
  files?: number;
  components?: { name: string; version: string; kind: string }[];
}

/** Verifies a bundle directory against the trusted keys. Never throws. */
export async function verifyBundle(dir: string, trusted: TrustedKeys): Promise<BundleVerification> {
  const problems: string[] = [];
  let manifestText: string, sigText: string;
  try {
    manifestText = await fs.readFile(path.join(dir, MANIFEST_FILE), 'utf8');
  } catch {
    return { valid: false, problems: [`${MANIFEST_FILE} is missing`] };
  }
  try {
    sigText = await fs.readFile(path.join(dir, SIGNATURE_FILE), 'utf8');
  } catch {
    return { valid: false, problems: [`${SIGNATURE_FILE} is missing`] };
  }
  const parsed = parseCanonical(manifestText);
  if ('error' in parsed) return { valid: false, problems: [`the manifest is ${parsed.error}`] };
  const manifest = parsed.value;
  const sig = verifySignature(tryParseJson(sigText), canonicalHash(manifest), 'release', trusted);
  problems.push(...sig.problems);
  const shape = checkManifestShape(manifest);
  problems.push(...shape);
  if (shape.length) return { valid: false, problems, keyId: sig.keyId };
  const m = manifest as unknown as ReleaseManifest;

  let listed: Walked;
  try {
    listed = await walk(dir);
  } catch (e) {
    return { valid: false, problems: [...problems, `cannot read the bundle directory: ${(e as Error).message}`] };
  }
  for (const o of listed.others) problems.push(`${o} is not a regular file`);
  const present = new Set(listed.files.filter((f) => !RESERVED.has(f)));
  for (const f of m.files) {
    if (!present.has(f.path)) { problems.push(`${f.path} is missing`); continue; }
    present.delete(f.path);
    try {
      const got = await hashFile(path.join(dir, f.path));
      if (got.size !== f.size || got.sha256 !== f.sha256) problems.push(`${f.path} has been altered (size or SHA-256 differs from the manifest)`);
    } catch (e) {
      problems.push(`${f.path} cannot be read: ${(e as Error).message}`);
    }
  }
  for (const extra of [...present].sort()) problems.push(`${extra} is not in the manifest (added file)`);
  return {
    valid: problems.length === 0, problems, version: m.version, keyId: sig.keyId, signedAt: sig.signedAt, files: m.files.length,
    components: m.components.map((c) => ({ name: c.name, version: c.version, kind: c.kind })),
  };
}
