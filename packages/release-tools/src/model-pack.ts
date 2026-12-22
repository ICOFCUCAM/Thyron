import { createHash } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import * as path from 'node:path';
import { canonicalHash, isObject, isTimestamp, tryParseJson } from './canonical';
import { signPayloadWith, verifySignature, type SignatureEnvelope, type TrustedKeys } from './keys';
import type { Signer } from './signer';

/**
 * Model pack manifests (spec 10 §6.4 "a self-hosted model pack"; M14). A
 * sovereign site runs its AI on an inference server inside the country
 * (core-api AI_PROVIDER=self_hosted). The model pack manifest says which
 * model that is: its name as the deployment configures it (AI_MODEL), its
 * version, the digest of every weights file, its licence, the evaluation it
 * passed and who approved it. The manifest is signed (purpose `model_pack`),
 * so the site can verify offline that the weights it serves are the ones that
 * were evaluated and approved.
 *
 * THYRON names no model: a manifest is written for whichever model the
 * customer and THYRON approve, and its name is an opaque string.
 */
export const MODEL_PACK_FORMAT = 'thyron.model-pack/1';
export const MODEL_PACK_FILE_FORMAT = 'thyron.model-pack-file/1';

export interface ModelPackFile { path: string; size: number; sha256: string }

export interface ModelPack {
  format: typeof MODEL_PACK_FORMAT;
  model: {
    /** Exactly the AI_MODEL value the deployment sets (opaque; same character rules). */
    name: string;
    /** The model's own version or revision, as its publisher states it. */
    version: string;
    publisher?: string;
  };
  weights: {
    /** sha256: of the canonical JSON of `files`, so one value names the whole set. */
    digest: string;
    files: ModelPackFile[];
  };
  licence: {
    /** An SPDX identifier or the licence's name. */
    name: string;
    /** Where the licence text is kept (a file in the pack, or a reference). */
    text_reference: string;
    /** Restrictions that matter to the deployment (field of use, user thresholds, attribution). */
    restrictions?: string[];
    reviewed_by: string;
  };
  evaluation: {
    /** The evaluation record: a document or report reference kept by the approver. */
    record: string;
    performed_by: string;
    performed_at: string;
    /** Every suite the model was run against, with its result. */
    suites: { name: string; result: string; passed: boolean }[];
    passed: boolean;
  };
  /** Who approved the model for use; at least one person, with role and time. */
  approved_by: { name: string; role: string; approved_at: string }[];
  /** Sizing the model was evaluated with (informative). */
  serving?: { runtime?: string; accelerator_memory_gib?: number; context_tokens?: number; quantisation?: string };
  created_at: string;
}

export interface ModelPackFileDoc {
  format: typeof MODEL_PACK_FILE_FORMAT;
  pack: ModelPack;
  signature: SignatureEnvelope;
}

/** The AI_MODEL rule of core-api (services/core-api/src/config/config.ts). */
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const text = (v: unknown, min = 1): v is string => typeof v === 'string' && v.trim().length >= min;
const byPath = (a: { path: string }, b: { path: string }) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path));

function badPath(p: string): string | null {
  if (p === '' || p.startsWith('/') || p.includes('\\') || p.includes('\0')) return 'must be a relative POSIX path';
  if (p.split('/').some((s) => s === '' || s === '.' || s === '..')) return 'must not contain empty, . or .. segments';
  return null;
}

/** The digest of a list of weights files: sha256 of its canonical JSON. */
export const weightsDigest = (files: ModelPackFile[]) => `sha256:${canonicalHash(files)}`;

/** Structural checks of a model pack manifest. Returns the problems found. */
export function checkModelPack(input: unknown): string[] {
  if (!isObject(input)) return ['the model pack is not a JSON object'];
  const m = input;
  const p: string[] = [];
  if (m.format !== MODEL_PACK_FORMAT) p.push(`the model pack format must be ${MODEL_PACK_FORMAT}`);
  if (!isObject(m.model)) p.push('model is required');
  else {
    if (typeof m.model.name !== 'string' || !MODEL_NAME.test(m.model.name)) p.push('model.name must be the configured model name (letters, digits and . _ : / @ + -, no spaces)');
    if (!text(m.model.version)) p.push('model.version is required');
    if (m.model.publisher !== undefined && !text(m.model.publisher)) p.push('model.publisher must be text');
  }
  if (!isObject(m.weights) || !Array.isArray(m.weights.files)) p.push('weights.files must list the weights files');
  else {
    const files = m.weights.files as unknown[];
    if (files.length === 0) p.push('weights.files must list at least one file');
    const seen = new Set<string>();
    files.forEach((f, i) => {
      if (!isObject(f) || typeof f.path !== 'string') { p.push(`weights file ${i + 1} has no path`); return; }
      const bad = badPath(f.path);
      if (bad) p.push(`weights file ${f.path} ${bad}`);
      if (seen.has(f.path)) p.push(`weights file ${f.path} is listed twice`);
      seen.add(f.path);
      if (typeof f.size !== 'number' || !Number.isSafeInteger(f.size) || f.size < 0) p.push(`weights file ${f.path}: size must be a whole number of bytes`);
      if (typeof f.sha256 !== 'string' || !SHA256.test(f.sha256)) p.push(`weights file ${f.path}: sha256 must be a SHA-256 hex digest`);
    });
    const list = files as ModelPackFile[];
    if (list.every((f) => isObject(f) && typeof f.path === 'string') && list.some((f, i) => i > 0 && byPath(list[i - 1]!, f) >= 0))
      p.push('weights.files are not in path order');
    if (typeof m.weights.digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(m.weights.digest)) p.push('weights.digest must be sha256:<64 hex>');
    else if (!p.some((x) => x.startsWith('weights')) && m.weights.digest !== weightsDigest(list)) p.push('weights.digest is not the digest of weights.files');
  }
  if (!isObject(m.licence)) p.push('licence is required');
  else {
    for (const k of ['name', 'text_reference', 'reviewed_by'] as const) if (!text(m.licence[k])) p.push(`licence.${k} is required`);
    if (m.licence.restrictions !== undefined && !(Array.isArray(m.licence.restrictions) && m.licence.restrictions.every((x) => text(x)))) p.push('licence.restrictions must be a list of text');
  }
  if (!isObject(m.evaluation)) p.push('evaluation is required');
  else {
    const e = m.evaluation;
    if (!text(e.record, 3)) p.push('evaluation.record must name the evaluation record');
    if (!text(e.performed_by)) p.push('evaluation.performed_by is required');
    if (!isTimestamp(e.performed_at)) p.push('evaluation.performed_at must be a UTC timestamp');
    if (!Array.isArray(e.suites) || e.suites.length === 0) p.push('evaluation.suites must list at least one suite');
    else (e.suites as unknown[]).forEach((s, i) => {
      if (!isObject(s) || !text(s.name) || !text(s.result) || typeof s.passed !== 'boolean') p.push(`evaluation.suites[${i}] must be { name, result, passed }`);
    });
    if (typeof e.passed !== 'boolean') p.push('evaluation.passed must be true or false');
    else if (e.passed && Array.isArray(e.suites) && (e.suites as { passed?: unknown }[]).some((s) => isObject(s) && s.passed === false))
      p.push('evaluation.passed is true but a suite failed');
  }
  if (!Array.isArray(m.approved_by) || m.approved_by.length === 0) p.push('approved_by must name at least one approver');
  else (m.approved_by as unknown[]).forEach((a, i) => {
    if (!isObject(a) || !text(a.name) || !text(a.role) || !isTimestamp(a.approved_at)) p.push(`approved_by[${i}] must be { name, role, approved_at }`);
  });
  if (m.serving !== undefined) {
    const s = m.serving;
    if (!isObject(s)) p.push('serving must be an object');
    else for (const k of ['accelerator_memory_gib', 'context_tokens'] as const) {
      if (s[k] !== undefined && (typeof s[k] !== 'number' || !Number.isSafeInteger(s[k]) || (s[k] as number) < 1)) p.push(`serving.${k} must be a whole number`);
    }
  }
  if (!isTimestamp(m.created_at)) p.push('created_at must be a UTC timestamp');
  return p;
}

async function hashFile(file: string): Promise<{ size: number; sha256: string }> {
  const h = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(file)) { h.update(chunk as Buffer); size += (chunk as Buffer).length; }
  return { size, sha256: h.digest('hex') };
}

async function walk(root: string, rel = ''): Promise<{ files: string[]; others: string[] }> {
  const out = { files: [] as string[], others: [] as string[] };
  for (const e of await fs.readdir(path.join(root, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) { const s = await walk(root, r); out.files.push(...s.files); out.others.push(...s.others); }
    else if (e.isFile()) out.files.push(r);
    else out.others.push(r);
  }
  return out;
}

/** Lists and hashes every regular file under a weights directory, in path order. Throws on links or other non-regular files. */
export async function describeWeights(dir: string): Promise<{ digest: string; files: ModelPackFile[] }> {
  const w = await walk(dir);
  if (w.others.length) throw new Error(`the weights directory holds regular files only; found ${w.others.join(', ')}`);
  const files: ModelPackFile[] = [];
  for (const f of w.files) files.push({ path: f, ...(await hashFile(path.join(dir, f))) });
  files.sort(byPath);
  return { digest: weightsDigest(files), files };
}

/** Signs a model pack. Throws when it breaks the rules or its evaluation did not pass (signing is an approval step). */
export async function signModelPack(pack: ModelPack, signer: Signer, signedAt: Date = new Date()): Promise<ModelPackFileDoc> {
  const problems = checkModelPack(pack);
  if (problems.length) throw new Error(`the model pack cannot be signed: ${problems.join('; ')}`);
  if (!pack.evaluation.passed) throw new Error('the model pack cannot be signed: its evaluation did not pass');
  return { format: MODEL_PACK_FILE_FORMAT, pack, signature: await signPayloadWith(canonicalHash(pack), 'model_pack', signer, signedAt) };
}

export interface ModelPackCheck {
  valid: boolean;
  problems: string[];
  pack?: ModelPack;
  keyId?: string;
  signedAt?: string;
  /** Set when a weights directory was checked. */
  weightsChecked?: boolean;
}

export interface ModelPackCheckOptions {
  trustedKeys: TrustedKeys;
  /** The weights directory the inference server loads: every file must match, none may be added. */
  weightsDir?: string;
  /** The AI_MODEL the deployment is configured with: it must be the pack's model name. */
  configuredModel?: string;
  at?: Date;
}

/** Verifies a signed model pack offline, and optionally the weights on disk. Never throws. */
export async function verifyModelPack(file: unknown, opts: ModelPackCheckOptions): Promise<ModelPackCheck> {
  try {
    const f = typeof file === 'string' ? tryParseJson(file) : file;
    if (!isObject(f)) return { valid: false, problems: ['the model pack file is not a JSON object'] };
    if (f.format !== MODEL_PACK_FILE_FORMAT) return { valid: false, problems: [`the model pack file format must be ${MODEL_PACK_FILE_FORMAT}`] };
    const problems = checkModelPack(f.pack);
    if (problems.length) return { valid: false, problems };
    const pack = f.pack as unknown as ModelPack;
    const sig = verifySignature(f.signature, canonicalHash(pack), 'model_pack', opts.trustedKeys);
    problems.push(...sig.problems);
    const at = opts.at ?? new Date();
    if (sig.signedAt && Date.parse(sig.signedAt) > at.getTime()) problems.push(`the model pack is signed in the future (${sig.signedAt})`);
    if (!pack.evaluation.passed) problems.push('the model pack records an evaluation that did not pass');
    if (opts.configuredModel !== undefined && opts.configuredModel !== pack.model.name)
      problems.push(`the deployment is configured for model ${opts.configuredModel}, but the pack is for ${pack.model.name}`);
    let weightsChecked = false;
    if (opts.weightsDir !== undefined) {
      weightsChecked = true;
      let w: { files: string[]; others: string[] };
      try { w = await walk(opts.weightsDir); } catch (e) { return { valid: false, problems: [...problems, `cannot read the weights directory: ${(e as Error).message}`], keyId: sig.keyId }; }
      for (const o of w.others) problems.push(`${o} is not a regular file`);
      const present = new Set(w.files);
      for (const x of pack.weights.files) {
        if (!present.has(x.path)) { problems.push(`weights file ${x.path} is missing`); continue; }
        present.delete(x.path);
        const got = await hashFile(path.join(opts.weightsDir, x.path));
        if (got.size !== x.size || got.sha256 !== x.sha256) problems.push(`weights file ${x.path} differs from the pack (size or SHA-256)`);
      }
      for (const extra of [...present].sort()) problems.push(`${extra} is in the weights directory but not in the pack (added file)`);
    }
    return { valid: problems.length === 0, problems, pack, keyId: sig.keyId, signedAt: sig.signedAt, weightsChecked };
  } catch (e) {
    return { valid: false, problems: [`the model pack could not be checked: ${(e as Error).message}`] };
  }
}
