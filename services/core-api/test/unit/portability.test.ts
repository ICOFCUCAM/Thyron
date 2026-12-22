import { canonicalJson } from '../../src/intelligence/case-export';
import { sha256 } from '../../src/intelligence/evidence-store';
import { loadConfig } from '../../src/config/config';
import { problemFromDatabase } from '../../src/http/pg-errors';
import { buildManifest, countLines, DATA_EXPORT_FORMAT, entryOf, evidenceFile, jsonLines, manifestText, tableFile, verifyDataExport,
  type FileEntry, type ManifestInput, type TableEntry } from '../../src/portability/data-export';

// Milestone M10: tenant data export manifests (C-010; NFR-PO-01..03).
const TENANT = 'a0000000-0000-0000-0000-000000000000';
const EXPORT_ID = 'a0000000-0000-0000-0000-0000000de001';
const EVIDENCE = 'a0000000-0000-0000-0000-0000000e1001';
const ref = (b: Buffer) => `worm://evidence/${TENANT}/${sha256(b)}`;

function fixture() {
  const files: Record<string, Buffer> = {};
  const table = (name: string, rows: string[]): TableEntry => {
    const bytes = jsonLines(rows);
    files[tableFile(name)] = bytes;
    return { table: name, file: tableFile(name), rows: rows.length, ...entryOf(bytes, ref(bytes)), excluded_columns: [] };
  };
  const tables = [table('organisation.tenants', [`{"id": "${TENANT}"}`]), table('content.assets', ['{"id": 1}', '{"id": 2}']), table('analytics.reports', [])];
  const original = Buffer.from('screenshot bytes');
  files[evidenceFile(EVIDENCE)] = original;
  const evidence: FileEntry = { kind: 'evidence', evidence_id: EVIDENCE, evidence_number: 'EV-1', file: evidenceFile(EVIDENCE), ...entryOf(original, ref(original)) };
  const input: ManifestInput = { exportId: EXPORT_ID, tenantId: TENANT, requestedBy: '11111111-0000-0000-0000-0000000000a0', requestedAt: '2026-12-22T10:00:00.000Z',
    producedAt: '2026-12-22T10:05:00.000Z', terminationRelated: true, exitCaseId: 'a0000000-0000-0000-0000-0000000c0e01', tables, files: [evidence],
    exclusions: [{ table: 'accounts.oauth_states', column: null, reason: 'sign-in state' }, { table: 'accounts.authorisations', column: 'token_reference', reason: 'vault' }] };
  return { input, files };
}

describe('data export files', () => {
  it('names files by table and evidence id, and refuses anything else', () => {
    expect(tableFile('content.assets')).toBe('tables/content.assets.jsonl');
    expect(evidenceFile(EVIDENCE)).toBe(`files/evidence/${EVIDENCE}`);
    expect(() => tableFile('../etc.passwd')).toThrow();
    expect(() => tableFile('content.assets; drop')).toThrow();
    expect(() => evidenceFile('../../x')).toThrow();
  });

  it('writes JSON Lines: one row per line, each ending in a newline', () => {
    const b = jsonLines(['{"a": 1}', '{"b": "x"}']);
    expect(b.toString('utf8')).toBe('{"a": 1}\n{"b": "x"}\n');
    expect(countLines(b)).toBe(2);
    expect(jsonLines([]).length).toBe(0);
    expect(() => jsonLines(['{"a":\n1}'])).toThrow('newline');
  });
});

describe('data export manifests', () => {
  it('lists tables and files in name order with their sizes, hashes and row counts', () => {
    const { input } = fixture();
    const m = buildManifest(input);
    expect(m.format).toBe(DATA_EXPORT_FORMAT);
    expect(m.tables.map((t) => t.table)).toEqual(['analytics.reports', 'content.assets', 'organisation.tenants']);
    expect(m.totals).toEqual({ tables: 3, rows: 3, files: 1, bytes: m.tables.reduce((s, t) => s + t.bytes, 0) + m.files[0]!.bytes });
    expect(m.exclusions.map((x) => `${x.table}.${x.column ?? '*'}`)).toEqual(['accounts.authorisations.token_reference', 'accounts.oauth_states.*']);
    expect(m.tables.find((t) => t.table === 'content.assets')).toMatchObject({ rows: 2, file: 'tables/content.assets.jsonl' });
  });

  it('is the same whatever order its parts come in, so its hash is stable', () => {
    const { input } = fixture();
    const a = manifestText(buildManifest(input));
    const b = manifestText(buildManifest({ ...input, tables: [...input.tables].reverse(), exclusions: [...input.exclusions].reverse() }));
    expect(a).toBe(b);
    expect(a).toBe(canonicalJson(JSON.parse(a)));
  });

  it('refuses a table or file listed twice, a misnamed file and a count that is not an integer', () => {
    const { input } = fixture();
    expect(() => buildManifest({ ...input, tables: [...input.tables, input.tables[0]!] })).toThrow('twice');
    expect(() => buildManifest({ ...input, tables: [{ ...input.tables[0]!, file: 'tables/other.jsonl' }] })).toThrow();
    expect(() => buildManifest({ ...input, files: [{ ...input.files[0]!, file: 'files/evidence/x' }] })).toThrow();
    expect(() => buildManifest({ ...input, tables: [{ ...input.tables[0]!, rows: 1.5 }] })).toThrow('integers');
    expect(() => buildManifest({ ...input, tables: [{ ...input.tables[0]!, bytes: -1 }] })).toThrow('integers');
  });
});

describe('verifying a data export', () => {
  it('accepts an intact export', () => {
    const { input, files } = fixture();
    const m = buildManifest(input);
    expect(verifyDataExport(m, sha256(Buffer.from(manifestText(m), 'utf8')), files)).toEqual([]);
  });

  it('finds a changed manifest, a missing, altered or truncated file and a wrong row count', () => {
    const { input, files } = fixture();
    const m = buildManifest(input);
    const hash = sha256(Buffer.from(manifestText(m), 'utf8'));
    expect(verifyDataExport({ ...m, tenant_id: 'b0000000-0000-0000-0000-000000000000' }, hash, files)).toContain('the manifest does not match its hash');
    const { [tableFile('content.assets')]: _gone, ...missing } = files;
    expect(verifyDataExport(m, hash, missing)).toContain('tables/content.assets.jsonl is missing');
    const altered = { ...files, [evidenceFile(EVIDENCE)]: Buffer.from('screenshot bytez') };
    expect(verifyDataExport(m, hash, altered)).toContain(`files/evidence/${EVIDENCE} does not match its hash`);
    const truncated = { ...files, [tableFile('content.assets')]: Buffer.from('{"id": 1}\n') };
    const problems = verifyDataExport(m, hash, truncated);
    expect(problems).toEqual(expect.arrayContaining(['tables/content.assets.jsonl holds 1 rows, not 2', 'tables/content.assets.jsonl does not match its hash']));
  });
});

describe('M10 refusals and settings', () => {
  const raised = (hint: string) => ({ code: '23514', routine: 'exec_stmt_raise', message: 'refused', hint });
  it.each(['commercial.residency_violation', 'commercial.customer_managed_keys_required', 'commercial.standing_access_forbidden', 'commercial.ai_locations_required',
    'compliance.export_format_unsupported', 'compliance.exit_case_invalid'])('%s is about the request (422)', (hint) => {
    expect(problemFromDatabase(raised(hint))).toMatchObject({ status: 422, code: hint });
  });
  it.each(['commercial.invalid_transition', 'commercial.registration_final', 'commercial.environment_limit', 'commercial.deployment_not_active',
    'compliance.export_in_progress', 'compliance.export_confirmed', 'compliance.export_not_delivered'])('%s is about the record\'s state (409)', (hint) => {
    expect(problemFromDatabase(raised(hint))).toMatchObject({ status: 409, code: hint });
  });
  it('has defaults for the export worker', () => {
    const c = loadConfig({ DATABASE_URL: 'postgres://db:5432/thyron', OIDC_ISSUER: 'https://id.test/', OIDC_AUDIENCE: 'thyron-api', OIDC_JWKS_URI: 'https://id.test/jwks' });
    expect(c.DATA_EXPORT_INTERVAL_MS).toBe(60000);
    expect(c.DATA_EXPORT_RUN_ON_REQUEST).toBe(true);
    expect(c.DATA_EXPORT_PAGE_SIZE).toBe(1000);
  });
});
