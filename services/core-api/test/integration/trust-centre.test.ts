import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { SimulatedIdentityBroker } from '../../src/integrations/identity-broker';
import { verifyExport, type AuditChainExport } from '../../src/trust/audit-export';
import { startHarness, T_A, W_A1, type Harness } from './harness';

// Milestone M22, workstream A (migrations 0057-0059): the customer trust centre. The identity provider is the simulated broker; no live
// call is made. Every switch that is an owner decision starts off and is switched on here per national environment.
let h: Harness;
const broker = new SimulatedIdentityBroker();
const http = () => request(h.app.getHttpServer());
const ENV = 'e0000000-0000-0000-0000-000000000001';
const W_B1 = 'b0000000-0000-0000-0000-00000000b001';
const U = {
  admin: '22220000-0000-0000-0000-000000000001', analyst: '22220000-0000-0000-0000-000000000002', co1: '22220000-0000-0000-0000-000000000003',
  co2: '22220000-0000-0000-0000-000000000004', b: '22220000-0000-0000-0000-000000000005', other: '22220000-0000-0000-0000-000000000006',
  owner: '11111111-0000-0000-0000-0000000000a0', auditor: '11111111-0000-0000-0000-0000000000a9',
};
const A_ALERT = 'aaaa0000-0000-0000-0000-000000000003';
const A_ALERT_NO_INDICATOR = 'aaaa0000-0000-0000-0000-000000000004';
const B_ALERT = 'bbbb0000-0000-0000-0000-000000000003';
const as = (t: string, extra: Record<string, string> = {}) => ({ authorization: `Bearer ${t}`, ...extra });
const oldAuth = () => Math.floor(Date.now() / 1000) - 3600;

async function switches(on: Record<string, boolean>) {
  await h.admin.query(`SELECT set_config('app.change_reason', 'M22 trust centre integration test', false)`);
  await h.admin.query(`UPDATE national.environments SET configuration = configuration || jsonb_build_object('feature_switches',
    COALESCE(configuration->'feature_switches', '{}'::jsonb) || $1::jsonb) WHERE id = $2`, [JSON.stringify(on), ENV]);
}

beforeAll(async () => {
  h = await startHarness({ staff: true, env: { SIGN_IN_COUNTRY_HEADER: 'X-Edge-Country', SIGN_IN_RECHECK_SECONDS: '5', APPROVAL_STEP_UP_MAX_AGE_SECONDS: '600' },
    deps: { identityBroker: broker } });
  await h.admin.query(`
    INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
      ('${U.admin}', 'idp|tc-admin', 'admin@tc.test', 'Client Admin'), ('${U.analyst}', 'idp|tc-analyst', 'analyst@tc.test', 'Analyst'),
      ('${U.co1}', 'idp|tc-co1', 'co1@tc.test', 'Compliance One'), ('${U.co2}', 'idp|tc-co2', 'co2@tc.test', 'Compliance Two'),
      ('${U.b}', 'idp|tc-b', 'b@tc.test', 'Tenant B person'), ('${U.other}', 'idp|tc-other', 'other@tc.test', 'Other workspace');
    INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
      ('${T_A}', '${U.admin}', '${W_A1}', 'client_admin'), ('${T_A}', '${U.analyst}', '${W_A1}', 'analyst'),
      ('${T_A}', '${U.co1}', NULL, 'compliance_officer'), ('${T_A}', '${U.co2}', NULL, 'compliance_officer'),
      ('b0000000-0000-0000-0000-000000000000', '${U.b}', '${W_B1}', 'analyst'),
      ('${T_A}', '${U.other}', 'a0000000-0000-0000-0000-00000000a002', 'analyst');
    SET session_replication_role = replica;
    INSERT INTO intelligence.threat_rules (id, tenant_id, workspace_id, rule_code, name, indicator_type, match_kind, keywords, confidence, severity, status, created_by, activated_by, activated_at)
    VALUES ('aaaa0000-0000-0000-0000-000000000001', '${T_A}', '${W_A1}', 'TDR-01', 'Poisoned water narrative', 'disinformation_narrative', 'keywords', '{poisoned water}', 60, 'high', 'active',
            '${U.owner}', '${U.owner}', now()),
           ('bbbb0000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000000', '${W_B1}', 'TDR-01', 'Tenant B confidential rule', 'disinformation_narrative', 'keywords',
            '{b-only secret term}', 60, 'high', 'active', '${U.owner}', '${U.owner}', now());
    INSERT INTO intelligence.threat_indicators (id, tenant_id, workspace_id, indicator_type, value, confidence, origin, rule_id)
    VALUES ('aaaa0000-0000-0000-0000-000000000002', '${T_A}', '${W_A1}', 'disinformation_narrative', 'poisoned water', 60, 'rule', 'aaaa0000-0000-0000-0000-000000000001');
    INSERT INTO intelligence.alerts (id, tenant_id, workspace_id, module_code, severity, title, generated_by, indicator_id, rule_code) VALUES
      ('${A_ALERT}', '${T_A}', '${W_A1}', 'threat_detection', 'high', 'TDR-01: poisoned water', 'rule', 'aaaa0000-0000-0000-0000-000000000002', 'TDR-01'),
      ('${A_ALERT_NO_INDICATOR}', '${T_A}', '${W_A1}', 'threat_detection', 'high', 'TDR-01 without an indicator', 'rule', NULL, 'TDR-01'),
      ('${B_ALERT}', 'b0000000-0000-0000-0000-000000000000', '${W_B1}', 'threat_detection', 'high', 'B alert', 'rule', NULL, 'TDR-01');
    SET session_replication_role = origin;`);
});
afterAll(async () => { await h?.close(); });

describe('security centre: sign-in history, devices and revocation', () => {
  it('records a sign-in on first sight, without an IP address, and shows each person their own', async () => {
    const t = await h.token('idp|tc-analyst', { sid: 'kc-analyst-1' });
    const r = await http().get('/api/v1/security/sign-ins').set(as(t, { 'x-thyron-device': 'dev-analyst-laptop-0001', 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0',
      'x-edge-country': 'ke' }));
    expect(r.status).toBe(200);
    expect(r.body.data).toHaveLength(1);
    expect(r.body.data[0]).toMatchObject({ user_id: U.analyst, device: 'Firefox on Linux', country: 'KE', risk: [], step_up_required: false, revoked_at: null,
      revocable_at_identity_provider: true });
    const cols = (await h.admin.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'identity' AND table_name IN ('sign_in_events', 'known_devices')`)).rows
      .map((x) => x.column_name as string);
    expect(cols.some((c) => /ip/.test(c))).toBe(false);
    const stored = (await h.admin.query('SELECT session_sha256, device_sha256 FROM identity.sign_in_events e JOIN identity.known_devices d ON d.id = e.device_id WHERE e.user_id = $1',
      [U.analyst])).rows[0];
    expect(stored.session_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(stored)).not.toContain('dev-analyst-laptop');
  });

  it('a page that opens with several requests at once records its session once', async () => {
    const t = await h.token('idp|tc-analyst', { sid: 'kc-analyst-burst' });
    const head = as(t, { 'x-thyron-device': 'dev-analyst-burst-0001' });
    const answers = await Promise.all(Array.from({ length: 6 }, () => http().get('/api/v1/security/overview').set(head)));
    expect(answers.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    const n = (await h.admin.query(`SELECT count(*)::int AS n FROM identity.sign_in_events WHERE user_id = $1 AND broker_session_id = 'kc-analyst-burst'`, [U.analyst])).rows[0].n;
    expect(n).toBe(1);
  });

  it('a client admin sees the people of their workspace, not others; a person sees only their own', async () => {
    await http().get('/api/v1/security/overview').set(as(await h.token('idp|tc-other')));
    const admin = await h.token('idp|tc-admin');
    const all = await http().get('/api/v1/security/sign-ins').query({ people: 'all' }).set(as(admin));
    const people = new Set(all.body.data.map((x: { user_id: string }) => x.user_id));
    expect(people.has(U.analyst)).toBe(true);
    expect(people.has(U.other)).toBe(false);
    const analyst = await h.token('idp|tc-analyst', { sid: 'kc-analyst-2' });
    const mine = await http().get('/api/v1/security/sign-ins').query({ people: 'all' }).set(as(analyst));
    expect(mine.body.data.every((x: { user_id: string }) => x.user_id === U.analyst)).toBe(true);
    expect((await http().get('/api/v1/security/overview').set(as(admin))).body.data).toMatchObject({ oversees_others: true, risk_based_sign_in: false,
      passkeys_offered: false, country_from_edge: true });
  });

  it('revoking a session refuses its token at once and ends it at the identity provider; audited', async () => {
    broker.sessions.set('idp|tc-analyst', [{ id: 'kc-analyst-3', startedAt: null, lastAccessAt: null, clients: ['thyron-client-portal'] }]);
    const t = await h.token('idp|tc-analyst', { sid: 'kc-analyst-3' });
    const list = await http().get('/api/v1/security/sign-ins').set(as(t));
    expect(list.status).toBe(200);
    const id = list.body.data.find((x: { revoked_at: string | null; seen_at: string }) => x.revoked_at === null).id;
    const admin = await h.token('idp|tc-admin');
    const ownId = (await h.admin.query(`SELECT e.id FROM identity.sign_in_events e WHERE e.user_id = $1 AND e.broker_session_id = 'kc-analyst-3'`, [U.analyst])).rows[0].id;
    expect((await http().post(`/api/v1/security/sign-ins/${ownId}/revoke`).set(as(admin)).send({ reason: 'x' })).status).toBe(400);
    const r = await http().post(`/api/v1/security/sign-ins/${ownId}/revoke`).set(as(admin)).send({ reason: 'Laptop reported lost' });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ revoked: true, identity_provider: 'ended' });
    expect(broker.sessions.get('idp|tc-analyst')).toEqual([]);
    const refused = await http().get('/api/v1/security/sign-ins').set(as(t));
    expect(refused.status).toBe(401);
    expect(refused.body.code).toBe('auth.session_revoked');
    expect(refused.headers['www-authenticate']).toContain('invalid_token');
    const audit = (await h.admin.query(`SELECT details FROM compliance.audit_events WHERE action = 'identity.session.revoked' AND object_id = $1`, [ownId])).rows;
    expect(audit[0].details).toMatchObject({ user_id: U.analyst, by: 'overseer' });
    expect(id).toBeDefined();
  });

  it('a person cannot revoke another\'s session they do not oversee, and another tenant\'s rows stay invisible', async () => {
    const owners = (await h.admin.query('SELECT id FROM identity.sign_in_events WHERE user_id = $1 LIMIT 1', [U.admin])).rows[0].id;
    const analyst = await h.token('idp|tc-analyst', { sid: 'kc-analyst-4' });
    expect((await http().post(`/api/v1/security/sign-ins/${owners}/revoke`).set(as(analyst)).send({ reason: 'Not mine to revoke' })).status).toBe(404);
    const b = await h.token('idp|tc-b');
    const bl = await http().get('/api/v1/security/sign-ins').query({ people: 'all' }).set(as(b));
    expect(bl.status).toBe(200);
    expect(bl.body.data.every((x: { user_id: string }) => x.user_id === U.b)).toBe(true);
    expect((await http().post(`/api/v1/security/sign-ins/${owners}/revoke`).set(as(b)).send({ reason: 'Cross-tenant attempt' })).status).toBe(404);
    expect((await http().get('/api/v1/security/sessions').query({ user_id: U.analyst }).set(as(b))).status).toBe(404);
    const dev = (await h.admin.query('SELECT id FROM identity.known_devices WHERE user_id = $1 LIMIT 1', [U.analyst])).rows[0].id;
    expect((await http().post(`/api/v1/security/devices/${dev}/revoke`).set(as(b)).send({ reason: 'Cross-tenant attempt' })).status).toBe(404);
  });

  it('revoking a device ends its sessions and the device is new again next time', async () => {
    const t = await h.token('idp|tc-co1', { sid: 'kc-co1-1' });
    const hdr = { 'x-thyron-device': 'dev-co1-phone-000000001' };
    expect((await http().get('/api/v1/security/devices').set(as(t, hdr))).status).toBe(200);
    const devs = (await http().get('/api/v1/security/devices').set(as(t, hdr))).body.data;
    expect(devs).toHaveLength(1);
    expect(devs[0].trusted_at).not.toBeNull();
    const r = await http().post(`/api/v1/security/devices/${devs[0].id}/revoke`).set(as(t, hdr)).send({ reason: 'Phone replaced' });
    expect(r.status).toBe(200);
    expect(r.body.data.sessions).toBe(1);
    expect((await http().get('/api/v1/security/devices').set(as(t, hdr))).status).toBe(401);
  });

  it('lists and ends live sessions at the identity provider', async () => {
    broker.sessions.set('idp|tc-co2', [{ id: 'kc-co2-a', startedAt: '2026-12-24T08:00:00.000Z', lastAccessAt: null, clients: ['thyron-client-portal'] },
      { id: 'kc-co2-b', startedAt: null, lastAccessAt: null, clients: [] }]);
    const t = await h.token('idp|tc-co2', { sid: 'kc-co2-a' });
    const l = await http().get('/api/v1/security/sessions').set(as(t));
    expect(l.body.data).toMatchObject({ available: true, sessions: [{ id: 'kc-co2-a' }, { id: 'kc-co2-b' }] });
    expect(JSON.stringify(l.body)).not.toMatch(/ipAddress|ip_address/);
    expect((await http().post('/api/v1/security/sessions/revoke').set(as(t)).send({ session_id: 'nope', reason: 'Not a session' })).status).toBe(404);
    const r = await http().post('/api/v1/security/sessions/revoke').set(as(t)).send({ session_id: 'kc-co2-b', reason: 'Old browser session' });
    expect(r.status).toBe(200);
    expect(broker.sessions.get('idp|tc-co2')!.map((x) => x.id)).toEqual(['kc-co2-a']);
  });
});

describe('risk-based sign-in (off by default, per national environment)', () => {
  it('off: a new device from a new country needs no step-up', async () => {
    const t = await h.token('idp|tc-co2', { sid: 'kc-co2-off', auth_time: oldAuth() });
    expect((await http().get('/api/v1/security/sign-ins').set(as(t, { 'x-thyron-device': 'dev-co2-new-0000000001', 'x-edge-country': 'fr' }))).status).toBe(200);
  });

  it('on: a new device needs a recent multi-factor sign-in (the existing step-up), and the person is told', async () => {
    await switches({ risk_based_sign_in: true });
    const stale = await h.token('idp|tc-co2', { sid: 'kc-co2-risk', auth_time: oldAuth() });
    const hdr = { 'x-thyron-device': 'dev-co2-unknown-00000001', 'x-edge-country': 'jp' };
    const r = await http().get('/api/v1/security/overview').set(as(stale, hdr));
    expect(r.status).toBe(401);
    expect(r.body.code).toBe('auth.mfa_required');
    expect(r.headers['www-authenticate']).toContain('max_age=600');
    const n = (await h.admin.query(`SELECT kind, severity FROM notifications.notifications WHERE user_id = $1 AND kind = 'security.sign_in_risk'`, [U.co2])).rows;
    expect(n.length).toBeGreaterThanOrEqual(1);
    const fresh = await h.token('idp|tc-co2', { sid: 'kc-co2-risk' });
    const ok = await http().get('/api/v1/security/sign-ins').set(as(fresh, hdr));
    expect(ok.status).toBe(200);
    const ev = ok.body.data.find((x: { risk: string[]; step_up_required: boolean }) => x.step_up_required);
    expect(ev.risk).toEqual(expect.arrayContaining(['new_device', 'unusual_country']));
    expect(ev.step_up_satisfied_at).not.toBeNull();
    const m = await http().get('/metrics');
    if (m.status === 200) expect(m.text).toContain('thyron_sign_in_risk_total');
    await switches({ risk_based_sign_in: false });
  });
});

describe('passkeys (off by default)', () => {
  it('not offered until the country switches passkeys on; then listed and removable', async () => {
    const t = await h.token('idp|owner-a');
    expect((await http().get('/api/v1/security/passkeys').set(as(t))).body.data).toMatchObject({ offered: false, passkeys: [] });
    await switches({ passkeys: true });
    broker.credentials.set('idp|owner-a', [{ id: 'cred-1', type: 'webauthn', label: 'Security key', createdAt: null },
      { id: 'cred-2', type: 'password', label: null, createdAt: null }]);
    const l = await http().get('/api/v1/security/passkeys').set(as(t));
    expect(l.body.data).toMatchObject({ offered: true, register_action: 'webauthn-register', passkeys: [{ id: 'cred-1', label: 'Security key', passwordless: false }] });
    expect((await http().post('/api/v1/security/passkeys/cred-2/remove').set(as(t)).send({ reason: 'Not a passkey' })).status).toBe(404);
    expect((await http().post('/api/v1/security/passkeys/cred-1/remove').set(as(t)).send({ reason: 'Lost the key' })).status).toBe(200);
    expect(broker.credentials.get('idp|owner-a')!.map((c) => c.id)).toEqual(['cred-2']);
    await switches({ passkeys: false });
  });
});

describe('residency, reports, explainability', () => {
  it('says where a record is stored only from the environment\'s data region, and never for a record the caller cannot see', async () => {
    const t = await h.token('idp|owner-a');
    expect((await http().get('/api/v1/residency').set(as(t))).body.data).toMatchObject({ placed: false, region: null });
    // Residency is fixed once an environment is active (a planned data move); the fixture places it directly.
    await h.admin.query(`SET session_replication_role = replica; UPDATE national.environments SET data_region = 'test-region-1' WHERE id = '${ENV}'; SET session_replication_role = origin`);
    expect((await http().get('/api/v1/residency').set(as(t))).body.data).toMatchObject({ placed: true, region: 'test-region-1' });
    const caseId = '00000000-0000-0000-0000-00000000c0de';
    expect((await http().get('/api/v1/residency').query({ record_type: 'case', record_id: caseId }).set(as(t))).status).toBe(404);
    expect((await http().get('/api/v1/residency').query({ record_type: 'secret' , record_id: caseId }).set(as(t))).status).toBe(400);
    await h.admin.query(`SET session_replication_role = replica; UPDATE national.environments SET data_region = NULL WHERE id = '${ENV}'; SET session_replication_role = origin`);
  });

  it('compliance reports as CSV and as the printable page, for the compliance roles only', async () => {
    const t = await h.token('idp|tc-co1', { sid: 'kc-co1-2' });
    const csv = await http().get('/api/v1/compliance/reports/legal_holds').query({ format: 'csv' }).set(as(t));
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text.split('\r\n')[1]).toBe('id,held,reason,placed_at,released_at,release_reason');
    const html = await http().get('/api/v1/compliance/reports/data_subject_requests').query({ format: 'html', language: 'ar' }).set(as(t));
    expect(html.status).toBe(200);
    expect(html.text).toContain('<html lang="ar" dir="rtl">');
    expect(html.text).not.toContain('<script');
    expect((await http().get('/api/v1/compliance/reports/retention').query({ format: 'html' }).set(as(t))).status).toBe(400);
    expect((await http().get('/api/v1/compliance/reports/retention').query({ format: 'csv' }).set(as(await h.token('idp|tc-analyst', { sid: 'kc-analyst-9' })))).status).toBe(403);
    expect((await http().get('/api/v1/compliance/reports/nothing').query({ format: 'csv' }).set(as(t))).status).toBe(404);
  });

  it('explains an alert through its own rule, never another tenant\'s rule with the same code', async () => {
    const t = await h.token('idp|tc-analyst', { sid: 'kc-analyst-10' });
    const ws = { 'x-workspace-id': W_A1 };
    const r = await http().get(`/api/v1/intelligence/alerts/${A_ALERT}/explanation`).set(as(t, ws));
    expect(r.status).toBe(200);
    expect(r.body.data.rule).toMatchObject({ kind: 'detection_rule', code: 'TDR-01', name: 'Poisoned water narrative', keywords: ['poisoned water'] });
    expect(r.body.data.matched).toEqual([{ kind: 'indicator', value: 'poisoned water' }]);
    const bare = await http().get(`/api/v1/intelligence/alerts/${A_ALERT_NO_INDICATOR}/explanation`).set(as(t, ws));
    expect(bare.body.data.rule).toEqual({ kind: 'rule', code: 'TDR-01' });
    expect(JSON.stringify([r.body, bare.body])).not.toContain('b-only secret term');
    expect(JSON.stringify([r.body, bare.body])).not.toContain('Tenant B confidential rule');
    expect((await http().get(`/api/v1/intelligence/alerts/${B_ALERT}/explanation`).set(as(t, ws))).status).toBe(404);
  });

  it('explains a refusal from the catalogue, in every language, and does not guess an unknown code', async () => {
    const t = await h.token('idp|tc-analyst', { sid: 'kc-analyst-11' });
    const k = await http().get('/api/v1/explanations/problem').query({ code: 'ethics.review_required' }).set(as(t));
    expect(k.body.data).toMatchObject({ known: true, who: 'compliance', languages: ['en', 'fr', 'ar'] });
    expect(Object.keys(k.body.data.plain)).toEqual(['en', 'fr', 'ar']);
    expect((await http().get('/api/v1/explanations/problem').query({ code: 'made.up_code' }).set(as(t))).body.data).toEqual({ code: 'made.up_code', known: false,
      languages: ['en', 'fr', 'ar'] });
    expect((await http().get('/api/v1/explanations/problem').query({ code: '<script>' }).set(as(t))).status).toBe(400);
  });
});

describe('the customer-verifiable audit chain', () => {
  it('exports the tenant\'s own segment; the server, the TypeScript check and the Python verifier agree, and tampering is detected', async () => {
    const t = await h.token('idp|auditor-a');
    const r = await http().get('/api/v1/compliance/audit-chain/export').set(as(t));
    expect(r.status).toBe(200);
    const doc = r.body.data as AuditChainExport;
    expect(doc.format).toBe('thyron.audit-chain/1');
    expect(doc.chain_id).toBe(T_A);
    expect(doc.events.length).toBeGreaterThan(3);
    expect(doc.events.every((e) => e.tenant_id === T_A)).toBe(true);
    expect(verifyExport(doc)).toEqual([]);
    const dir = mkdtempSync(join(tmpdir(), 'thyron-chain-'));
    const good = join(dir, 'good.json');
    writeFileSync(good, JSON.stringify(doc));
    const py = join(__dirname, '../../../../tools/audit-chain-verifier/verify_audit_chain.py');
    expect(execFileSync('python3', ['-I', py, good], { encoding: 'utf8' })).toContain('intact');
    const tampered = structuredClone(doc);
    tampered.events[1]!.action = 'something.else';
    expect(verifyExport(tampered).join(' ')).toContain('do not match its row_hash');
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, JSON.stringify(tampered));
    let code = 0;
    try { execFileSync('python3', ['-I', py, bad], { stdio: 'pipe' }); } catch (e) { code = (e as { status: number }).status; }
    expect(code).toBe(1);
    expect((await http().get('/api/v1/compliance/audit-chain/export').set(as(await h.token('idp|tc-analyst', { sid: 'kc-analyst-12' })))).status).toBe(403);
    expect((await http().get('/api/v1/compliance/audit-chain/export').query({ from_seq: '0' }).set(as(t))).status).toBe(400);
  });
});

describe('ethics review before sensitive use cases', () => {
  let review: string;
  it('switching on coordinated-activity detection is refused without an approved review', async () => {
    await switches({ coordinated_activity: true });
    const owner = await h.token('idp|owner-a');
    const r = await http().put('/api/v1/intelligence/features/coordinated_activity').set(as(owner, { 'x-workspace-id': W_A1 }))
      .send({ enabled: true, reason: 'Election period monitoring' });
    expect([403, 409]).toContain(r.status);
    expect(r.body.code).toMatch(/ethics\.review_required|not_permitted/);
  });

  it('the owner names reviewers; only they decide; all must approve; the requester never reviews', async () => {
    const owner = await h.token('idp|owner-a');
    const body = { use_case: 'coordinated_activity', purpose: 'Detect coordinated inauthentic campaigns during the election period',
      safeguards: 'Aggregate signals only; no individual profiling; reviewed weekly by compliance' };
    expect((await http().post('/api/v1/compliance/ethics-reviews').set(as(owner)).send({ ...body, reviewers: [U.co1] })).status).toBe(409);
    expect((await http().post('/api/v1/compliance/ethics-reviews').set(as(owner)).send({ ...body, reviewers: [U.co1, U.owner] })).status).toBeGreaterThanOrEqual(400);
    const r = await http().post('/api/v1/compliance/ethics-reviews').set(as(owner)).send({ ...body, reviewers: [U.co1, U.co2] });
    expect(r.status).toBe(201);
    review = r.body.data.id;
    expect((await http().post('/api/v1/compliance/ethics-reviews').set(as(await h.token('idp|tc-co1', { sid: 'kc-co1-3' }))).send({ ...body, reviewers: [U.co2, U.admin] })).status).toBe(403);
    const analyst = await h.token('idp|tc-analyst', { sid: 'kc-analyst-13' });
    expect((await http().post(`/api/v1/compliance/ethics-reviews/${review}/decision`).set(as(analyst)).send({ decision: 'approve', comment: 'Looks fine' })).status).toBe(403);
    const d1 = await http().post(`/api/v1/compliance/ethics-reviews/${review}/decision`).set(as(await h.token('idp|tc-co1', { sid: 'kc-co1-4' })))
      .send({ decision: 'approve', comment: 'Purpose is proportionate', conditions: 'Review again after the election' });
    expect(d1.body.data.status).toBe('in_review');
    const d2 = await http().post(`/api/v1/compliance/ethics-reviews/${review}/decision`).set(as(await h.token('idp|tc-co2', { sid: 'kc-co2-5' })))
      .send({ decision: 'approve', comment: 'Safeguards are adequate' });
    expect(d2.body.data.status).toBe('approved');
    const list = await http().get('/api/v1/compliance/ethics-reviews').set(as(analyst));
    expect(list.body.data.reviews.find((x: { id: string }) => x.id === review)).toMatchObject({ status: 'approved', in_force: true });
  });

  it('with the review approved the switch is admitted; the country gate still applies', async () => {
    const owner = await h.token('idp|owner-a');
    const r = await http().put('/api/v1/intelligence/features/coordinated_activity').set(as(owner, { 'x-workspace-id': W_A1 }))
      .send({ enabled: true, reason: 'Election period monitoring' });
    expect(r.body.code).not.toBe('ethics.review_required');
    await switches({ coordinated_activity: false });
  });
});

describe('transparency reports and policy summaries', () => {
  it('a recorded government request is unpublished by default and nothing is shown until publishing is on', async () => {
    const op = await h.staffToken('staff|operator');
    const r = await http().post('/api/v1/global/transparency/requests').set(as(op)).send({ environment_id: ENV, received_on: '2026-10-02', authority_kind: 'law_enforcement',
      request_type: 'customer_data', legal_basis_cited: true, internal_reference: 'LEGAL-2026-014' });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ outcome: 'pending', publication: 'not_decided' });
    const customer = await http().get('/api/v1/transparency/reports').set(as(await h.token('idp|owner-a')));
    expect(customer.body.data).toEqual({ publishing: false, cadence: null, reports: [] });
    expect(JSON.stringify(customer.body)).not.toContain('LEGAL-2026-014');
    expect((await http().post(`/api/v1/global/transparency/requests/${r.body.data.id}/outcome`).set(as(op))
      .send({ outcome: 'refused', refusal_ground: 'overbroad', customer_notified: true })).status).toBe(200);
    expect((await http().post(`/api/v1/global/transparency/requests/${r.body.data.id}/publication`).set(as(op)).send({ approve: true, note: 'Publish' })).status).toBe(403);
  });

  it('a policy summary sits beside its legal text, approved by someone other than its writer', async () => {
    await h.admin.query(`INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status)
      VALUES ('99999999-0000-0000-0000-000000002201', 'staff|tc-super-2', 'Second super admin', 'human', 'platform_super_admin', 'active') ON CONFLICT DO NOTHING`);
    const a = await h.staffToken('staff|admin');
    const w = await http().post('/api/v1/global/policy-documents').set(as(a)).send({ policy_kind: 'privacy', language: 'en', legal_text: 'L'.repeat(60) + ' legal text of the privacy notice.',
      summary: 'We keep your data in your country and never sell it.', effective_from: '2026-12-01' });
    expect(w.status).toBe(201);
    const id = w.body.data.id;
    expect((await http().post(`/api/v1/global/policy-documents/${id}/approve`).set(as(a))).status).toBeGreaterThanOrEqual(400);
    const before = await http().get('/api/v1/policies').set(as(await h.token('idp|owner-a')));
    expect(before.body.data.find((x: { id: string }) => x.id === id)).toBeUndefined();
    expect((await http().post(`/api/v1/global/policy-documents/${id}/approve`).set(as(await h.staffToken('staff|tc-super-2')))).status).toBe(200);
    const after = await http().get('/api/v1/policies').set(as(await h.token('idp|owner-a')));
    expect(after.body.data.find((x: { id: string }) => x.id === id)).toMatchObject({ policy_kind: 'privacy', summary: expect.stringContaining('never sell'),
      legal_text: expect.stringContaining('legal text') });
  });
});
