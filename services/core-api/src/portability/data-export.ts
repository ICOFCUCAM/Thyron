import { canonicalJson } from '../intelligence/case-export';
import { sha256 } from '../intelligence/evidence-store';

/**
 * Tenant data exports (specification 22 §9; NFR-PO-01..04; C-010). An
 * export is a set of files in open formats and a manifest:
 *   - `tables/<schema>.<table>.jsonl`: every row the tenant has in the table,
 *     one JSON object per line, in key order, credential columns left out;
 *   - `files/evidence/<evidence id>`: the original bytes of each evidence
 *     item still held (its custody log is in `intelligence.custody_events`);
 *   - the manifest: each file with its SHA-256, size and (for tables) row
 *     count, what was left out and why, and the legal holds in force. Its
 *     hash is the SHA-256 of its canonical JSON (keys sorted, no spaces,
 *     UTF-8), as for court exports, so anyone can check an export without
 *     THYRON.
 */
export const DATA_EXPORT_FORMAT = 'thyron.data-export/1';
export const HASHING_NOTE = 'Each file\'s sha256 is the SHA-256 of its exact bytes. The manifest\'s hash is the SHA-256 of its canonical JSON: '
  + 'object keys sorted at every level, no whitespace, UTF-8.';

const TABLE = /^[a-z_]+\.[a-z][a-z0-9_]*$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const tableFile = (table: string) => {
  if (!TABLE.test(table)) throw new Error(`not a table name: ${table}`);
  return `tables/${table}.jsonl`;
};
export const evidenceFile = (evidenceId: string) => {
  if (!UUID.test(evidenceId)) throw new Error('not an evidence id');
  return `files/evidence/${evidenceId}`;
};

/** JSON Lines: one row per line, each line ending in a newline. */
export function jsonLines(rows: string[]): Buffer {
  for (const r of rows) if (r.includes('\n')) throw new Error('a JSON Lines row holds no raw newline');
  return Buffer.from(rows.map((r) => `${r}\n`).join(''), 'utf8');
}
export const countLines = (b: Buffer) => { let n = 0; for (const x of b) if (x === 0x0a) n++; return n; };

export interface TableEntry { table: string; file: string; rows: number; bytes: number; sha256: string; ref: string; excluded_columns: string[] }
export interface FileEntry { kind: 'evidence'; evidence_id: string; evidence_number: string; file: string; bytes: number; sha256: string; ref: string }
export interface Exclusion { table: string; column: string | null; reason: string }
export interface SkippedFile { evidence_id: string; reason: string }
export interface HoldEntry { id: string; scope: unknown; reason: string; placed_at: string }

export interface DataExportManifest {
  format: string; export_id: string; tenant_id: string; requested_by: string; requested_at: string; produced_at: string;
  termination_related: boolean; exit_case_id: string | null;
  tables: TableEntry[]; files: FileEntry[]; exclusions: Exclusion[]; skipped_files: SkippedFile[]; legal_holds: HoldEntry[];
  totals: { tables: number; rows: number; files: number; bytes: number };
  hashing: string;
}

export interface ManifestInput {
  exportId: string; tenantId: string; requestedBy: string; requestedAt: string; producedAt: string; terminationRelated: boolean; exitCaseId: string | null;
  tables: TableEntry[]; files: FileEntry[]; exclusions: Exclusion[]; skippedFiles?: SkippedFile[]; legalHolds?: HoldEntry[];
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The entry of one file: its name, size, hash and where the write-once store keeps it. */
export function entryOf(bytes: Buffer, ref: string) {
  return { bytes: bytes.length, sha256: sha256(bytes), ref };
}

/**
 * Builds the manifest (in a stable order: tables and files by name) and
 * checks it: no name twice, every file named as the format says, and every
 * number a non-negative integer (the canonical form holds integers only).
 */
export function buildManifest(i: ManifestInput): DataExportManifest {
  const tables = [...i.tables].sort((a, b) => byText(a.table, b.table));
  const files = [...i.files].sort((a, b) => byText(a.file, b.file));
  const names = new Set<string>();
  for (const t of tables) {
    if (t.file !== tableFile(t.table)) throw new Error(`${t.table} is not in ${tableFile(t.table)}`);
    if (names.has(t.file)) throw new Error(`${t.table} is listed twice`);
    names.add(t.file);
  }
  for (const f of files) {
    if (f.file !== evidenceFile(f.evidence_id)) throw new Error(`evidence ${f.evidence_id} is not in ${evidenceFile(f.evidence_id)}`);
    if (names.has(f.file)) throw new Error(`evidence ${f.evidence_id} is listed twice`);
    names.add(f.file);
  }
  for (const n of [...tables.flatMap((t) => [t.rows, t.bytes]), ...files.map((f) => f.bytes)]) {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error('sizes and counts are non-negative integers');
  }
  const manifest: DataExportManifest = {
    format: DATA_EXPORT_FORMAT, export_id: i.exportId, tenant_id: i.tenantId, requested_by: i.requestedBy, requested_at: i.requestedAt, produced_at: i.producedAt,
    termination_related: i.terminationRelated, exit_case_id: i.exitCaseId, tables, files,
    exclusions: [...i.exclusions].sort((a, b) => byText(`${a.table}.${a.column ?? ''}`, `${b.table}.${b.column ?? ''}`)),
    skipped_files: i.skippedFiles ?? [], legal_holds: i.legalHolds ?? [],
    totals: { tables: tables.length, rows: tables.reduce((s, t) => s + t.rows, 0), files: files.length,
      bytes: tables.reduce((s, t) => s + t.bytes, 0) + files.reduce((s, f) => s + f.bytes, 0) },
    hashing: HASHING_NOTE,
  };
  return manifest;
}

/** The manifest as stored and hashed: its canonical JSON. */
export const manifestText = (m: DataExportManifest) => canonicalJson(m);

/**
 * Checks an export as its recipient would: the manifest against its hash,
 * and each file against its size, hash and (for tables) row count. Returns
 * the problems found; none means the export is intact.
 */
export function verifyDataExport(manifest: DataExportManifest, manifestSha256: string, files: Record<string, Buffer | undefined>): string[] {
  const problems: string[] = [];
  if (manifest.format !== DATA_EXPORT_FORMAT) problems.push(`unknown format ${manifest.format}`);
  if (sha256(Buffer.from(canonicalJson(manifest), 'utf8')) !== manifestSha256) problems.push('the manifest does not match its hash');
  const check = (name: string, bytes: number, hash: string, rows?: number) => {
    const b = files[name];
    if (b === undefined) { problems.push(`${name} is missing`); return; }
    if (b.length !== bytes) problems.push(`${name} is ${b.length} bytes, not ${bytes}`);
    if (sha256(b) !== hash) problems.push(`${name} does not match its hash`);
    if (rows !== undefined && countLines(b) !== rows) problems.push(`${name} holds ${countLines(b)} rows, not ${rows}`);
  };
  for (const t of manifest.tables) check(t.file, t.bytes, t.sha256, t.rows);
  for (const f of manifest.files) check(f.file, f.bytes, f.sha256);
  return problems;
}
