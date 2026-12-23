import request from 'supertest';
import { addApprover, makeSignable } from './contract-signing';
import { startHarness, T_A, T_B, W_A1, W_A2, type Harness } from './harness';

// Milestone M4: customer onboarding, organisation structure, agency clients,
// invitations and memberships, and the module entitlement engine through the
// API (F-002, F-003, F-004, F-005, F-013, S-001, S-007).
let h: Harness;
const TESTLAND = 'e0000000-0000-0000-0000-000000000001';

beforeAll(async () => {
  h = await startHarness({ staff: true });
  await h.admin.query(`
    INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
      ('99999999-0000-0000-0000-000000000031', 'staff|commercial', 'Commercial', 'human', 'commercial_admin', 'active');
    INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
      ('11111111-0000-0000-0000-0000000000c1', 'idp|wsadmin-a', 'wsadmin@a.test', 'Workspace admin A');
    INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
      ('${T_A}', '11111111-0000-0000-0000-0000000000c1', '${W_A1}', 'client_admin');`);
  await addApprover(h);
});
afterAll(async () => { await h?.close(); });

const http = () => request(h.app.getHttpServer());
const as = (t: string) => ({ Authorization: `Bearer ${t}` });
const owner = () => h.token('idp|owner-a');
const wsAdmin = () => h.token('idp|wsadmin-a');
const admin = () => h.staffToken('staff|admin');
const commercial = () => h.staffToken('staff|commercial');
const signedIn = (sub: string, email: string, verified = true) => h.token(sub, { email, email_verified: verified, name: 'New Person' });
const audit = async (action: string) => (await h.admin.query('SELECT tenant_id, actor_id, details FROM compliance.audit_events WHERE action = $1 ORDER BY occurred_at', [action])).rows;
const events = async (type: string) => (await h.admin.query('SELECT tenant_id, payload FROM events.outbox WHERE event_type = $1', [type])).rows;

let agency: string;
let agencyOwnerToken: string;

describe('onboarding a customer (F-002)', () => {
  const body = { national_environment_id: TESTLAND, tenant_type: 'agency', edition: 'agency', legal_name: 'Northlight Agency', owner_email: 'Founder@Northlight.test' };
  it('only a super administrator onboards; operators and customers cannot', async () => {
    expect((await http().post('/api/v1/global/tenants').set(as(await h.staffToken('staff|operator'))).send(body).expect(403)).body.code).toBe('auth.role_required');
    expect((await http().post('/api/v1/global/tenants').set(as(await commercial())).send(body).expect(403)).body.code).toBe('auth.role_required');
    await http().post('/api/v1/global/tenants').set(as(await owner())).send(body).expect(401);
  });
  it('creates the tenant, its organisation and a one-time owner invitation', async () => {
    const r = await http().post('/api/v1/global/tenants').set(as(await admin())).send(body);
    expect(r.status).toBe(201);
    agency = r.body.data.tenant.id;
    expect(r.body.data.tenant).toMatchObject({ status: 'onboarding', tenant_type: 'agency', national_environment_id: TESTLAND });
    expect(r.body.data.owner_invitation.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = await h.admin.query('SELECT token_sha256, email FROM identity.invitations WHERE id = $1', [r.body.data.owner_invitation.id]);
    expect(stored.rows[0].email).toBe('founder@northlight.test');
    expect(stored.rows[0].token_sha256).not.toContain(r.body.data.owner_invitation.token);
    expect(await events('organisation.tenant.onboarded')).toHaveLength(1);
    expect((await audit('organisation.tenant.onboarded'))[0]).toMatchObject({ tenant_id: null, actor_id: '99999999-0000-0000-0000-000000000001' });

    // The owner accepts: a verified address is needed, and it must be the invited one.
    const token = r.body.data.owner_invitation.token;
    expect((await http().post('/api/v1/invitations/accept').set(as(await signedIn('idp|founder', 'founder@northlight.test', false))).send({ token }).expect(403)).body.code)
      .toBe('identity.email_not_verified');
    expect((await http().post('/api/v1/invitations/accept').set(as(await signedIn('idp|founder', 'other@northlight.test'))).send({ token }).expect(403)).body.code)
      .toBe('identity.invitation_email_mismatch');
    const a = await http().post('/api/v1/invitations/accept').set(as(await signedIn('idp|founder', 'founder@northlight.test'))).send({ token }).expect(200);
    expect(a.body.data).toMatchObject({ tenant_id: agency, role_code: 'tenant_owner', status: 'active', workspace_id: null });
    expect((await http().post('/api/v1/invitations/accept').set(as(await signedIn('idp|founder', 'founder@northlight.test'))).send({ token }).expect(403)).body.code)
      .toBe('identity.invitation_invalid');
    expect((await events('membership.created')).some((e) => e.tenant_id === agency)).toBe(true);
  });
  it('an onboarding customer cannot use the API until staff take it live', async () => {
    agencyOwnerToken = await h.token('idp|founder');
    await http().get('/api/v1/organisations').set(as(agencyOwnerToken)).expect(403);
    expect((await http().patch(`/api/v1/global/tenants/${agency}`).set(as(await admin())).send({ status: 'suspended', reason: 'Too early' }).expect(409)).body.code)
      .toBe('organisation.tenant_transition');
    const live = await http().patch(`/api/v1/global/tenants/${agency}`).set(as(await admin())).send({ status: 'active', reason: 'Contract signed and vetted' }).expect(200);
    expect(live.body.data.status).toBe('active');
    expect((await events('organisation.tenant.status_changed')).map((e) => e.payload.to)).toContain('active');
    await http().get('/api/v1/organisations').set(as(agencyOwnerToken)).expect(200);
  });
});

describe('organisation structure (F-013)', () => {
  let org: string;
  it('only the owner changes it; two organisations keep different hierarchies', async () => {
    const root = (await http().get('/api/v1/organisations').set(as(await owner())).expect(200)).body.data[0];
    expect((await http().post('/api/v1/organisations').set(as(await wsAdmin())).set('X-Workspace-Id', W_A1)
      .send({ organisation_type: 'agency_body', legal_name: 'Rogue' }).expect(403)).body.code).toBe('auth.role_required');
    org = (await http().post('/api/v1/organisations').set(as(await owner())).send({ organisation_type: 'agency_body', legal_name: 'Census Office', parent_organisation_id: root.id })
      .expect(201)).body.data.id;
    const levels: string[] = [];
    for (const [i, label] of ['Region', 'District', 'Office'].entries()) {
      levels.push((await http().post('/api/v1/organisations/unit-levels').set(as(await owner())).send({ organisation_id: org, level_order: i + 1, label }).expect(201)).body.data.id);
    }
    await http().post('/api/v1/organisations/unit-levels').set(as(await owner())).send({ organisation_id: root.id, level_order: 1, label: 'Directorate' }).expect(201);
    const north = (await http().post('/api/v1/organisations/units').set(as(await owner())).send({ organisation_id: org, level_id: levels[0], name: 'North' }).expect(201)).body.data.id;
    const district = (await http().post('/api/v1/organisations/units').set(as(await owner())).send({ organisation_id: org, level_id: levels[1], parent_id: north, name: 'Coast' })
      .expect(201)).body.data.id;
    await http().post('/api/v1/organisations/units').set(as(await owner())).send({ organisation_id: org, level_id: levels[0], parent_id: district, name: 'Upside down' }).expect(409);
    const ws = await http().post('/api/v1/workspaces').set(as(await owner())).send({ organisation_id: org, unit_id: district, name: 'Coastal census' }).expect(201);
    await http().post('/api/v1/workspaces').set(as(await owner())).send({ organisation_id: root.id, unit_id: district, name: 'Crossed' }).expect(409);
    const hierarchy = (await http().get(`/api/v1/organisations/${org}/hierarchy`).set(as(await owner())).expect(200)).body.data;
    expect(hierarchy.levels.map((l: { label: string }) => l.label)).toEqual(['Region', 'District', 'Office']);
    const rootLevels = (await http().get(`/api/v1/organisations/${root.id}/hierarchy`).set(as(await owner())).expect(200)).body.data.levels;
    expect(rootLevels.map((l: { label: string }) => l.label)).toEqual(['Directorate']);
    expect((await events('workspace.created')).some((e) => e.payload.workspace_id === ws.body.data.id)).toBe(true);
    // Tenant B sees none of it (S-001).
    await http().get(`/api/v1/organisations/${org}/hierarchy`).set(as(await h.token('idp|b-user'))).expect(403);
    const archived = await http().patch(`/api/v1/workspaces/${ws.body.data.id}`).set(as(await owner())).send({ status: 'archived', reason: 'Census finished' }).expect(200);
    expect(archived.body.data.status).toBe('archived');
    await http().patch(`/api/v1/workspaces/${ws.body.data.id}`).set(as(await owner())).send({ status: 'active', reason: 'Reopen it' }).expect(409);
  });
  it('a customer that is not an agency has no clients', async () => {
    const r = await http().post('/api/v1/clients').set(as(await owner()))
      .send({ legal_name: 'Client', organisation_type: 'client', engagement: { scope: 'Support', starts_on: '2027-01-01' } }).expect(409);
    expect(r.body.code).toBe('agency.not_an_agency');
  });
});

describe('agency clients (F-003)', () => {
  it('an agency registers clients, each with an engagement and a workspace', async () => {
    for (const name of ['Harbour Authority', 'Rail Board']) {
      const r = await http().post('/api/v1/clients').set(as(agencyOwnerToken))
        .send({ legal_name: name, organisation_type: 'client', workspace_name: `${name} desk`, engagement: { services: ['comms_ops'], scope: 'Press office', starts_on: '2027-01-01' } })
        .expect(201);
      expect(r.body.data.organisation.is_agency_client).toBe(true);
      expect(r.body.data.engagement.status).toBe('active');
      expect(r.body.data.workspace.organisation_id).toBe(r.body.data.organisation.id);
    }
    const list = await http().get('/api/v1/agency/engagements').set(as(agencyOwnerToken)).expect(200);
    expect(list.body.data).toHaveLength(2);
    expect((await http().get('/api/v1/agency/engagements').set(as(await owner())).expect(200)).body.data).toHaveLength(0);
  });
});

describe('invitations and memberships (S-007)', () => {
  it('a client administrator invites to its own workspace only, and never an administrator', async () => {
    const ok = await http().post('/api/v1/memberships').set(as(await wsAdmin())).set('X-Workspace-Id', W_A1).send({ email: 'Analyst@A.test', role_code: 'analyst' }).expect(201);
    expect(ok.body.data).toMatchObject({ workspace_id: W_A1, email: 'analyst@a.test', status: 'pending', invited_by: '11111111-0000-0000-0000-0000000000c1' });
    expect(ok.body.data.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await http().post('/api/v1/memberships').set(as(await wsAdmin())).set('X-Workspace-Id', W_A1).send({ email: 'peer@a.test', role_code: 'client_admin' }).expect(403)).body.code)
      .toBe('identity.grant_not_permitted');
    expect((await http().post('/api/v1/memberships').set(as(await wsAdmin())).set('X-Workspace-Id', W_A1).send({ email: 'x@a.test', role_code: 'analyst', workspace_id: W_A2 }).expect(403)).body.code)
      .toBe('identity.workspace_not_permitted');
    await http().post('/api/v1/memberships').set(as(await wsAdmin())).set('X-Workspace-Id', W_A1).send({ email: 'boss@a.test', role_code: 'tenant_owner' }).expect(403);
    expect((await http().post('/api/v1/memberships').set(as(await wsAdmin())).set('X-Workspace-Id', W_A1).send({ email: 'wsadmin@a.test', role_code: 'analyst' }).expect(403)).body.code)
      .toBe('identity.self_grant');
    await http().post('/api/v1/memberships').set(as(await h.token('idp|author'))).set('X-Workspace-Id', W_A1).send({ email: 'y@a.test', role_code: 'analyst' }).expect(403);
    // Accepting it.
    const m = await http().post('/api/v1/invitations/accept').set(as(await signedIn('idp|new-analyst', 'analyst@a.test'))).send({ token: ok.body.data.token }).expect(200);
    expect(m.body.data).toMatchObject({ tenant_id: T_A, workspace_id: W_A1, role_code: 'analyst', granted_by: '11111111-0000-0000-0000-0000000000c1' });
    const me = await http().get('/api/v1/identity/me').set(as(await h.token('idp|new-analyst'))).set('X-Workspace-Id', W_A1).expect(200);
    expect(me.body.data.roles).toEqual(['analyst']);
  });
  it('an owner invites tenant-wide; invitations can be revoked; a bad token is refused', async () => {
    const inv = await http().post('/api/v1/memberships').set(as(await owner())).send({ email: 'contracts@a.test', role_code: 'contract_manager' }).expect(201);
    expect(inv.body.data.workspace_id).toBeNull();
    await http().post('/api/v1/memberships').set(as(await owner())).send({ email: 'contracts@a.test', role_code: 'contract_manager' }).expect(409);
    await http().post('/api/v1/memberships').set(as(await owner())).send({ email: 'z@a.test', role_code: 'analyst' }).expect(400);
    const list = await http().get('/api/v1/invitations?status=pending').set(as(await owner())).expect(200);
    expect(list.body.data.map((i: { id: string }) => i.id)).toContain(inv.body.data.id);
    expect(list.body.data[0].token).toBeUndefined();
    const rev = await http().post(`/api/v1/invitations/${inv.body.data.id}/revoke`).set(as(await owner())).send({ reason: 'Wrong person' }).expect(200);
    expect(rev.body.data.status).toBe('revoked');
    expect((await http().post('/api/v1/invitations/accept').set(as(await signedIn('idp|contracts', 'contracts@a.test'))).send({ token: inv.body.data.token }).expect(403)).body.code)
      .toBe('identity.invitation_invalid');
    await http().post('/api/v1/invitations/accept').set(as(await signedIn('idp|contracts', 'contracts@a.test'))).send({ token: 'short' }).expect(400);
  });
  it('members are suspended, restored and revoked, never by themselves, and the last owner stays', async () => {
    const all = (await http().get('/api/v1/memberships?limit=200').set(as(await owner())).expect(200)).body.data as { id: string; user_id: string; role_code: string }[];
    const reviewer = all.find((m) => m.user_id === '11111111-0000-0000-0000-000000000002')!;
    const self = all.find((m) => m.user_id === '11111111-0000-0000-0000-0000000000a0')!;
    const s = await http().patch(`/api/v1/memberships/${reviewer.id}`).set(as(await owner())).send({ status: 'suspended', reason: 'On leave' }).expect(200);
    expect(s.body.data.status).toBe('suspended');
    await http().get('/api/v1/identity/me').set(as(await h.token('idp|reviewer'))).expect(403);
    await http().patch(`/api/v1/memberships/${reviewer.id}`).set(as(await owner())).send({ status: 'suspended', reason: 'On leave' }).expect(409);
    await http().patch(`/api/v1/memberships/${reviewer.id}`).set(as(await owner())).send({ status: 'active', reason: 'Back again' }).expect(200);
    expect((await http().post(`/api/v1/memberships/${self.id}/revoke`).set(as(await owner())).send({ reason: 'Leaving now' }).expect(403)).body.code).toBe('identity.self_grant');
    // A client administrator acts in its own workspace only.
    const investigator = all.find((m) => m.user_id === '11111111-0000-0000-0000-000000000003')!;
    await http().post(`/api/v1/memberships/${investigator.id}/revoke`).set(as(await wsAdmin())).set('X-Workspace-Id', W_A1).send({ reason: 'Not mine' }).expect(404);
    const r = await http().post(`/api/v1/memberships/${reviewer.id}/revoke`).set(as(await wsAdmin())).set('X-Workspace-Id', W_A1).send({ reason: 'Left the team' }).expect(200);
    expect(r.body.data).toMatchObject({ status: 'revoked', revoked_by: '11111111-0000-0000-0000-0000000000c1' });
    await http().patch(`/api/v1/memberships/${reviewer.id}`).set(as(await owner())).send({ status: 'active', reason: 'Undo that' }).expect(409);
    expect((await audit('identity.membership.revoked')).at(-1)).toMatchObject({ tenant_id: T_A, actor_id: '11111111-0000-0000-0000-0000000000c1' });
  });
});

describe('commercial administration and module entitlements (F-004, F-005)', () => {
  let contract: string;
  let licence: string;
  let entitlement: string;
  let clientWs: string[];
  it('commercial administrators keep contracts; super administrators and customers cannot', async () => {
    const body = { tenant_id: agency, reference: 'NL-2027-1', contract_type: 'agency_partner', approval_authority: 'commercial_and_legal', currency: 'EUR' };
    await http().post('/api/v1/global/contracts').set(as(await admin())).send(body).expect(403);
    contract = (await http().post('/api/v1/global/contracts').set(as(await commercial())).send(body).expect(201)).body.data.id;
    const early = await http().post('/api/v1/global/licences').set(as(await commercial()))
      .send({ contract_id: contract, licence_model: 'subscription', edition: 'agency', licensed_entity: 'Northlight Agency', term_months: 12, term_start: '2027-01-01' }).expect(409);
    expect(early.body.code).toBe('commercial.contract_not_signed');
    // Who approved is never typed in (migration 0035): it comes from the recorded approvals.
    expect((await http().patch(`/api/v1/global/contracts/${contract}`).set(as(await commercial()))
      .send({ status: 'signed', approved_by: 'Commercial and legal', reason: 'Signed by both parties' }).expect(400)).body.code).toBe('request.invalid');
    expect((await http().patch(`/api/v1/global/contracts/${contract}`).set(as(await commercial()))
      .send({ status: 'signed', reason: 'Signed by both parties' }).expect(409)).body.code).toBe('commercial.documents_missing');
    expect((await makeSignable(h, contract, await commercial())).signable).toBe(true);
    const signed = await http().patch(`/api/v1/global/contracts/${contract}`).set(as(await commercial()))
      .send({ status: 'signed', reason: 'Signed by both parties' }).expect(200);
    expect(signed.body.data.signed_at).toBeTruthy();
    expect(signed.body.data.approved_by).toBe('commercial: Counsel (Head of commercial); legal: Counsel (Head of legal)');
    expect((await http().patch(`/api/v1/global/contracts/${contract}`).set(as(await commercial())).send({ total_contract_value_minor: 5, reason: 'Change the price' }).expect(409)).body.code)
      .toBe('commercial.contract_signed');
    const today = new Date().toISOString().slice(0, 10);
    const l = await http().post('/api/v1/global/licences').set(as(await commercial()))
      .send({ contract_id: contract, licence_model: 'subscription', edition: 'agency', licensed_entity: 'Northlight Agency', term_months: 12, term_start: today }).expect(201);
    licence = l.body.data.id;
    expect(l.body.data.term_end).toBeTruthy();
    expect(await events('licence.issued')).toHaveLength(1);
  });
  it('a module is activated for one client workspace and stops at once when deactivated', async () => {
    clientWs = ((await http().get('/api/v1/workspaces').set(as(agencyOwnerToken)).expect(200)).body.data as { id: string }[]).map((w) => w.id);
    const a = await http().post('/api/v1/global/entitlements').set(as(await commercial()))
      .send({ licence_id: licence, module_code: 'comms_ops', workspace_id: clientWs[0], reason: 'Ordered for the harbour desk' }).expect(201);
    entitlement = a.body.data.id;
    expect((await events('module.activated')).at(-1).payload).toMatchObject({ module_code: 'comms_ops', workspace_id: clientWs[0] });
    const usable = async (ws: string) => ((await http().get('/api/v1/commercial/entitlements').set(as(agencyOwnerToken)).set('X-Workspace-Id', ws).expect(200)).body.data[0].usable_here);
    expect(await usable(clientWs[0]!)).toBe(true);
    expect(await usable(clientWs[1]!)).toBe(false);
    await http().post(`/api/v1/global/entitlements/${entitlement}/switch`).set(as(await commercial())).send({ enabled: false, reason: 'Client paused the service' }).expect(200);
    expect(await usable(clientWs[0]!)).toBe(false);
    expect((await events('module.deactivated')).at(-1).payload).toMatchObject({ reason: 'Client paused the service' });
    await http().post(`/api/v1/global/entitlements/${entitlement}/switch`).set(as(await commercial())).send({ enabled: true, reason: 'Service resumed' }).expect(200);
    expect(await usable(clientWs[0]!)).toBe(true);
  });
  it('a module the country does not offer cannot be activated', async () => {
    await h.admin.query(`UPDATE national.service_availability SET status = 'unavailable' WHERE environment_id = $1 AND module_code = 'analytics'`, [TESTLAND]);
    const r = await http().post('/api/v1/global/entitlements').set(as(await commercial())).send({ licence_id: licence, module_code: 'analytics', reason: 'Ordered by client' }).expect(409);
    expect(r.body.code).toBe('commercial.module_not_available_nationally');
    await h.admin.query(`UPDATE national.service_availability SET status = 'available' WHERE environment_id = $1 AND module_code = 'analytics'`, [TESTLAND]);
  });
  it('customers read their own commercial records only; commercial staff never see content', async () => {
    const mine = await http().get('/api/v1/commercial/contracts').set(as(agencyOwnerToken)).expect(200);
    expect(mine.body.data.map((c: { id: string }) => c.id)).toEqual([contract]);
    expect((await http().get('/api/v1/commercial/licences').set(as(await owner())).expect(200)).body.data.every((l: { tenant_id: string }) => l.tenant_id === T_A)).toBe(true);
    await http().get(`/api/v1/commercial/contracts/${contract}`).set(as(await owner())).expect(404);
    await http().get('/api/v1/commercial/contracts').set(as(await h.token('idp|author'))).set('X-Workspace-Id', W_A1).expect(403);
    await http().get('/api/v1/organisations').set(as(await commercial())).expect(401);
    const tenants = await http().get('/api/v1/global/tenants?status=active').set(as(await commercial())).expect(200);
    expect(tenants.body.data.map((t: { id: string }) => t.id)).toEqual(expect.arrayContaining([T_A, T_B, agency]));
  });
  it('suspending a customer stops its modules and its API access', async () => {
    await http().patch(`/api/v1/global/tenants/${agency}`).set(as(await admin())).send({ status: 'suspended', reason: 'Unpaid invoices' }).expect(200);
    await http().get('/api/v1/organisations').set(as(agencyOwnerToken)).expect(403);
    const enabled = await h.admin.query(`SELECT count(*)::int AS n FROM commercial.module_entitlements WHERE tenant_id = $1 AND enabled`, [agency]);
    expect(enabled.rows[0].n).toBe(1);   // the entitlement stays; module_enabled() refuses it while the customer is suspended
    await http().patch(`/api/v1/global/tenants/${agency}`).set(as(await admin())).send({ status: 'active', reason: 'Invoices paid' }).expect(200);
    await http().get('/api/v1/organisations').set(as(agencyOwnerToken)).expect(200);
  });
});
