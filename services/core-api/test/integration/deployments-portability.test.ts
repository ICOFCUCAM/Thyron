import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { canonicalJson } from '../../src/intelligence/case-export';
import { FilesystemEvidenceStore, sha256 } from '../../src/intelligence/evidence-store';
import { verifyDataExport, type DataExportManifest } from '../../src/portability/data-export';
import { DataExportRunner } from '../../src/portability/export.runner';
import { startHarness, T_A, T_B, W_A2, type Harness } from './harness';

// Milestone M10: deployment registrations (C-009) and tenant data export
// on termination and for portability (C-010; NFR-PO-01..04; NFR-DRS-01..03).
let h: Harness;
let store: string;
const OFFICER = '11111111-0000-0000-0000-0000000010b1';
const OWNER_B = '22222222-0000-0000-0000-0000000010b0';
const LICENCE_A = 'a0000000-0000-0000-0000-0000000e0001';
const PLATFORM = 'f1000000-0000-0000-0000-0000000d1001';
const CASE = 'a0000000-0000-0000-0000-0000001010ca';
const EVIDENCE = 'a0000000-0000-0000-0000-0000001010e1';
const SECRET_REF = 'vault://tenants/a/linkedin-it-secret';
const ORIGINAL = Buffer.from('original screenshot bytes of evidence EV-IT-1');

beforeAll(async () => {
  store = mkdtempSync(join(tmpdir(), 'thyron-m10-'));
  h = await startHarness({ staff: true, worker: true, env: { DATA_EXPORT_RUN_ON_REQUEST: 'false', MONITORING_RUN_ON_REQUEST: 'false', EVIDENCE_STORE_DIR: store,
    DATA_EXPORT_PAGE_SIZE: '10' } });
  const stored = await new FilesystemEvidenceStore(store).put(T_A, ORIGINAL);
  await h.admin.query(`
    INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
      ('99999999-0000-0000-0000-000000000031', 'staff|commercial', 'Commercial', 'human', 'commercial_admin', 'active');
    INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
      ('${OFFICER}', 'idp|officer-m10', 'officer-m10@a.test', 'Officer A'), ('${OWNER_B}', 'idp|owner-m10b', 'owner-m10@b.test', 'Owner B');
    INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
      ('${T_A}', '${OFFICER}', NULL, 'compliance_officer'), ('${T_B}', '${OWNER_B}', NULL, 'tenant_owner');
    INSERT INTO global.product_versions (id, version, channel) VALUES ('f1000000-0000-0000-0000-000000000001', '10.0.0', 'stable');
    UPDATE global.product_versions SET released_at = now() WHERE id = 'f1000000-0000-0000-0000-000000000001';
    INSERT INTO global.deployments (id, code, deployment_mode, region, product_version_id) VALUES
      ('${PLATFORM}', 'test-dedicated-1', 'dedicated_cloud', 'test-region', 'f1000000-0000-0000-0000-000000000001');
    -- Credential material of tenant A that an export must never contain.
    INSERT INTO accounts.authorisations (tenant_id, workspace_id, account_id, token_reference, scopes)
      VALUES ('${T_A}', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-00000000ac01', '${SECRET_REF}', '{publish}');
    INSERT INTO identity.invitations (tenant_id, email, role_code, invited_by, token_sha256)
      VALUES ('${T_A}', 'new-m10@a.test', 'auditor', '11111111-0000-0000-0000-0000000000a0', '${'ab'.repeat(32)}');
    BEGIN;
    SELECT set_config('app.tenant_id', '${T_A}', true), set_config('app.workspace_id', '${W_A2}', true), set_config('app.scope', 'tenant', true);
    INSERT INTO intelligence.cases (id, tenant_id, workspace_id, case_number, case_type, title, lead_investigator)
      VALUES ('${CASE}', '${T_A}', '${W_A2}', 'C-M10', 'disinformation', 'Flood rumours', '11111111-0000-0000-0000-000000000003');
    INSERT INTO intelligence.evidence_items (id, tenant_id, workspace_id, case_id, evidence_number, description, storage_ref, sha256, size_bytes,
                                             acquired_at, acquired_by, acquisition_method)
      VALUES ('${EVIDENCE}', '${T_A}', '${W_A2}', '${CASE}', 'EV-IT-1', 'Screenshot', '${stored.ref}', '${stored.sha256}', ${stored.size}, now(),
              '11111111-0000-0000-0000-000000000004', 'platform export');
    COMMIT;`);
});
afterAll(async () => {
  await h?.close();
  rmSync(store, { recursive: true, force: true });
});

const http = () => request(h.app.getHttpServer());
const as = (t: string) => ({ Authorization: `Bearer ${t}` });
const owner = () => h.token('idp|owner-a');
const ownerB = () => h.token('idp|owner-m10b');
const officer = () => h.token('idp|officer-m10');
const commercial = () => h.staffToken('staff|commercial');
const events = async (type: string) => (await h.admin.query('SELECT tenant_id, actor_type, payload FROM events.outbox WHERE event_type = $1 ORDER BY occurred_at, id', [type])).rows;
const audit = async (action: string) => (await h.admin.query('SELECT tenant_id, actor_type, actor_id, details FROM compliance.audit_events WHERE action = $1 ORDER BY id', [action])).rows;
const runner = () => h.app.get(DataExportRunner);

// ==================================================================== C-009
describe('deployment registrations (C-009)', () => {
  const body = { licence_id: LICENCE_A, deployment_model: 'vendor_operated', technical_mode: 'dedicated_cloud', global_deployment_id: PLATFORM,
    data_storage_locations: ['test-region'], processing_locations: ['test-region'], backup_locations: ['test-region-2'], access_locations: ['TL'],
    reason: 'Dedicated environment under the national contract' };
  let id: string;

  it('only THYRON commercial administration registers; customers and other staff cannot', async () => {
    await http().post('/api/v1/global/deployment-registrations').set(as(await owner())).send(body).expect(401);
    expect((await http().post('/api/v1/global/deployment-registrations').set(as(await h.staffToken('staff|operator'))).send(body).expect(403)).body.code)
      .toBe('auth.role_required');
  });

  it('every location list is required and is a list of region codes', async () => {
    const { backup_locations: _b, ...noBackup } = body;
    await http().post('/api/v1/global/deployment-registrations').set(as(await commercial())).send(noBackup).expect(400);
    await http().post('/api/v1/global/deployment-registrations').set(as(await commercial())).send({ ...body, access_locations: [] }).expect(400);
    await http().post('/api/v1/global/deployment-registrations').set(as(await commercial())).send({ ...body, data_storage_locations: ['a b'] }).expect(400);
  });

  it('refuses AI processing outside the country\'s AI regions, and standing access to a customer-operated deployment', async () => {
    const ai = await http().post('/api/v1/global/deployment-registrations').set(as(await commercial())).send({ ...body, ai_processing_locations: ['elsewhere'] }).expect(422);
    expect(ai.body.code).toBe('commercial.residency_violation');
    const access = await http().post('/api/v1/global/deployment-registrations').set(as(await commercial()))
      .send({ ...body, deployment_model: 'customer_operated', technical_mode: 'private', global_deployment_id: undefined, vendor_access: 'standing' }).expect(422);
    expect(access.body.code).toBe('commercial.standing_access_forbidden');
    const keys = await http().post('/api/v1/global/deployment-registrations').set(as(await commercial()))
      .send({ ...body, technical_mode: 'shared_cloud', global_deployment_id: undefined, customer_managed_keys: true }).expect(422);
    expect(keys.body.code).toBe('commercial.customer_keys_unavailable');
  });

  it('registers a planned deployment, audited and announced', async () => {
    const r = await http().post('/api/v1/global/deployment-registrations').set(as(await commercial())).send(body).expect(201);
    id = r.body.data.id;
    expect(r.headers.location).toBe(`/api/v1/global/deployment-registrations/${id}`);
    expect(r.body.data).toMatchObject({ tenant_id: T_A, status: 'planned', registered_by: '99999999-0000-0000-0000-000000000031', vendor_access: 'just_in_time',
      backup_locations: ['test-region-2'], ai_processing_locations: [] });
    const [ev] = await events('deployment.registered');
    expect(ev).toMatchObject({ tenant_id: null, payload: { deployment_registration_id: id, tenant_id: T_A, commercial_model: 'vendor_operated',
      technical_mode: 'dedicated_cloud', region: 'test-region' } });
    expect((await audit('commercial.deployment.registered'))[0]).toMatchObject({ tenant_id: null, actor_id: '99999999-0000-0000-0000-000000000031',
      details: { reason: body.reason, tenant_id: T_A } });
  });

  it('moves through its lifecycle with reasons; goes live only on an active platform deployment and with its AI locations', async () => {
    const path = `/api/v1/global/deployment-registrations/${id}`;
    await http().patch(path).set(as(await commercial())).send({ status: 'provisioning' }).expect(400);
    expect((await http().patch(path).set(as(await commercial())).send({ status: 'active', reason: 'Skipping provisioning' }).expect(409)).body.code)
      .toBe('commercial.invalid_transition');
    await http().patch(path).set(as(await commercial())).send({ status: 'provisioning', reason: 'Cluster handed over' }).expect(200);
    expect((await http().patch(path).set(as(await commercial())).send({ status: 'active', reason: 'Acceptance passed' }).expect(409)).body.code)
      .toBe('commercial.deployment_not_active');
    await h.admin.query(`UPDATE global.deployments SET status = 'active' WHERE id = '${PLATFORM}'`);
    expect((await http().patch(path).set(as(await commercial())).send({ status: 'active', reason: 'Acceptance passed' }).expect(422)).body.code)
      .toBe('commercial.ai_locations_required');
    const live = await http().patch(path).set(as(await commercial())).send({ status: 'active', ai_processing_locations: ['test-region'], reason: 'Acceptance passed' }).expect(200);
    expect(live.body.data).toMatchObject({ status: 'active', ai_processing_locations: ['test-region'] });
    expect(live.body.data.activated_at).not.toBeNull();
    const changed = (await events('deployment.status_changed')).map((e) => e.payload);
    expect(changed).toEqual([expect.objectContaining({ deployment_registration_id: id, from: 'planned', to: 'provisioning', reason: 'Cluster handed over' }),
      expect.objectContaining({ from: 'provisioning', to: 'active', changed_fields: ['ai_processing_locations'] })]);
  });

  it('a change of location is logged with the value it replaced; nothing changes without a change', async () => {
    const path = `/api/v1/global/deployment-registrations/${id}`;
    await http().patch(path).set(as(await commercial())).send({ backup_locations: ['test-region', 'test-region-2'], reason: 'Second backup site' }).expect(200);
    const [ev] = await events('deployment.changed');
    expect(ev.payload).toMatchObject({ deployment_registration_id: id, changed_fields: ['backup_locations'], previous: { backup_locations: ['test-region-2'] } });
    await http().patch(path).set(as(await commercial())).send({ backup_locations: ['test-region', 'test-region-2'], reason: 'Nothing new' }).expect(200);
    expect(await events('deployment.changed')).toHaveLength(1);
    const log = await http().get(`${path}/changes`).set(as(await commercial())).expect(200);
    expect(log.body.data.map((c: { change_type: string; reason: string }) => `${c.change_type}: ${c.reason}`)).toEqual([
      'registered: Dedicated environment under the national contract', 'status_changed: Cluster handed over', 'status_changed: Acceptance passed',
      'changed: Second backup site']);
    expect((await http().delete(path).set(as(await commercial()))).status).toBe(404);
    expect((await h.admin.query('SELECT count(*)::int AS n FROM commercial.deployment_registrations')).rows[0].n).toBe(1);
  });

  it('the customer reads its own registrations and their log, read only; another customer sees none', async () => {
    const mine = await http().get('/api/v1/commercial/deployment-registrations').set(as(await owner())).expect(200);
    expect(mine.body.data.map((r: { id: string }) => r.id)).toEqual([id]);
    const log = await http().get(`/api/v1/commercial/deployment-registrations/${id}/changes`).set(as(await officer())).expect(200);
    expect(log.body.data).toHaveLength(4);
    expect((await http().get('/api/v1/commercial/deployment-registrations').set(as(await ownerB())).expect(200)).body.data).toEqual([]);
    await http().get(`/api/v1/commercial/deployment-registrations/${id}/changes`).set(as(await ownerB())).expect(404);
  });
});

// ==================================================================== C-010
describe('data export (C-010)', () => {
  let exportA: string;
  let exportB: string;
  const files = async (token: string, id: string, m: DataExportManifest) => {
    const out: Record<string, Buffer> = {};
    for (const f of [...m.tables, ...m.files]) {
      const r = await http().get(`/api/v1/compliance/data-exports/${id}/file`).query({ name: f.file }).set(as(token)).expect(200);
      out[f.file] = Buffer.from(r.body.data.content_base64, 'base64');
      expect(r.body.data.sha256).toBe(f.sha256);
    }
    return out;
  };

  it('only the tenant owner requests an export, with an Idempotency-Key', async () => {
    expect((await http().post('/api/v1/compliance/data-exports').set(as(await officer())).set('Idempotency-Key', 'export-officer-1').send({}).expect(403)).body.code)
      .toBe('auth.role_required');
    await http().post('/api/v1/compliance/data-exports').set(as(await owner())).send({}).expect(400);
  });

  it('in open formats, and on termination only with the open exit case', async () => {
    expect((await http().post('/api/v1/compliance/data-exports').set(as(await owner())).set('Idempotency-Key', 'export-sql-1').send({ format: 'sql_dump' })
      .expect(422)).body.code).toBe('compliance.export_format_unsupported');
    expect((await http().post('/api/v1/compliance/data-exports').set(as(await owner())).set('Idempotency-Key', 'export-exit-0').send({ termination_related: true })
      .expect(422)).body.code).toBe('compliance.exit_case_invalid');
  });

  it('queues the export, due within 30 days; a retry returns it; one export at a time', async () => {
    const r = await http().post('/api/v1/compliance/data-exports').set(as(await owner())).set('Idempotency-Key', 'export-a-0001').send({}).expect(202);
    exportA = r.body.data.id;
    expect(r.body.data).toMatchObject({ status: 'requested', requested_by: '11111111-0000-0000-0000-0000000000a0', termination_related: false, format: 'jsonl+files' });
    expect(new Date(r.body.data.due_at).getTime() - new Date(r.body.data.requested_at).getTime()).toBe(30 * 86_400_000);
    expect((await http().post('/api/v1/compliance/data-exports').set(as(await owner())).set('Idempotency-Key', 'export-a-0001').send({}).expect(202)).body.data.id).toBe(exportA);
    expect((await http().post('/api/v1/compliance/data-exports').set(as(await owner())).set('Idempotency-Key', 'export-a-0001').send({ termination_related: true })
      .expect(409)).body.code).toBe('request.idempotency_conflict');
    expect((await http().post('/api/v1/compliance/data-exports').set(as(await owner())).set('Idempotency-Key', 'export-a-0002').send({}).expect(409)).body.code)
      .toBe('compliance.export_in_progress');
    expect((await events('compliance.data_export.requested')).map((e) => e.tenant_id)).toEqual([T_A]);
    exportB = (await http().post('/api/v1/compliance/data-exports').set(as(await ownerB())).set('Idempotency-Key', 'export-b-0001').send({}).expect(202)).body.data.id;
    await http().get(`/api/v1/compliance/data-exports/${exportA}/file`).query({ name: 'tables/content.assets.jsonl' }).set(as(await owner())).expect(409);
  });

  it('the worker delivers each export with a manifest the database checked', async () => {
    const out = await runner().drain();
    expect(out.map((o) => [o.tenantId, o.status])).toEqual([[T_A, 'delivered'], [T_B, 'delivered']]);
    const r = await http().get(`/api/v1/compliance/data-exports/${exportA}`).set(as(await owner())).expect(200);
    const x = r.body.data;
    expect(x).toMatchObject({ status: 'delivered', manifest_sha256: sha256(Buffer.from(canonicalJson(x.manifest), 'utf8')), file_count: 1 });
    const tables = (await h.admin.query('SELECT count(*)::int AS n FROM compliance.export_tables()')).rows[0].n;
    expect(x.table_count).toBe(tables);
    expect(x.manifest.tables).toHaveLength(tables);
    expect(x.manifest.files).toEqual([expect.objectContaining({ kind: 'evidence', evidence_id: EVIDENCE, sha256: sha256(ORIGINAL), bytes: ORIGINAL.length })]);
    expect(x.manifest.exclusions).toEqual(expect.arrayContaining([expect.objectContaining({ table: 'accounts.authorisations', column: 'token_reference' })]));
    // A compliance officer follows the export's status but does not download the customer's data.
    await http().get(`/api/v1/compliance/data-exports/${exportA}`).set(as(await officer())).expect(200);
    await http().get(`/api/v1/compliance/data-exports/${exportA}/file`).query({ name: 'tables/content.assets.jsonl' }).set(as(await officer())).expect(403);
    await http().get(`/api/v1/compliance/data-exports/${exportA}`).set(as(await ownerB())).expect(404);
  });

  it('holds all of the tenant\'s data, files intact, and nothing of another tenant or any credential', async () => {
    const a = (await http().get(`/api/v1/compliance/data-exports/${exportA}`).set(as(await owner())).expect(200)).body.data;
    const filesA = await files(await owner(), exportA, a.manifest);
    expect(verifyDataExport(a.manifest, a.manifest_sha256, filesA)).toEqual([]);
    const textA = Object.values(filesA).map((b) => b.toString('utf8')).join('\n');
    expect(textA).not.toContain(T_B);
    expect(textA).not.toContain(SECRET_REF);
    expect(textA).not.toContain('ab'.repeat(32));
    expect(textA).not.toContain('vault://');
    expect(filesA[`files/evidence/${EVIDENCE}`]!.equals(ORIGINAL)).toBe(true);
    const assets = (await h.admin.query('SELECT count(*)::int AS n FROM content.assets WHERE tenant_id = $1', [T_A])).rows[0].n;
    expect(a.manifest.tables.find((t: { table: string }) => t.table === 'content.assets').rows).toBe(assets);
    const auth = filesA['tables/accounts.authorisations.jsonl']!.toString('utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(auth).toEqual([expect.objectContaining({ scopes: ['publish'] })]);
    expect(auth[0]).not.toHaveProperty('token_reference');

    const b = (await http().get(`/api/v1/compliance/data-exports/${exportB}`).set(as(await ownerB())).expect(200)).body.data;
    const filesB = await files(await ownerB(), exportB, b.manifest);
    expect(verifyDataExport(b.manifest, b.manifest_sha256, filesB)).toEqual([]);
    const textB = Object.values(filesB).map((x) => x.toString('utf8')).join('\n');
    expect(textB).not.toContain(T_A);
    expect(b.manifest.files).toEqual([]);
    // Tenant B's owner cannot read tenant A's files by name.
    await http().get(`/api/v1/compliance/data-exports/${exportA}/file`).query({ name: 'tables/content.assets.jsonl' }).set(as(await ownerB())).expect(404);
  });

  it('the delivery is audited and announced; the evidence copy is a custody event', async () => {
    const delivered = await events('compliance.data_export.delivered');
    expect(delivered.map((e) => [e.tenant_id, e.actor_type])).toEqual([[T_A, 'service'], [T_B, 'service']]);
    expect(delivered[0].payload).toMatchObject({ export_id: exportA, file_count: 1, termination_related: false });
    expect((await audit('compliance.data_export.delivered')).map((a) => [a.tenant_id, a.actor_type])).toEqual([[T_A, 'service'], [T_B, 'service']]);
    const custody = (await h.admin.query(`SELECT action, actor_id, reason FROM intelligence.custody_events WHERE evidence_id = $1 ORDER BY seq DESC LIMIT 1`, [EVIDENCE])).rows[0];
    expect(custody).toMatchObject({ action: 'exported', actor_id: '11111111-0000-0000-0000-0000000000a0', reason: `Data export ${exportA}` });
    expect((await audit('compliance.data_export.downloaded')).length).toBeGreaterThan(10);
  });

  it('the owner confirms receipt once', async () => {
    await http().post(`/api/v1/compliance/data-exports/${exportA}/confirmation`).set(as(await officer())).expect(403);
    const r = await http().post(`/api/v1/compliance/data-exports/${exportA}/confirmation`).set(as(await owner())).expect(200);
    expect(r.body.data).toMatchObject({ confirmed_by: '11111111-0000-0000-0000-0000000000a0', deletion_due_at: null });
    expect((await http().post(`/api/v1/compliance/data-exports/${exportA}/confirmation`).set(as(await owner())).expect(409)).body.code).toBe('compliance.export_confirmed');
    expect(await events('compliance.data_export.confirmed')).toHaveLength(1);
  });

  it('on termination: bound to the exit case; confirming receipt starts the 30-day deletion period', async () => {
    const exitCase = (await http().post('/api/v1/compliance/cases').set(as(await officer()))
      .send({ case_type: 'exit', subject_ref: 'Termination notice 2026-12', description: 'The customer ends the contract' }).expect(201)).body.data.id;
    const r = await http().post('/api/v1/compliance/data-exports').set(as(await owner())).set('Idempotency-Key', 'export-exit-1')
      .send({ termination_related: true, exit_case_id: exitCase }).expect(202);
    expect(r.body.data).toMatchObject({ termination_related: true, exit_case_id: exitCase });
    expect((await runner().drain()).map((o) => o.status)).toEqual(['delivered']);
    const c = await http().post(`/api/v1/compliance/data-exports/${r.body.data.id}/confirmation`).set(as(await owner())).expect(200);
    expect(new Date(c.body.data.deletion_due_at).getTime() - new Date(c.body.data.confirmed_at).getTime()).toBe(30 * 86_400_000);
    expect((await events('compliance.data_export.delivered')).at(-1)!.payload).toMatchObject({ termination_related: true, exit_case_id: exitCase });
  });

  it('fails, and says why, when an evidence original no longer matches its hash', async () => {
    const file = join(store, T_A, sha256(ORIGINAL));
    chmodSync(file, 0o600);
    writeFileSync(file, 'tampered');
    const id = (await http().post('/api/v1/compliance/data-exports').set(as(await owner())).set('Idempotency-Key', 'export-a-0003').send({}).expect(202)).body.data.id;
    const [out] = await runner().drain();
    expect(out).toMatchObject({ exportId: id, status: 'failed' });
    const x = (await http().get(`/api/v1/compliance/data-exports/${id}`).set(as(await owner())).expect(200)).body.data;
    expect(x).toMatchObject({ status: 'failed', manifest_sha256: null });
    expect(x.failure_reason).toContain('EV-IT-1');
    expect((await events('compliance.data_export.failed')).map((e) => e.payload.export_id)).toEqual([id]);
    expect((await h.admin.query(`SELECT count(*)::int AS n FROM intelligence.custody_events WHERE evidence_id = $1 AND reason LIKE $2`, [EVIDENCE, `%${id}%`])).rows[0].n).toBe(0);
  });
});
