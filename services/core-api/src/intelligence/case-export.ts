import { sha256 } from './evidence-store';

/**
 * Court exports (specification 19 §6 step 6; I-016; ADR-0033). A package is
 * a manifest and the evidence files. The manifest names every item with its
 * hash and its full custody log; its own hash is the SHA-256 of its canonical
 * JSON (keys sorted, no spaces, UTF-8). Anyone can check a package without
 * THYRON: packages/contracts/tools/verify_case_export.py needs only Python.
 */
export const EXPORT_FORMAT = 'thyron.case-export/1';

/** JSON with object keys sorted at every level and no whitespace. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') {
    if (typeof v === 'number' && !Number.isSafeInteger(v)) throw new Error('a manifest holds integers only');
    return JSON.stringify(v ?? null);
  }
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}

export const manifestHash = (manifest: unknown) => sha256(Buffer.from(canonicalJson(manifest), 'utf8'));

export interface CustodyRow {
  seq: number; action: string; actor_id: string; from_custodian: string | null; to_custodian: string | null;
  observed_sha256: string; reason: string; occurred_at: string; prev_hash: string; row_hash: string;
}

/**
 * The database's custody row hash (intelligence.custody_row_hash, 0006):
 * SHA-256 of the fields joined by `|`, absent values left out, the time in
 * UTC as YYYY-MM-DDTHH:MI:SS.microseconds.
 */
export function custodyRowHash(tenantId: string, evidenceId: string, r: Omit<CustodyRow, 'row_hash'>): string {
  const parts = [tenantId, evidenceId, String(r.seq), r.action, r.actor_id, r.from_custodian, r.to_custodian, r.observed_sha256, r.reason, r.occurred_at, r.prev_hash];
  return sha256(Buffer.from(parts.filter((x): x is string => x !== null && x !== undefined).join('|'), 'utf8'));
}

/** The first broken sequence number of a custody log, or null when it is intact. */
export function firstBrokenSeq(tenantId: string, evidenceId: string, rows: CustodyRow[]): number | null {
  let prev = '0'.repeat(64);
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.seq !== i + 1 || r.prev_hash !== prev || custodyRowHash(tenantId, evidenceId, r) !== r.row_hash) return i + 1;
    prev = r.row_hash;
  }
  return null;
}

export interface ExportPackage {
  format: string;
  manifest: Record<string, unknown> & { items: { evidence_id: string; sha256: string; file: string; custody: CustodyRow[] }[]; tenant_id: string };
  manifest_sha256: string;
  files: Record<string, string>;
}

/** Checks a package as a court would: the manifest hash, each file's hash and each custody chain. Returns the problems found. */
export function verifyPackage(p: ExportPackage): string[] {
  const problems: string[] = [];
  if (p.format !== EXPORT_FORMAT) problems.push(`unknown format ${p.format}`);
  if (manifestHash(p.manifest) !== p.manifest_sha256) problems.push('the manifest does not match its hash');
  for (const it of p.manifest.items) {
    const b64 = p.files[it.file];
    if (b64 === undefined) problems.push(`${it.file} is missing`);
    else if (sha256(Buffer.from(b64, 'base64')) !== it.sha256) problems.push(`${it.file} does not match its hash`);
    const broken = firstBrokenSeq(p.manifest.tenant_id, it.evidence_id, it.custody);
    if (broken !== null) problems.push(`the custody chain of ${it.evidence_id} breaks at ${broken}`);
  }
  return problems;
}
