import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { unzip } from '../../src/assurance/zip';
import { EVIDENCE_STORE, type EvidenceStore } from '../../src/intelligence/evidence-store';
import { SimulatorKeyService } from '../../src/keys/key-service';
import { isSealed } from '../../src/keys/keyring';
import { startHarness, T_A, type Harness } from './harness';

// M22 workstream B through the API: customer-managed keys (migration 0060),
// control evidence (0061) and vulnerability disclosure (0062).
let h: Harness;
let dir: string;
const keys = new SimulatorKeyService();
const KEY = 'tenant-a-kek';

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'thyron-m22b-'));
  await mkdir(join(dir, 'artefacts', '1.4.0', 'suites'), { recursive: true });
  for (const s of ['database', 'core-api-integration', 'restore-check', 'infra-policies']) {
    await writeFile(join(dir, 'artefacts', '1.4.0', 'suites', `${s}.json`), JSON.stringify({ format: 'thyron.suite-result/1', suite: s, release: '1.4.0',
      commit: 'abc1234', started_at: '2026-12-23T10:00:00Z', finished_at: '2026-12-23T10:10:00Z', exit_code: 0, ok_count: 50, failed_count: 0, log_sha256: 'a'.repeat(64) }));
  }
  h = await startHarness({ staff: true, env: { EVIDENCE_STORE_DIR: join(dir, 'evidence'), CONTROL_EVIDENCE_ARTEFACTS_DIR: join(dir, 'artefacts') },
    deps: { keyService: keys } });
  await h.admin.query(`INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
      ('11111111-0000-0000-0000-0000000000b2', 'idp|owner-a2', 'owner2@a.test', 'Owner A Two'),
      ('11111111-0000-0000-0000-0000000000c0', 'idp|co-a', 'co@a.test', 'Compliance A');
    INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
      ('${T_A}', '11111111-0000-0000-0000-0000000000b2', NULL, 'tenant_owner'),
      ('${T_A}', '11111111-0000-0000-0000-0000000000c0', NULL, 'compliance_officer');
    INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
      ('99999999-0000-0000-0000-0000000000b2', 'staff|admin2', 'Second Admin', 'human', 'platform_super_admin', 'active')`);
  keys.create(KEY);
});
afterAll(async () => { await h?.close(); await rm(dir, { recursive: true, force: true }); });

const http = () => request(h.app.getHttpServer());
const as = (t: string) => ({ Authorization: `Bearer ${t}` });
const owner = () => h.token('idp|owner-a');
const owner2 = () => h.token('idp|owner-a2');
const co = () => h.token('idp|co-a');
const admin = () => h.staffToken('staff|admin');
const admin2 = () => h.staffToken('staff|admin2');
const operator = () => h.staffToken('staff|operator');

async function storedFile(hash: string) {
  const files = (await readdir(join(dir, 'evidence', T_A), { recursive: true })).map(String);
  return readFile(join(dir, 'evidence', T_A, files.find((f) => f.includes(hash))!));
}

describe('customer-managed keys', () => {
  let store: EvidenceStore;
  let protectedRef = '';
  let backup = '';
  beforeAll(() => { store = h.app.get(EVIDENCE_STORE); });

  it('are off until the national environment switches them on', async () => {
    const r = await http().get('/api/v1/key-protection').set(as(await owner())).expect(200);
    expect(r.body.data).toMatchObject({ switched_on: false, key_service_configured: true, key_service: 'simulator', status: 'off' });
    expect(r.body.data.protects).toEqual(expect.arrayContaining(['evidence_objects', 'credential_secrets']));
    expect(r.body.data.stays_readable).toEqual(expect.arrayContaining(['audit_chain', 'database_records']));
    const refused = await http().post('/api/v1/key-protection/operations').set(as(await owner()))
      .send({ operation: 'enable', reason: 'Protect our evidence with our own key', key_name: KEY }).expect(403);
    expect(refused.body.code).toBeDefined();
    await h.admin.query(`UPDATE national.environments SET configuration = configuration || '{"feature_switches": {"customer_managed_keys": true}}'
      WHERE id = (SELECT national_environment_id FROM organisation.tenants WHERE id = $1)`, [T_A]);
  });

  it('enable needs a second person; the requester cannot approve it', async () => {
    const plainBefore = await store.put(T_A, Buffer.from('stored before the customer key'));
    const req = await http().post('/api/v1/key-protection/operations').set(as(await owner()))
      .send({ operation: 'enable', reason: 'Protect our evidence with our own key', key_name: KEY }).expect(200);
    expect(req.body.data).toMatchObject({ operation: 'enable', status: 'requested', key_service: 'simulator', key_name: KEY });
    const self = await http().post(`/api/v1/key-protection/operations/${req.body.data.id}/decision`).set(as(await owner()))
      .send({ decision: 'approve', reason: 'Approving my own request' }).expect(403);
    expect(self.body.code).toBe('keys.same_person');
    const ok = await http().post(`/api/v1/key-protection/operations/${req.body.data.id}/decision`).set(as(await owner2()))
      .send({ decision: 'approve', reason: 'Agreed with the board' }).expect(200);
    expect(ok.body.data.status).toBe('completed');
    const st = await http().get('/api/v1/key-protection').set(as(await co())).expect(200);
    expect(st.body.data).toMatchObject({ switched_on: true, status: 'active', key: { key_name: KEY, kek_version: 1, data_keys: 1 } });
    // Objects stored before stay readable as they were.
    expect((await store.get(T_A, plainBefore.ref))!.toString()).toBe('stored before the customer key');
  });

  it('new evidence is sealed with the customer key on storage', async () => {
    const bytes = Buffer.from('evidence protected by the customer key');
    const o = await store.put(T_A, bytes);
    protectedRef = o.ref;
    const raw = await storedFile(o.sha256);
    expect(isSealed(raw)).toBe(true);
    expect(raw.includes(bytes)).toBe(false);
    expect(await store.get(T_A, o.ref)).toEqual(bytes);
  });

  it('rotation re-wraps the data key and keeps existing data readable', async () => {
    const req = await http().post('/api/v1/key-protection/operations').set(as(await owner2())).send({ operation: 'rotate', reason: 'Yearly key rotation' }).expect(200);
    const ok = await http().post(`/api/v1/key-protection/operations/${req.body.data.id}/decision`).set(as(await co()))
      .send({ decision: 'approve', reason: 'Scheduled rotation' }).expect(200);
    expect(ok.body.data).toMatchObject({ status: 'completed', kek_version_after: 2 });
    expect(await store.get(T_A, protectedRef)).toEqual(Buffer.from('evidence protected by the customer key'));
  });

  it('revocation needs the key name typed; then protected data is unreadable', async () => {
    const req = await http().post('/api/v1/key-protection/operations').set(as(await owner())).send({ operation: 'revoke', reason: 'Exit drill: revoke our key' }).expect(200);
    const wrong = await http().post(`/api/v1/key-protection/operations/${req.body.data.id}/decision`).set(as(await owner2()))
      .send({ decision: 'approve', reason: 'Drill agreed', confirmation: 'tenant-a' }).expect(422);
    expect(wrong.body.code).toBe('keys.confirmation_mismatch');
    backup = keys.backup(KEY); // the customer's own backup of their key, kept outside THYRON
    const ok = await http().post(`/api/v1/key-protection/operations/${req.body.data.id}/decision`).set(as(await owner2()))
      .send({ decision: 'approve', reason: 'Drill agreed', confirmation: KEY }).expect(200);
    expect(ok.body.data.status).toBe('completed');
    expect((await http().get('/api/v1/key-protection').set(as(await owner())).expect(200)).body.data.status).toBe('revoked');
    await expect(store.get(T_A, protectedRef)).rejects.toMatchObject({ status: 423, code: 'keys.revoked' });
    await expect(store.put(T_A, Buffer.from('new while revoked'))).rejects.toMatchObject({ code: 'keys.revoked' });
    // Every step is in the customer's audit chain, refusals included.
    const audit = await h.admin.query(`SELECT action, outcome, details->>'operation' AS op FROM compliance.audit_events WHERE tenant_id = $1 AND action LIKE 'keys.%' ORDER BY id`, [T_A]);
    const steps = audit.rows.map((r) => `${r.action}:${r.outcome}`);
    expect(steps).toEqual(expect.arrayContaining(['keys.operation.requested:success', 'keys.operation.self_approval_refused:denied',
      'keys.operation.confirmation_mismatch:denied', 'keys.operation.approved:success']));
    expect(steps.filter((x) => x.startsWith('keys.operation.completed')).length).toBeGreaterThanOrEqual(3);
  });

  it('a restore is refused until the customer restores the key in their key service, then data reads again', async () => {
    const req = await http().post('/api/v1/key-protection/operations').set(as(await owner())).send({ operation: 'restore', reason: 'Drill over: restore the key' }).expect(200);
    const failed = await http().post(`/api/v1/key-protection/operations/${req.body.data.id}/decision`).set(as(await co()))
      .send({ decision: 'approve', reason: 'Restore agreed', confirmation: KEY }).expect(200);
    expect(failed.body.data).toMatchObject({ status: 'failed', failure_code: 'keys.revoked' });
    await expect(store.get(T_A, protectedRef)).rejects.toMatchObject({ code: 'keys.revoked' });
    keys.restore(KEY, backup);
    const again = await http().post('/api/v1/key-protection/operations').set(as(await owner())).send({ operation: 'restore', reason: 'Key restored from our backup' }).expect(200);
    const ok = await http().post(`/api/v1/key-protection/operations/${again.body.data.id}/decision`).set(as(await co()))
      .send({ decision: 'approve', reason: 'Restore agreed', confirmation: KEY }).expect(200);
    expect(ok.body.data.status).toBe('completed');
    expect((await http().get('/api/v1/key-protection').set(as(await owner())).expect(200)).body.data.status).toBe('active');
    expect(await store.get(T_A, protectedRef)).toEqual(Buffer.from('evidence protected by the customer key'));
  });
});

describe('control evidence (staff)', () => {
  it('collects, shows control status as evidence (never certification), and exports a verifiable zip', async () => {
    await http().post('/api/v1/global/assurance/collect').set(as(await operator())).send({}).expect(403);
    const c = await http().post('/api/v1/global/assurance/collect').set(as(await admin())).send({}).expect(200);
    expect(c.body.data).toHaveLength(10);
    const byMech = Object.fromEntries(c.body.data.map((r: { mechanism: string; status: string }) => [r.mechanism, r.status]));
    expect(byMech).toMatchObject({ rls_tests: 'collected', restore_tests: 'collected', policy_checks: 'collected', backups: 'missing', audit_chain: 'collected' });
    const ov = await http().get('/api/v1/global/assurance/controls').set(as(await operator())).expect(200);
    expect(ov.body.data.statement).toMatch(/not a certification/);
    expect(ov.body.data.chain_intact).toBe(true);
    expect(ov.body.data.controls.find((k: { control_id: string }) => k.control_id === 'A.8.13')).toBeDefined();
    const ev = await http().get('/api/v1/global/assurance/evidence?mechanism=rls_tests').set(as(await operator())).expect(200);
    expect(ev.body.data[0]).toMatchObject({ mechanism: 'rls_tests', status: 'collected', source: 'artefacts/1.4.0/suites' });
    const z = await http().get('/api/v1/global/assurance/export?days=30').set(as(await admin())).buffer(true)
      .parse((res, cb) => { const b: Buffer[] = []; res.on('data', (d: Buffer) => b.push(d)); res.on('end', () => cb(null, Buffer.concat(b))); }).expect(200);
    expect(z.headers['content-type']).toBe('application/zip');
    const files = unzip(z.body as Buffer);
    expect([...files.keys()]).toEqual(expect.arrayContaining(['INDEX.md', 'index.json', 'catalogue.json', 'VERIFY.txt', 'SHA256SUMS']));
    expect(files.get('INDEX.md')!.toString()).toMatch(/not a certification/);
    const index = JSON.parse(files.get('index.json')!.toString());
    expect(index.format).toBe('thyron.control-evidence-export/1');
    // An auditor recomputes each item's hash from its file.
    const { createHash } = await import('node:crypto');
    const item = JSON.parse(files.get([...files.keys()].find((n) => n.endsWith('-audit_chain.json'))!)!.toString());
    const recomputed = createHash('sha256').update([item.seq, item.mechanism, item.collected_at_text, item.status, item.source, item.summary_text, item.prev_sha256].join('|')).digest('hex');
    expect(recomputed).toBe(item.sha256);
    await http().get('/api/v1/global/assurance/export').set(as(await operator())).expect(403);
  });

  it('records access reviews and training, never self-recorded', async () => {
    const r = await http().post('/api/v1/global/assurance/access-reviews').set(as(await admin()))
      .send({ scope: 'platform_operators', reviewed_on: '2026-12-20', accounts_reviewed: 4, changes_made: 1, notes: 'Removed one dormant operator account' }).expect(200);
    expect(r.body.data.reviewer).toBe('99999999-0000-0000-0000-000000000001');
    await http().post('/api/v1/global/assurance/training-records').set(as(await admin()))
      .send({ operator_id: '99999999-0000-0000-0000-000000000001', course: 'Secure operations', completed_on: '2026-12-01', evidence_note: 'Certificate on file' }).expect(409);
    await http().post('/api/v1/global/assurance/training-records').set(as(await admin()))
      .send({ operator_id: '99999999-0000-0000-0000-000000000002', course: 'Secure operations', completed_on: '2026-12-01', evidence_note: 'Certificate on file' }).expect(200);
    const again = await http().post('/api/v1/global/assurance/collect').set(as(await admin())).send({ mechanisms: ['access_reviews', 'training_records'] }).expect(200);
    // One of the active staff people is trained: attention (never filled in as collected).
    expect(again.body.data.map((x: { status: string }) => x.status)).toEqual(['collected', 'attention']);
    expect(again.body.data[1].summary).toMatchObject({ trained_last_365_days: 1, records_total: 1 });
  });
});

describe('vulnerability disclosure (staff)', () => {
  it('records and triages a report with every change logged; the contact is never audited', async () => {
    const r = await http().post('/api/v1/global/security/vulnerability-reports').set(as(await operator()))
      .send({ received_at: '2026-12-22T09:00:00Z', channel: 'security_contact', title: 'Open redirect on sign-in', summary: 'The next parameter accepts any host.',
        reporter_contact: 'researcher@example.org' }).expect(201);
    expect(r.body.data).toMatchObject({ reference: expect.stringMatching(/^VR-\d{4}-\d{4,}$/), status: 'received', severity: 'unrated', contains_personal_data: true });
    const id = r.body.data.id;
    await http().patch(`/api/v1/global/security/vulnerability-reports/${id}`).set(as(await operator())).send({ status: 'fixed', note: 'Skipping triage' }).expect(409);
    await http().patch(`/api/v1/global/security/vulnerability-reports/${id}`).set(as(await operator())).send({ status: 'triaging', severity: 'medium', note: 'Reproduced locally' }).expect(200);
    const one = await http().get(`/api/v1/global/security/vulnerability-reports/${id}`).set(as(await operator())).expect(200);
    expect(one.body.data.events.map((e: { to_status: string }) => e.to_status)).toEqual(['received', 'triaging']);
    const audit = await h.admin.query(`SELECT details FROM compliance.audit_events WHERE object_id = $1`, [id]);
    expect(JSON.stringify(audit.rows)).not.toContain('researcher@example.org');
  });

  it('publishes an engagement summary only after a second super administrator approves it', async () => {
    const e = await http().post('/api/v1/global/security/engagements').set(as(await admin()))
      .send({ kind: 'penetration_test', provider_name: 'Independent tester', scope: 'The public API and the client portal', starts_on: '2026-11-01' }).expect(200);
    const id = e.body.data.id;
    expect((await http().get('/api/v1/global/security/public-summaries').set(as(await operator())).expect(200)).body.data.summaries).toEqual([]);
    await http().patch(`/api/v1/global/security/engagements/${id}`).set(as(await admin())).send({ status: 'in_progress', reason: 'Testing started' }).expect(200);
    await http().patch(`/api/v1/global/security/engagements/${id}`).set(as(await admin())).send({ status: 'completed', ends_on: '2026-11-20', reason: 'Report received' }).expect(200);
    await http().post(`/api/v1/global/security/engagements/${id}/summary`).set(as(await admin()))
      .send({ public_summary: 'An independent penetration test of the public API and the client portal was completed; findings were fixed or tracked.', summary_language: 'en' }).expect(200);
    await http().post(`/api/v1/global/security/engagements/${id}/summary/approve`).set(as(await admin())).send({ reason: 'Approving my own draft' }).expect(403);
    await http().post(`/api/v1/global/security/engagements/${id}/summary/approve`).set(as(await admin2())).send({ reason: 'Reviewed against the report' }).expect(200);
    const pub = await http().get('/api/v1/global/security/public-summaries').set(as(await operator())).expect(200);
    expect(pub.body.data).toMatchObject({ format: 'thyron.assurance-summaries/1', summaries: [{ kind: 'penetration_test', summary_language: 'en' }] });
  });
});
