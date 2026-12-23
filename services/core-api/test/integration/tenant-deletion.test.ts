import request from 'supertest';
import { canonicalJson } from '../../src/intelligence/case-export';
import { recordStoredObject, sha256 } from '../../src/intelligence/evidence-store';
import { TenantDeletionRunner } from '../../src/portability/deletion.runner';
import { DataExportRunner } from '../../src/portability/export.runner';
import { startEvidenceBackend, type EvidenceBackend } from '../support/evidence-backend';
import { startHarness, T_A, T_B, W_A2, type Harness } from './harness';

// Milestone M14: verified deletion after exit, with its certificate
// (NFR-PO-04; specification 22 §4, §7, §9; ADR-0035). Run with
// EVIDENCE_STORE=s3 to run it against object-locked storage (the fake S3).
let h: Harness;
let backend: EvidenceBackend;
const OFFICER = '11111111-0000-0000-0000-0000000014b1';
const CASE = 'a0000000-0000-0000-0000-0000001410ca';
const EVIDENCE = 'a0000000-0000-0000-0000-0000001410e1';
const ORIGINAL = Buffer.from('original bytes of evidence EV-DEL-1');
const ADMIN = '99999999-0000-0000-0000-000000000001';

const http = () => request(h.app.getHttpServer());
const as = (t: string) => ({ Authorization: `Bearer ${t}` });
const owner = () => h.token('idp|owner-a');
const officer = () => h.token('idp|officer-m14');
const admin = () => h.staffToken('staff|admin');
const operator = () => h.staffToken('staff|operator');
const events = async (type: string) => (await h.admin.query('SELECT tenant_id, payload FROM events.outbox WHERE event_type = $1 ORDER BY occurred_at, id', [type])).rows;
const count = async (sql: string, ...v: unknown[]) => Number((await h.admin.query(`SELECT count(*) AS n FROM ${sql}`, v)).rows[0].n);
/** As the superuser, past the rules for the platform in use: to put the test's clock forward or place a hold on a customer that no longer signs in. */
const asSuperuser = async (sql: string, v: unknown[] = []) => {
  await h.admin.query('BEGIN');
  try {
    await h.admin.query('SET LOCAL session_replication_role = replica');
    await h.admin.query(sql, v);
    await h.admin.query('COMMIT');
  } catch (e) {
    await h.admin.query('ROLLBACK');
    throw e;
  }
};
const placeHold = async (id: string) => asSuperuser(`INSERT INTO compliance.legal_holds (id, tenant_id, scope, reason, placed_by) VALUES ($1, $2, $3, 'Court order in a related matter', $4)`,
  [id, T_A, JSON.stringify({ case_id: CASE }), OFFICER]);
const releaseHold = async (id: string) => asSuperuser(`UPDATE compliance.legal_holds SET released_at = now(), released_by = $2, release_reason = 'Order lifted' WHERE id = $1`, [id, OFFICER]);

let exportId = '';
let deletionId = '';

beforeAll(async () => {
  backend = await startEvidenceBackend();
  h = await startHarness({ staff: true, worker: true, env: { DATA_EXPORT_RUN_ON_REQUEST: 'false', MONITORING_RUN_ON_REQUEST: 'false', ...backend.env,
    TENANT_DELETION_BATCH_SIZE: '7' } });
  const stored = await backend.store.put(T_A, ORIGINAL, { purpose: 'evidence' });
  await h.admin.query(`
    INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES ('${OFFICER}', 'idp|officer-m14', 'officer-m14@a.test', 'Officer M14');
    INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES ('${T_A}', '${OFFICER}', NULL, 'compliance_officer');
    BEGIN;
    SELECT set_config('app.tenant_id', '${T_A}', true), set_config('app.workspace_id', '${W_A2}', true), set_config('app.scope', 'tenant', true);
    INSERT INTO intelligence.cases (id, tenant_id, workspace_id, case_number, case_type, title, lead_investigator)
      VALUES ('${CASE}', '${T_A}', '${W_A2}', 'C-M14', 'disinformation', 'Flood rumours', '11111111-0000-0000-0000-000000000003');
    INSERT INTO intelligence.evidence_items (id, tenant_id, workspace_id, case_id, evidence_number, description, storage_ref, storage_version_id, sha256, size_bytes,
                                             acquired_at, acquired_by, acquisition_method)
      VALUES ('${EVIDENCE}', '${T_A}', '${W_A2}', '${CASE}', 'EV-DEL-1', 'Screenshot', '${stored.ref}', ${stored.versionId ? `'${stored.versionId}'` : 'NULL'},
              '${stored.sha256}', ${stored.size}, now(), '11111111-0000-0000-0000-000000000004', 'platform export');
    COMMIT;`);
  await h.admin.query('BEGIN');
  await h.admin.query(`SELECT set_config('app.tenant_id', $1, true)`, [T_A]);
  await recordStoredObject(h.admin, T_A, backend.kind, 'evidence', stored);
  await h.admin.query('COMMIT');

  // The exit: an exit case, the termination export delivered and confirmed by the owner.
  const exitCase = (await http().post('/api/v1/compliance/cases').set(as(await officer()))
    .send({ case_type: 'exit', subject_ref: 'Termination notice', description: 'The customer ends the contract' }).expect(201)).body.data.id;
  exportId = (await http().post('/api/v1/compliance/data-exports').set(as(await owner())).set('Idempotency-Key', 'exit-m14')
    .send({ termination_related: true, exit_case_id: exitCase }).expect(202)).body.data.id;
  expect((await h.app.get(DataExportRunner).drain()).map((o) => o.status)).toEqual(['delivered']);
  await http().post(`/api/v1/compliance/data-exports/${exportId}/confirmation`).set(as(await owner())).expect(200);
});
afterAll(async () => {
  await h?.close();
  await backend?.close();
});

describe('scheduling (NFR-PO-04)', () => {
  it('records every object the export wrote, with what the store reported', async () => {
    const rows = (await h.admin.query('SELECT purpose, backend, version_id, retention_mode FROM compliance.stored_objects WHERE tenant_id = $1', [T_A])).rows;
    expect(rows.filter((r) => r.purpose === 'export').length).toBeGreaterThan(10);
    expect(rows.every((r) => r.backend === backend.kind && (backend.kind === 's3' ? r.version_id && r.retention_mode === 'COMPLIANCE' : r.version_id === null))).toBe(true);
  });

  it('is for THYRON super administrators, for a terminated customer only', async () => {
    const body = { export_id: exportId, reason: 'Exit completed and receipt confirmed' };
    await http().post(`/api/v1/global/tenants/${T_A}/deletion`).set(as(await owner())).send(body).expect(401);
    expect((await http().post(`/api/v1/global/tenants/${T_A}/deletion`).set(as(await operator())).send(body).expect(403)).body.code).toBe('auth.role_required');
    expect((await http().post(`/api/v1/global/tenants/${T_A}/deletion`).set(as(await admin())).send(body).expect(409)).body.code).toBe('compliance.tenant_not_terminated');
    await http().patch(`/api/v1/global/tenants/${T_A}`).set(as(await admin())).send({ status: 'terminated', reason: 'Contract ended (exit)' }).expect(200);
  });

  it('refuses while a legal hold is in force, and names it', async () => {
    await placeHold('a0000000-0000-0000-0000-0000001410b1');
    const r = await http().post(`/api/v1/global/tenants/${T_A}/deletion`).set(as(await admin())).send({ export_id: exportId, reason: 'Exit completed' }).expect(409);
    expect(r.body).toMatchObject({ code: 'compliance.legal_hold_in_force' });
    expect(r.body.detail).toContain('a0000000-0000-0000-0000-0000001410b1');
    await releaseHold('a0000000-0000-0000-0000-0000001410b1');
  });

  it('runs when the 30-day clock ends, or later only with the contract that says so', async () => {
    const early = await http().post(`/api/v1/global/tenants/${T_A}/deletion`).set(as(await admin()))
      .send({ export_id: exportId, execute_after: new Date().toISOString(), reason: 'Exit completed' }).expect(422);
    expect(early.body.code).toBe('compliance.deletion_too_early');
    const late = await http().post(`/api/v1/global/tenants/${T_A}/deletion`).set(as(await admin()))
      .send({ export_id: exportId, execute_after: new Date(Date.now() + 60 * 86_400_000).toISOString(), reason: 'Exit completed' }).expect(422);
    expect(late.body.code).toBe('compliance.contract_reference_required');
    // M18 (NFR-SE-09): scheduling needs the administrator's live just-in-time grant, approved by a second super administrator.
    const refused = await http().post(`/api/v1/global/tenants/${T_A}/deletion`).set(as(await admin())).send({ export_id: exportId, reason: 'Exit completed' }).expect(403);
    expect(refused.body.code).toBe('global.access_grant_required');
    await h.admin.query(`INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status)
      VALUES ('99999999-0000-0000-0000-0000000014a2', 'staff|admin-m14', 'Second Admin', 'human', 'platform_super_admin', 'active') ON CONFLICT DO NOTHING`);
    const grant = await http().post('/api/v1/global/access-grants').set(as(await admin()))
      .send({ tenant_id: T_A, scopes: ['tenant_deletion'], reason: 'Exit completed; schedule the deletion', duration_minutes: 30 }).expect(201);
    await http().post(`/api/v1/global/access-grants/${grant.body.data.id}/decision`).set(as(await h.staffToken('staff|admin-m14')))
      .send({ approve: true, reason: 'Exit and export confirmed' }).expect(200);
    const r = await http().post(`/api/v1/global/tenants/${T_A}/deletion`).set(as(await admin())).send({ export_id: exportId, reason: 'Exit completed' }).expect(201);
    deletionId = r.body.data.id;
    expect(r.headers.location).toBe(`/api/v1/global/tenant-deletions/${deletionId}`);
    expect(r.body.data).toMatchObject({ tenant_id: T_A, export_id: exportId, status: 'scheduled', scheduled_by: ADMIN, key_outcome: 'pending' });
    expect(new Date(r.body.data.execute_after).getTime()).toBe(new Date(r.body.data.deletion_due_at).getTime());
    expect((await events('compliance.tenant_deletion.scheduled'))[0]).toMatchObject({ tenant_id: null, payload: { deletion_id: deletionId, tenant_id: T_A } });
    expect((await http().post(`/api/v1/global/tenants/${T_A}/deletion`).set(as(await admin())).send({ export_id: exportId, reason: 'Again' }).expect(409)).body.code)
      .toBe('compliance.deletion_scheduled');
  });

  it('is not run before it is due', async () => {
    expect(await h.app.get(TenantDeletionRunner).drain()).toEqual([]);
    // The test's clock: 30 days pass.
    await asSuperuser(`UPDATE compliance.tenant_deletions SET deletion_due_at = deletion_due_at - interval '31 days', execute_after = execute_after - interval '31 days' WHERE id = $1`,
      [deletionId]);
  });
});

describe('execution', () => {
  it('a hold placed before it runs blocks it; nothing is deleted', async () => {
    await placeHold('a0000000-0000-0000-0000-0000001410b2');
    const before = await count('content.assets WHERE tenant_id = $1', T_A);
    const [out] = await h.app.get(TenantDeletionRunner).drain();
    expect(out).toMatchObject({ deletionId, status: 'blocked', blockingHolds: [expect.objectContaining({ id: 'a0000000-0000-0000-0000-0000001410b2' })] });
    expect(await count('content.assets WHERE tenant_id = $1', T_A)).toBe(before);
    expect((await events('compliance.tenant_deletion.blocked'))[0]).toMatchObject({ tenant_id: null, payload: { legal_holds: ['a0000000-0000-0000-0000-0000001410b2'] } });
    expect(await h.app.get(TenantDeletionRunner).drain()).toEqual([]);
    await releaseHold('a0000000-0000-0000-0000-0000001410b2');
  });

  it('deletes the customer\'s live data in bounded batches, and keeps what the rules keep', async () => {
    const usersBefore = await count('identity.users u WHERE EXISTS (SELECT 1 FROM identity.memberships m WHERE m.user_id = u.id AND m.tenant_id = $1)', T_A);
    const bBefore = (await h.admin.query(`SELECT (SELECT count(*) FROM content.assets WHERE tenant_id = $1) AS a, (SELECT count(*) FROM identity.memberships WHERE tenant_id = $1) AS m`,
      [T_B])).rows[0];
    const [out] = await h.app.get(TenantDeletionRunner).drain();
    expect(out).toMatchObject({ deletionId, tenantId: T_A, status: 'executed' });
    expect(out.batches!).toBeGreaterThan(20);
    for (const t of ['content.assets', 'intelligence.evidence_items', 'intelligence.custody_events', 'intelligence.cases', 'identity.memberships', 'organisation.workspaces',
      'organisation.organisations', 'events.outbox', 'compliance.legal_holds', 'compliance.stored_objects', 'accounts.authorisations']) {
      expect([t, await count(`${t} WHERE tenant_id = $1`, T_A)]).toEqual([t, 0]);
    }
    expect(await count('compliance.audit_events WHERE tenant_id = $1', T_A)).toBeGreaterThan(0);
    expect((await h.admin.query('SELECT compliance.verify_audit_chain($1) AS broken', [T_A])).rows[0].broken).toBeNull();
    expect(await count('commercial.contracts WHERE tenant_id = $1', T_A)).toBeGreaterThan(0);
    expect(await count('commercial.data_export_requests WHERE tenant_id = $1', T_A)).toBe(1);
    expect((await h.admin.query('SELECT status FROM organisation.tenants WHERE id = $1', [T_A])).rows[0].status).toBe('terminated');
    // The owner is anonymised; a person who also belongs to tenant B keeps their identity and membership there.
    expect((await h.admin.query(`SELECT external_identity_id, email, display_name, status FROM identity.users WHERE id = '11111111-0000-0000-0000-0000000000a0'`)).rows[0])
      .toEqual({ external_identity_id: 'erased:11111111-0000-0000-0000-0000000000a0', email: 'erased-11111111-0000-0000-0000-0000000000a0@erased.invalid',
        display_name: null, status: 'deactivated' });
    expect((await h.admin.query(`SELECT external_identity_id FROM identity.users WHERE id = '44444444-0000-0000-0000-000000000001'`)).rows[0].external_identity_id).toBe('idp|multi');
    expect(usersBefore).toBeGreaterThan(1);
    expect((await h.admin.query(`SELECT (SELECT count(*) FROM content.assets WHERE tenant_id = $1) AS a, (SELECT count(*) FROM identity.memberships WHERE tenant_id = $1) AS m`,
      [T_B])).rows[0]).toEqual(bBefore);
    expect((await events('compliance.tenant_deletion.executed'))[0]).toMatchObject({ tenant_id: null, payload: { deletion_id: deletionId, tenant_id: T_A } });
    // Signed out for good: the former owner is no longer a member of anything.
    await http().get('/api/v1/identity/me').set(as(await owner())).expect((r) => expect([401, 403]).toContain(r.status));
  });

  it('lists every stored object with its state in the store: nothing under object lock is deleted', async () => {
    const d = (await http().get(`/api/v1/global/tenant-deletions/${deletionId}`).set(as(await operator())).expect(200)).body.data;
    expect(d).toMatchObject({ status: 'executed', executed_by: 'data-deletion-worker' });
    expect(d.tables.every((t: { rows_after: string | null }) => t.rows_after !== null)).toBe(true);
    expect(d.tables.find((t: { table_name: string }) => t.table_name === 'content.assets')).toMatchObject({ disposition: 'delete', rows_after: '0' });
    const original = d.objects.find((o: { ref: string }) => o.ref === `worm://evidence/${T_A}/${sha256(ORIGINAL)}`);
    expect(d.objects.length).toBeGreaterThan(10);
    if (backend.kind === 's3') {
      expect(original).toMatchObject({ purpose: 'evidence', evidence_id: EVIDENCE, state: 'retained_under_object_lock', version_id: expect.any(String) });
      expect(new Date(original.retain_until).getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
      expect(d.objects.every((o: { state: string }) => o.state === 'retained_under_object_lock')).toBe(true);
      expect(backend.fake!.requests.some((q) => q.method === 'DELETE')).toBe(false);
      expect(backend.fake!.current(`${T_A}/${sha256(ORIGINAL)}`)).toBeDefined();
    } else {
      // The development file store keeps no lock: its objects await deletion by the operator.
      expect(original).toMatchObject({ purpose: 'evidence', state: 'awaiting_lifecycle_expiry', retain_until: null });
    }
  });
});

describe('certificate', () => {
  let text = '';
  let hash = '';

  it('needs the key step first, recorded by a person with its evidence', async () => {
    expect((await http().post(`/api/v1/global/tenant-deletions/${deletionId}/certificate`).set(as(await admin())).expect(409)).body.code).toBe('compliance.key_step_required');
    await http().post(`/api/v1/global/tenant-deletions/${deletionId}/key-destruction`).set(as(await operator()))
      .send({ outcome: 'destroyed', key_id: 'key-1', evidence: 'Deleted by the key custodian' }).expect(403);
    expect((await http().post(`/api/v1/global/tenant-deletions/${deletionId}/key-destruction`).set(as(await admin()))
      .send({ outcome: 'scheduled_for_destruction', key_id: 'key-tenant-a', evidence: 'Scheduled with the key service' }).expect(422)).body.code)
      .toBe('compliance.key_step_invalid');
    const destroyAt = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const r = await http().post(`/api/v1/global/tenant-deletions/${deletionId}/key-destruction`).set(as(await admin()))
      .send({ outcome: 'scheduled_for_destruction', key_id: 'key-tenant-a', destroy_at: destroyAt,
        evidence: 'Key service request kd-1, 30-day pending window, second officer present' }).expect(200);
    expect(r.body.data).toMatchObject({ key_outcome: 'scheduled_for_destruction', key_id: 'key-tenant-a', key_recorded_by: ADMIN });
    expect((await events('compliance.tenant_deletion.key_destruction_recorded'))[0].payload).toMatchObject({ outcome: 'scheduled_for_destruction' });
  });

  it('is issued from what the database recorded, hashed, once', async () => {
    await http().post(`/api/v1/global/tenant-deletions/${deletionId}/certificate`).set(as(await operator())).expect(403);
    const r = await http().post(`/api/v1/global/tenant-deletions/${deletionId}/certificate`).set(as(await admin())).expect(201);
    ({ text, certificate_sha256: hash } = r.body.data);
    expect(sha256(Buffer.from(text, 'utf8'))).toBe(hash);
    expect(canonicalJson(r.body.data.certificate)).toBe(text);
    const c = r.body.data.certificate;
    expect(c).toMatchObject({ format: 'thyron.deletion-certificate/1', deletion_id: deletionId, tenant_id: T_A, issued_by: ADMIN,
      export: { export_id: exportId }, key_destruction: { outcome: 'scheduled_for_destruction', key_id: 'key-tenant-a' },
      execution: { executed_by: 'data-deletion-worker' } });
    expect(c.legal_holds.map((x: { id: string }) => x.id).sort()).toEqual(['a0000000-0000-0000-0000-0000001410b1', 'a0000000-0000-0000-0000-0000001410b2']);
    expect(c.tables.find((t: { table: string }) => t.table === 'compliance.audit_events')).toMatchObject({ disposition: 'retain' });
    expect(c.tables.find((t: { table: string }) => t.table === 'identity.users').anonymised_rows).toBeGreaterThan(0);
    expect(c.tables.filter((t: { disposition: string; rows_after: number }) => t.disposition === 'delete' && t.rows_after !== 0)).toEqual([]);
    expect((await events('compliance.tenant_deletion.completed'))[0].payload).toMatchObject({ deletion_id: deletionId, certificate_sha256: hash });
    expect((await http().post(`/api/v1/global/tenant-deletions/${deletionId}/certificate`).set(as(await admin())).expect(409)).body.code)
      .toBe('compliance.deletion_not_executed');
    const again = (await http().get(`/api/v1/global/tenant-deletions/${deletionId}/certificate`).set(as(await operator())).expect(200)).body.data;
    expect(again).toMatchObject({ certificate_sha256: hash, text });
    const list = (await http().get('/api/v1/global/tenant-deletions?status=completed').set(as(await operator())).expect(200)).body.data;
    expect(list.map((x: { id: string }) => x.id)).toEqual([deletionId]);
  });

  it('the former owner reads it while the tombstone remains; nobody else does', async () => {
    const mine = (await http().get('/api/v1/compliance/deletion-certificates').set(as(await owner())).expect(200)).body.data;
    expect(mine).toEqual([expect.objectContaining({ deletion_id: deletionId, tenant_id: T_A, certificate_sha256: hash, text })]);
    expect((await http().get('/api/v1/compliance/deletion-certificates').set(as(await h.token('idp|auditor-a'))).expect(200)).body.data).toEqual([]);
    expect((await http().get('/api/v1/compliance/deletion-certificates').set(as(await h.token('idp|multi'))).expect(200)).body.data).toEqual([]);
    await http().get('/api/v1/compliance/deletion-certificates').expect(401);
  });
});
