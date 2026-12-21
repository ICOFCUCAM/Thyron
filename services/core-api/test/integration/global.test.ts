import request from 'supertest';
import { startHarness, T_A, T_P, type Harness } from './harness';

// Milestone M2: the global control plane through the API.
let h: Harness;
beforeAll(async () => { h = await startHarness({ staff: true }); });
afterAll(async () => { await h?.close(); });

const http = () => request(h.app.getHttpServer());
const as = (t: string) => ({ Authorization: `Bearer ${t}` });
const admin = () => h.staffToken('staff|admin');
const operator = () => h.staffToken('staff|operator');
const reporter = () => h.staffToken('staff|reporter', { amr: null });

describe('staff sign-in is separate from customer sign-in', () => {
  it('a customer token cannot reach a staff route', async () => {
    const r = await http().post('/api/v1/global/countries').set(as(await h.token('idp|owner-a'))).send({ iso_code: 'QA', name: 'Qatar' }).expect(401);
    expect(r.body.code).toBe('auth.token_invalid');
  });
  it('a staff token never gets a customer context', async () => {
    const r = await http().get('/api/v1/identity/me').set(as(await admin())).expect(401);
    expect(r.body.code).toBe('auth.token_invalid');
  });
  it('staff people need multi-factor sign-in, whatever REQUIRE_MFA says', async () => {
    const r = await http().get('/api/v1/global/deployments').set(as(await h.staffToken('staff|admin', { amr: ['pwd'] }))).expect(401);
    expect(r.body.code).toBe('auth.mfa_required');
  });
  it('unknown and revoked staff identities are refused', async () => {
    expect((await http().get('/api/v1/global/deployments').set(as(await h.staffToken('staff|nobody'))).expect(403)).body.code).toBe('staff.not_provisioned');
    expect((await http().get('/api/v1/global/deployments').set(as(await h.staffToken('staff|former'))).expect(403)).body.code).toBe('staff.not_provisioned');
  });
  it('a service account can only report health', async () => {
    expect((await http().get('/api/v1/global/deployments').set(as(await reporter())).expect(403)).body.code).toBe('auth.role_required');
    expect((await http().get('/api/v1/global/countries').set(as(await reporter())).expect(403)).body.code).toBe('auth.role_required');
  });
});

describe('country registry', () => {
  let id: string;
  it('staff register a country; it is audited and announced', async () => {
    const r = await http().post('/api/v1/global/countries').set(as(await admin())).send({ iso_code: 'QA', name: 'Qualand' }).expect(201);
    id = r.body.data.id;
    expect(r.body.data).toMatchObject({ iso_code: 'QA', name: 'Qualand', status: 'pending' });
    expect(r.headers.location).toBe(`/api/v1/global/countries/${id}`);
    const audit = await h.admin.query(`SELECT tenant_id, actor_id, outcome, request_id FROM compliance.audit_events WHERE action = 'global.country.registered' AND object_id = $1`, [id]);
    expect(audit.rows).toEqual([{ tenant_id: null, actor_id: '99999999-0000-0000-0000-000000000001', outcome: 'success', request_id: r.body.meta.request_id }]);
    const ev = await h.admin.query(`SELECT payload, actor_id, correlation_id FROM events.outbox WHERE event_type = 'global.country.registered' AND aggregate_id = $1`, [id]);
    expect(ev.rows[0]).toMatchObject({ payload: { country_id: id, iso_code: 'QA', status: 'pending' }, correlation_id: r.body.meta.request_id });
  });
  it('validates input and refuses duplicates', async () => {
    const bad = await http().post('/api/v1/global/countries').set(as(await admin())).send({ iso_code: 'qa', name: 'Q', extra: 1 }).expect(400);
    expect(bad.body.errors.map((e: { field: string }) => e.field).sort()).toEqual(['/', '/iso_code', '/name'].sort());
    const dup = await http().post('/api/v1/global/countries').set(as(await admin())).send({ iso_code: 'QA', name: 'Again' }).expect(409);
    expect(dup.body.code).toBe('request.conflict');
  });
  it('the database refuses an invalid status change, and the reason reaches the caller', async () => {
    const r = await http().patch(`/api/v1/global/countries/${id}`).set(as(await admin())).send({ status: 'suspended', reason: 'Testing the rule' }).expect(409);
    expect(r.body).toMatchObject({ code: 'rule.violated', detail: 'country status cannot change from pending to suspended' });
    const ok = await http().patch(`/api/v1/global/countries/${id}`).set(as(await admin())).send({ status: 'supported', reason: 'Launch approved' }).expect(200);
    expect(ok.body.data.status).toBe('supported');
    const ev = await h.admin.query(`SELECT payload FROM events.outbox WHERE event_type = 'global.country.status_changed' AND aggregate_id = $1`, [id]);
    expect(ev.rows[0].payload).toMatchObject({ from: 'pending', to: 'supported' });
  });
  it('a change needs a reason; only super administrators register countries', async () => {
    await http().patch(`/api/v1/global/countries/${id}`).set(as(await admin())).send({ name: 'Qualand Republic' }).expect(400);
    expect((await http().post('/api/v1/global/countries').set(as(await operator())).send({ iso_code: 'QB', name: 'Qbland' }).expect(403)).body.code).toBe('auth.role_required');
  });
  it('customers see supported countries only; staff see all', async () => {
    await http().post('/api/v1/global/countries').set(as(await admin())).send({ iso_code: 'QC', name: 'Pending land' }).expect(201);
    const cust = await http().get('/api/v1/global/countries?limit=200').set(as(await h.token('idp|author'))).expect(200);
    expect(cust.body.data.every((c: { status: string }) => c.status === 'supported')).toBe(true);
    expect(cust.body.data.map((c: { iso_code: string }) => c.iso_code)).toEqual(expect.arrayContaining(['ZZ', 'QA']));
    const staff = await http().get('/api/v1/global/countries?status=pending').set(as(await operator())).expect(200);
    expect(staff.body.data.map((c: { iso_code: string }) => c.iso_code)).toEqual(['QC']);
    await http().get('/api/v1/global/countries?status=pending').set(as(await h.token('idp|author'))).expect(400);
  });
});

describe('module registry', () => {
  it('staff change a module version; owner-decided rules cannot be sent', async () => {
    const list = await http().get('/api/v1/global/modules?limit=200').set(as(await admin())).expect(200);
    const psi = list.body.data.find((m: { code: string }) => m.code === 'psi');
    expect(psi.barred_tenant_types).toEqual(['political_organisation']);
    const r = await http().patch(`/api/v1/global/modules/${psi.id}`).set(as(await admin())).send({ version: '1.2.0', reason: 'Quarterly release' }).expect(200);
    expect(r.body.data.version).toBe('1.2.0');
    const bad = await http().patch(`/api/v1/global/modules/${psi.id}`).set(as(await admin())).send({ barred_tenant_types: [], reason: 'Lift the bar' }).expect(400);
    expect(bad.body.code).toBe('request.invalid');
  });
});

describe('versions, deployments and monitoring', () => {
  let versionId: string;
  let deploymentId: string;
  it('a version is added, released once, and only then visible to customers', async () => {
    const v = await http().post('/api/v1/global/versions').set(as(await admin())).send({ version: '1.0.0', channel: 'stable' }).expect(201);
    versionId = v.body.data.id;
    let cust = await http().get('/api/v1/global/versions').set(as(await h.token('idp|author'))).expect(200);
    expect(cust.body.data).toEqual([]);
    const rel = await http().post(`/api/v1/global/versions/${versionId}/release`).set(as(await admin())).expect(200);
    expect(rel.body.data.released_at).toBeTruthy();
    expect((await http().post(`/api/v1/global/versions/${versionId}/release`).set(as(await admin())).expect(409)).body.code).toBe('global.version_already_released');
    cust = await http().get('/api/v1/global/versions').set(as(await h.token('idp|author'))).expect(200);
    expect(cust.body.data.map((x: { version: string }) => x.version)).toEqual(['1.0.0']);
  });
  it('a deployment is registered, activated on a released version, and operators cannot retire it', async () => {
    const d = await http().post('/api/v1/global/deployments').set(as(await admin())).send({ code: 'eu-shared-1', deployment_mode: 'shared_cloud', region: 'eu-west', product_version_id: versionId }).expect(201);
    deploymentId = d.body.data.id;
    expect(d.body.data.status).toBe('planned');
    await http().patch(`/api/v1/global/deployments/${deploymentId}`).set(as(await admin())).send({ status: 'active', reason: 'Go-live' }).expect(200);
    expect((await http().patch(`/api/v1/global/deployments/${deploymentId}`).set(as(await operator())).send({ status: 'retired', reason: 'Not mine to retire' }).expect(403)).body.code).toBe('auth.role_required');
    await http().patch(`/api/v1/global/deployments/${deploymentId}`).set(as(await operator())).send({ status: 'maintenance', reason: 'Database upgrade' }).expect(200);
    const back = await http().patch(`/api/v1/global/deployments/${deploymentId}`).set(as(await admin())).send({ status: 'planned', reason: 'Wrong move' }).expect(409);
    expect(back.body.code).toBe('rule.violated');
  });
  it('a deployment reports its health; reports carry no customer data', async () => {
    let m = await http().get('/api/v1/global/monitoring/deployments').set(as(await operator())).expect(200);
    expect(m.body.data.deployments[0]).toMatchObject({ code: 'eu-shared-1', health: 'stale' });
    await http().post(`/api/v1/global/deployments/${deploymentId}/heartbeats`).set(as(await reporter()))
      .send({ product_version: '1.0.0', status: 'healthy', metrics: { tenant_name: 1 } }).expect(409);
    await http().post(`/api/v1/global/deployments/${deploymentId}/heartbeats`).set(as(await reporter()))
      .send({ product_version: '1.0.0', status: 'healthy', metrics: { cpu_pct: 'high' } }).expect(400);
    await http().post(`/api/v1/global/deployments/${deploymentId}/heartbeats`).set(as(await admin()))
      .send({ product_version: '1.0.0', status: 'healthy' }).expect(403);
    await http().post(`/api/v1/global/deployments/${deploymentId}/heartbeats`).set(as(await reporter()))
      .send({ product_version: '1.0.0', status: 'healthy', metrics: { cpu_pct: 41.5, p95_latency_ms: 180 } }).expect(202);
    m = await http().get('/api/v1/global/monitoring/deployments').set(as(await operator())).expect(200);
    expect(m.body.data.summary).toEqual({ healthy: 1 });
    expect(m.body.data.deployments[0]).toMatchObject({ health: 'healthy', version_drift: false, metrics: { cpu_pct: 41.5 } });
  });
  it('customers cannot see platform operations', async () => {
    await http().get('/api/v1/global/monitoring/deployments').set(as(await h.token('idp|owner-a'))).expect(401);
  });
});

describe('the add-on switch in the admin section (D-14)', () => {
  const url = (t: string) => `/api/v1/global/tenants/${t}/addons/own_mention_monitoring`;
  it('is refused for a customer category that is not eligible', async () => {
    const r = await http().put(url(T_A)).set(as(await admin())).send({ enabled: true, reason: 'Request from sales' }).expect(409);
    expect(r.body).toMatchObject({ code: 'rule.violated', detail: 'this customer category is not eligible for module own_mention_monitoring' });
  });
  it('switches on before deployment, is idempotent, and switches off', async () => {
    const on = await http().put(url(T_P)).set(as(await admin())).send({ enabled: true, reason: 'Signed add-on order' }).expect(200);
    expect(on.body.data).toMatchObject({ tenant_id: T_P, module_code: 'own_mention_monitoring', revoked_at: null });
    expect(on.body.data.approved_by).toBe('Staff Admin (99999999-0000-0000-0000-000000000001)');
    const again = await http().put(url(T_P)).set(as(await admin())).send({ enabled: true, reason: 'Clicked twice' }).expect(200);
    expect(again.body.data.id).toBe(on.body.data.id);
    const off = await http().put(url(T_P)).set(as(await admin())).send({ enabled: false, reason: 'Customer request' }).expect(200);
    expect(off.body.data.revoked_at).toBeTruthy();
    expect((await http().put(url(T_P)).set(as(await admin())).send({ enabled: false, reason: 'Again' }).expect(409)).body.code).toBe('global.addon_not_enabled');
    const list = await http().get(`/api/v1/global/tenants/${T_P}/addons`).set(as(await admin())).expect(200);
    expect(list.body.data).toHaveLength(1);
    const audit = await h.admin.query(`SELECT action FROM compliance.audit_events WHERE details->>'tenant_id' = $1 ORDER BY seq`, [T_P]);
    expect(audit.rows.map((r) => r.action)).toEqual(['global.addon.enabled', 'global.addon.disabled']);
  });
  it('only super administrators hold the switch', async () => {
    await http().put(url(T_P)).set(as(await operator())).send({ enabled: true, reason: 'Not allowed' }).expect(403);
  });
});

describe('integrity', () => {
  it('the platform audit chain verifies', async () => {
    const r = await h.admin.query(`SELECT compliance.verify_audit_chain('00000000-0000-0000-0000-000000000000') AS broken`);
    expect(r.rows[0].broken).toBeNull();
  });
  it('S-006: no staff or customer token appears in the logs', () => {
    const text = h.logs.join('');
    for (const t of h.issued) expect(text).not.toContain(t.split('.')[2]);
  });
});
