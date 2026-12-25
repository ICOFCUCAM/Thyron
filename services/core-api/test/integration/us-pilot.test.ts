import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { checkLicenceShape } from '../../../../packages/release-tools/src/licence';
import { provision, type NationalConfig, type PilotDefinition, type RunResult, type Tokens, type Transport } from '../../../../tools/pilot/provision';
import { addApprover, makeSignable, sha } from './contract-signing';
import { startHarness, type Harness } from './harness';

// Milestone M12: national configurations applied and pilot customers
// provisioned through the public API by tools/pilot/provision.ts, for the
// first market (the United States) and a second, different country
// (Ghana) in the same run: residency, currency and module availability
// follow each customer's own country, and the two stay apart. Milestone M18
// adds Uganda, the first launch country chosen by the owner (D-32), as a
// third country in the same run; no country is a default.
// Run with THYRON_API_TEST_DB=thyron_api_test_pilot.
let h: Harness;
const ROOT = join(__dirname, '../../../../tools/pilot');
const load = <T>(f: string): T => JSON.parse(readFileSync(join(ROOT, f), 'utf8')) as T;

const today = new Date().toISOString().slice(0, 10);
const addMonths = (d: string, m: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCMonth(x.getUTCMonth() + m); return x.toISOString().slice(0, 10); };

interface Country { iso: string; cfg: NationalConfig; pilot: PilotDefinition; ownerSub: string; ownerInvitation?: string; last?: RunResult }
const countries: Record<'us' | 'gh' | 'ug', Country> = {} as never;

function pilotFor(file: string): PilotDefinition {
  const p = load<PilotDefinition>(file);
  // A pilot that starts today, signed, so that the licence is in its term.
  p.contract.term_start = today;
  p.contract.term_end = addMonths(today, 6);
  // Signed: the signed documents are listed; the approvals are recorded by the approver, outside the tool.
  p.contract.signature = { documents: ['software_licence_agreement', 'statement_of_work', 'implementation_acceptance_schedule', 'data_processing_agreement',
    'exit_transition_schedule'].map((t) => ({ document_type: t, storage_key: `records/${p.contract.reference}/${t}.pdf`, content_sha256: sha(`${p.contract.reference}:${t}`) })) };
  p.licence.term_start = today;
  return p;
}

const http = () => request(h.app.getHttpServer());
const as = (t: string) => ({ Authorization: `Bearer ${t}` });
const transport = (): Transport => ({
  async request(method, path, token, body) {
    const server = http() as unknown as Record<string, (p: string) => request.Test>;
    let r = server[method.toLowerCase()]!(path).set('Authorization', `Bearer ${token}`);
    if (body !== undefined) r = r.send(body as object);
    const res = await r;
    return { status: res.status, body: res.body };
  },
});
async function tokens(c: Country, customer = false): Promise<Tokens> {
  return { admin: await h.staffToken('staff|admin'), commercial: await h.staffToken('staff|commercial'),
    customer: customer ? await h.token(c.ownerSub) : undefined };
}
async function runFor(c: Country, opts: { customer?: boolean; dryRun?: boolean } = {}) {
  c.last = await provision(c.cfg, c.pilot, transport(), await tokens(c, opts.customer), { dryRun: opts.dryRun, source: `test ${c.iso}` });
  return c.last;
}
const writes = (r: RunResult) => r.actions.filter((a) => a.kind === 'create' || a.kind === 'update');
const conflicts = (r: RunResult) => r.actions.filter((a) => a.kind === 'conflict');
const q = async (sql: string, params: unknown[] = []) => (await h.admin.query(sql, params)).rows;
const counts = async () => (await q(`SELECT (SELECT count(*) FROM compliance.audit_events)::int AS audit, (SELECT count(*) FROM events.outbox)::int AS events,
  (SELECT count(*) FROM national.configuration_versions)::int AS versions`))[0];

beforeAll(async () => {
  h = await startHarness({ staff: true });
  // THYRON staff for the run: the commercial administrator, and a second super
  // administrator who records counsel's review (rules are approved by someone other than their author).
  await h.admin.query(`
    INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
      ('99999999-0000-0000-0000-000000000c01', 'staff|commercial', 'Commercial', 'human', 'commercial_admin', 'active'),
      ('99999999-0000-0000-0000-000000000c02', 'staff|admin2', 'Second admin', 'human', 'platform_super_admin', 'active');`);
  await addApprover(h, { capacities: ['executive', 'legal'] });
  countries.us = { iso: 'US', cfg: load<NationalConfig>('countries/us.json'), pilot: pilotFor('pilots/us-example.json'), ownerSub: 'idp|us-pilot-owner' };
  countries.gh = { iso: 'GH', cfg: load<NationalConfig>('countries/gh.json'), pilot: pilotFor('pilots/gh-example.json'), ownerSub: 'idp|gh-pilot-owner' };
  // Uganda keeps its backups at a second provider abroad (D-48): the example leaves the transfer mechanism to counsel (null, refused);
  // here an example text stands in for it, as the database records the text without judging it.
  const ugPilot = pilotFor('pilots/ug-example.json');
  ugPilot.deployment.transfer_mechanism = 'Integration test only: stands in for the mechanism Ugandan counsel advises';
  countries.ug = { iso: 'UG', cfg: load<NationalConfig>('countries/ug.json'), pilot: ugPilot, ownerSub: 'idp|ug-pilot-owner' };
});
afterAll(async () => { await h?.close(); });

const envId = (c: Country) => c.last!.ids.environment!;
const tenantId = (c: Country) => c.last!.ids.tenant!;

describe('first run: the configurations are applied, the pilots wait for counsel', () => {
  it.each(['us', 'gh', 'ug'] as const)('%s: records the signed documents, then waits for the contract\'s approvers', async (k) => {
    const c = countries[k];
    const r = await runFor(c);
    expect(r.outcome).toBe('blocked');
    expect(r.blocked).toMatch(/cannot be signed yet: approvals to record in the global administration, by someone other than its recorder \((executive, legal|legal, executive)\)/);
    expect(r.actions.filter((a) => a.step === 'contract document' && a.kind === 'create')).toHaveLength(5);
    expect(r.secrets).toEqual([expect.objectContaining({ email: c.pilot.customer.owner_email, role_code: 'tenant_owner' })]);
    c.ownerInvitation = r.secrets[0]!.token;   // kept by the operator (--secrets-out) and sent to the owner
    // No token or invitation secret reaches the actions.
    expect(JSON.stringify(r.actions)).not.toContain(r.secrets[0]!.token);
    // The tool never approves: the approver records their own approvals.
    const lc = await makeSignable(h, c.last!.ids.contract!, await h.staffToken('staff|commercial'));
    expect(lc).toMatchObject({ signable: true, missing_documents: { signature: [] } });
  });

  it.each(['us', 'gh', 'ug'] as const)('%s: applies the country, drafts the rules and provisions up to go-live', async (k) => {
    const c = countries[k];
    const r = await runFor(c);
    expect(r.outcome).toBe('blocked');
    expect(r.blocked).toMatch(/cannot go live until .* is active/);
    expect(conflicts(r)).toEqual([]);
    const env = (await q('SELECT e.status, e.default_currency, e.default_language, e.data_region, e.cross_border_transfers, c.iso_code FROM national.environments e JOIN global.countries c ON c.id = e.country_id WHERE e.id = $1', [envId(c)]))[0];
    expect(env).toMatchObject({ status: 'pending_validation', iso_code: c.iso, default_currency: c.cfg.environment.default_currency,
      default_language: c.cfg.environment.default_language, data_region: c.cfg.environment.data_region, cross_border_transfers: c.cfg.environment.cross_border_transfers });
    // Every rule is a draft that says it needs counsel; nothing was approved by the tool.
    const rules = await q(`SELECT p.review_status, p.rules FROM national.jurisdiction_profiles p JOIN national.jurisdictions j ON j.id = p.jurisdiction_id WHERE j.environment_id = $1`, [envId(c)]);
    expect(rules).toHaveLength(c.cfg.jurisdiction_profiles.length);
    expect(rules.every((x) => x.review_status === 'draft' && x.rules.counsel_review_required === true)).toBe(true);
    expect((await q('SELECT count(*)::int AS n FROM national.jurisdictions WHERE environment_id = $1', [envId(c)]))[0].n).toBe(c.cfg.jurisdictions.length);
    // The customer is onboarded under a signed pilot contract in the country's currency, not the API's default.
    const t = (await q('SELECT status, tenant_type, edition FROM organisation.tenants WHERE id = $1', [tenantId(c)]))[0];
    expect(t).toMatchObject({ status: 'onboarding', tenant_type: 'government', edition: 'institutional' });
    const k2 = (await q('SELECT contract_type, status, currency, term_start::text, term_end::text FROM commercial.contracts WHERE tenant_id = $1', [tenantId(c)]));
    expect(k2).toEqual([{ contract_type: 'pilot', status: 'active', currency: c.cfg.environment.default_currency, term_start: today, term_end: addMonths(today, 6) }]);
    expect(r.secrets).toEqual([]);   // the owner's invitation was issued by the first run
  });

  it('a second run, and a dry run, change nothing', async () => {
    for (const c of [countries.us, countries.gh, countries.ug]) {
      const before = await counts();
      const dry = await runFor(c, { dryRun: true });
      expect(writes(dry)).toEqual([]);
      const again = await runFor(c);
      expect(writes(again)).toEqual([]);
      expect(again.outcome).toBe('blocked');
      expect(await counts()).toEqual(before);
    }
  });
});

describe('counsel approves the data-protection rules; the pilots go live', () => {
  it.each(['us', 'gh', 'ug'] as const)('%s: a second super administrator records counsel\'s approval, outside the tool', async (k) => {
    const c = countries[k];
    const admin = await h.staffToken('staff|admin');
    const rules = (await http().get(`/api/v1/national/environments/${envId(c)}/rules?review_status=draft&limit=200`).set(as(admin)).expect(200)).body.data;
    const jur = (await http().get(`/api/v1/national/environments/${envId(c)}/jurisdictions?limit=200`).set(as(admin)).expect(200)).body.data;
    const national = jur.find((j: { level: string }) => j.level === 'national');
    const dp = rules.find((p: { profile_type: string; jurisdiction_id: string }) => p.profile_type === 'data_protection' && p.jurisdiction_id === national.id);
    await http().patch(`/api/v1/national/environments/${envId(c)}/rules/${dp.id}`).set(as(admin)).send({ effective_from: today, reason: 'Effective date set by counsel' }).expect(200);
    await http().post(`/api/v1/national/environments/${envId(c)}/rules/${dp.id}/submit`).set(as(admin)).send({ reason: 'Submitted for counsel review' }).expect(200);
    // The author cannot approve their own rules.
    await http().post(`/api/v1/national/environments/${envId(c)}/rules/${dp.id}/review`).set(as(admin))
      .send({ decision: 'approve', reviewed_by: 'Qualified counsel (integration test only)', reason: 'Reviewed by counsel' }).expect(409);
    await http().post(`/api/v1/national/environments/${envId(c)}/rules/${dp.id}/review`).set(as(await h.staffToken('staff|admin2')))
      .send({ decision: 'approve', reviewed_by: 'Qualified counsel (integration test only)', reason: 'Reviewed by counsel' }).expect(200);
  });

  it.each(['us', 'gh', 'ug'] as const)('%s: the next run activates the environment, takes the customer live and waits for its owner', async (k) => {
    const c = countries[k];
    const r = await runFor(c);
    expect(r.outcome).toBe('blocked');
    expect(r.blocked).toMatch(/must accept the invitation/);
    expect(writes(r).map((a) => a.step)).toEqual(['environment', 'customer']);
    expect((await q('SELECT status FROM national.environments WHERE id = $1', [envId(c)]))[0].status).toBe('active');
    expect((await q('SELECT status FROM organisation.tenants WHERE id = $1', [tenantId(c)]))[0].status).toBe('active');
  });
});

describe('the customer\'s own set-up', () => {
  const ownerTokens: Record<string, string> = {};
  it.each(['us', 'gh', 'ug'] as const)('%s: accept, then provision to the end', async (k) => {
    const c = countries[k];
    const token = c.ownerInvitation!;
    await http().post('/api/v1/invitations/accept').set(as(await h.token(c.ownerSub, { email: c.pilot.customer.owner_email, email_verified: true, name: 'Pilot owner' })))
      .send({ token }).expect(200);
    const r = await runFor(c, { customer: true });
    expect(r.outcome).toBe('complete');
    expect(writes(r).map((a) => a.step).sort()).toEqual([...c.pilot.workspaces.map(() => 'workspace'), ...c.pilot.administrators.map(() => 'invitation')].sort());
    expect(r.secrets.map((s) => s.email).sort()).toEqual(c.pilot.administrators.map((a) => a.email).sort());
    ownerTokens[k] = await h.token(c.ownerSub);
    const ws = (await http().get('/api/v1/workspaces').set(as(ownerTokens[k]!)).expect(200)).body.data.map((w: { name: string }) => w.name).sort();
    expect(ws).toEqual(c.pilot.workspaces.map((w) => w.name).sort());
    const inv = (await http().get('/api/v1/invitations?status=pending').set(as(ownerTokens[k]!)).expect(200)).body.data;
    expect(inv).toHaveLength(c.pilot.administrators.length);
  });

  it('a final run of every country changes nothing at all', async () => {
    for (const c of [countries.us, countries.gh, countries.ug]) {
      const before = await counts();
      const r = await runFor(c, { customer: true });
      expect(r.outcome).toBe('complete');
      expect(writes(r)).toEqual([]);
      expect(r.secrets).toEqual([]);
      expect(await counts()).toEqual(before);
    }
  });

  it('each customer sees only its own workspaces and contract', async () => {
    const us = (await http().get('/api/v1/commercial/contracts').set(as(await h.token(countries.us.ownerSub))).expect(200)).body.data;
    const gh = (await http().get('/api/v1/commercial/contracts').set(as(await h.token(countries.gh.ownerSub))).expect(200)).body.data;
    expect(us.map((x: { reference: string; currency: string }) => [x.reference, x.currency])).toEqual([['PILOT-US-0001', 'USD']]);
    expect(gh.map((x: { reference: string; currency: string }) => [x.reference, x.currency])).toEqual([['PILOT-GH-0001', 'GHS']]);
    const ug = (await http().get('/api/v1/commercial/contracts').set(as(await h.token(countries.ug.ownerSub))).expect(200)).body.data;
    expect(ug.map((x: { reference: string; currency: string }) => [x.reference, x.currency])).toEqual([['PILOT-UG-0001', 'UGX']]);
    const usWs = (await http().get('/api/v1/workspaces').set(as(await h.token(countries.us.ownerSub))).expect(200)).body.data;
    expect(usWs.every((w: { tenant_id: string }) => w.tenant_id === tenantId(countries.us))).toBe(true);
  });
});

describe('what each country allows', () => {
  it('licences are in their term, with the terms of the pilot recorded', async () => {
    for (const c of [countries.us, countries.gh, countries.ug]) {
      const l = (await q(`SELECT l.status, commercial.licence_standing(l.term_start, l.term_end) AS standing, l.term_months, e.jurisdictions, e.environments, e.deployment_model
        FROM commercial.licences l JOIN commercial.licence_entitlements e ON e.licence_id = l.id WHERE l.tenant_id = $1`, [tenantId(c)]));
      expect(l).toEqual([{ status: 'active', standing: 'in_term', term_months: 12, jurisdictions: [c.iso], environments: 1, deployment_model: 'vendor_operated' }]);
      expect(checkLicenceShape(c.last!.licenceDocument)).toEqual([]);
      expect(c.last!.licenceDocument).toMatchObject({ licence_id: c.last!.ids.licence, jurisdictions: [c.iso], licence_model: 'subscription' });
    }
  });

  it('modules are enabled only where the customer\'s country makes them available', async () => {
    const mods = async (c: Country) => (await q('SELECT module_code FROM commercial.module_entitlements WHERE tenant_id = $1 AND enabled ORDER BY 1', [tenantId(c)])).map((x) => x.module_code);
    expect(await mods(countries.us)).toEqual(['analytics', 'comms_ops', 'governance', 'incident', 'media_monitoring', 'platform_admin']);
    expect(await mods(countries.gh)).toEqual(['analytics', 'comms_ops', 'governance', 'incident', 'platform_admin']);
    expect(await mods(countries.ug)).toEqual(['analytics', 'comms_ops', 'governance', 'incident', 'platform_admin']);
    // Nothing entitled anywhere is unavailable in its own country.
    expect(await q(`SELECT e.module_code FROM commercial.module_entitlements e JOIN organisation.tenants t ON t.id = e.tenant_id
      LEFT JOIN national.service_availability s ON s.environment_id = t.national_environment_id AND s.module_code = e.module_code
      WHERE e.tenant_id = ANY($1) AND (s.status IS NULL OR s.status = 'unavailable')`, [[tenantId(countries.us), tenantId(countries.gh), tenantId(countries.ug)]])).toEqual([]);
    expect(countries.gh.last!.actions).toContainEqual(expect.objectContaining({ step: 'module', kind: 'skipped', detail: expect.stringMatching(/^media_monitoring: not available in the customer's country/) }));
    expect(countries.us.last!.actions).toContainEqual(expect.objectContaining({ step: 'module', kind: 'skipped', detail: expect.stringMatching(/^crime_intel: not available/) }));
    // Asking the API directly is refused by the platform's rule too.
    const ghLicence = countries.gh.last!.ids.licence;
    expect((await http().post('/api/v1/global/entitlements').set(as(await h.staffToken('staff|commercial')))
      .send({ licence_id: ghLicence, module_code: 'media_monitoring', reason: 'Not available in Ghana' }).expect(409)).body.code).toBe('commercial.module_not_available_nationally');
  });

  it('registrations are planned in each country\'s own regions; another country\'s location is refused', async () => {
    const commercial = await h.staffToken('staff|commercial');
    for (const c of [countries.us, countries.gh, countries.ug]) {
      const reg = (await http().get(`/api/v1/global/deployment-registrations/${c.last!.ids.registration}`).set(as(commercial)).expect(200)).body.data;
      const regions = [c.cfg.environment.data_region, ...c.cfg.environment.processing_regions];
      // A backup region outside the environment's regions (Uganda's second provider, D-48) is the one location allowed outside them.
      const backup = (c.cfg.environment.configuration as { residency?: { backup_region?: string | null } }).residency?.backup_region ?? null;
      expect(reg).toMatchObject({ status: 'planned', technical_mode: 'shared_cloud', deployment_model: 'vendor_operated' });
      for (const loc of [...reg.data_storage_locations, ...reg.processing_locations]) expect(regions).toContain(loc);
      for (const loc of reg.backup_locations) expect([...regions, ...(backup ? [backup] : [])]).toContain(loc);
      if (backup && !regions.includes(backup)) expect(reg.transfer_mechanism).toEqual(expect.any(String));
      expect(reg.global_deployment_id).not.toBeNull();
    }
    const patch = (c: Country, body: object) => http().patch(`/api/v1/global/deployment-registrations/${c.last!.ids.registration}`).set(as(commercial)).send(body);
    // The United States prohibits transfers: a location outside the US is refused, Europe or Ghana's region alike.
    expect((await patch(countries.us, { data_storage_locations: ['eu-west-1'], reason: 'Try a European region' }).expect(422)).body.code).toBe('commercial.residency_violation');
    expect((await patch(countries.us, { backup_locations: ['af-south-1'], reason: 'Try the Ghana region' }).expect(422)).body.code).toBe('commercial.residency_violation');
    // Ghana allows transfers only with safeguards: a US location needs a documented transfer mechanism.
    expect((await patch(countries.gh, { backup_locations: ['us-east-1'], reason: 'Try a US region' }).expect(422)).body.code).toBe('commercial.transfer_mechanism_required');
    // Uganda allows transfers only with safeguards too: its backups abroad cannot drop their transfer mechanism.
    expect((await patch(countries.ug, { transfer_mechanism: null, reason: 'Try without the mechanism' }).expect(422)).body.code).toBe('commercial.transfer_mechanism_required');
    // Refused changes leave nothing behind: each registration's log holds only its registration.
    for (const c of [countries.us, countries.gh, countries.ug]) {
      expect(await q('SELECT change_type FROM commercial.deployment_registration_changes WHERE registration_id = $1', [c.last!.ids.registration])).toEqual([{ change_type: 'registered' }]);
    }
  });

  it('each national package holds only its own country', async () => {
    const admin = await h.staffToken('staff|admin');
    const us = (await http().get(`/api/v1/national/environments/${envId(countries.us)}/package`).set(as(admin)).expect(200)).body.data;
    const gh = (await http().get(`/api/v1/national/environments/${envId(countries.gh)}/package`).set(as(admin)).expect(200)).body.data;
    expect(us.jurisdictions.every((j: { code: string }) => j.code.startsWith('US'))).toBe(true);
    expect(gh.jurisdictions.every((j: { code: string }) => j.code.startsWith('GH'))).toBe(true);
    const ug = (await http().get(`/api/v1/national/environments/${envId(countries.ug)}/package`).set(as(admin)).expect(200)).body.data;
    expect(ug.jurisdictions.every((j: { code: string }) => j.code.startsWith('UG'))).toBe(true);
    expect([us.currency, gh.currency, ug.currency]).toEqual(['USD', 'GHS', 'UGX']);
    expect(ug.data_residency).toMatchObject({ cross_border_transfers: 'with_safeguards', data_region: 'contabo-de-1' });
    expect(ug.languages).toMatchObject({ default: 'en-UG', additional: ['sw'] });
    expect(ug.time_zones).toEqual(['Africa/Kampala']);
    expect(ug.service_availability.find((s: { module: string }) => s.module === 'media_monitoring').status).toBe('unavailable');
    expect(us.data_residency).toMatchObject({ cross_border_transfers: 'prohibited', data_region: 'us-east-1' });
    expect(gh.data_residency).toMatchObject({ cross_border_transfers: 'with_safeguards', data_region: 'af-south-1' });
    expect(us.security_requirements.mfa_required).toBe(true);
    expect(gh.service_availability.find((s: { module: string }) => s.module === 'media_monitoring').status).toBe('unavailable');
    expect(us.service_availability.find((s: { module: string }) => s.module === 'media_monitoring').status).toBe('restricted');
  });

  it('the residency rule is checked by the tool before the API, for a pilot that breaks it', async () => {
    const c = countries.us;
    const bad: PilotDefinition = JSON.parse(JSON.stringify(c.pilot));
    bad.customer.legal_name = 'Second US pilot customer';
    bad.customer.owner_email = 'second-owner@us-pilot.example';
    bad.contract.reference = 'PILOT-US-0002';
    bad.deployment.backup_locations = ['eu-west-1'];
    await expect(provision(c.cfg, bad, transport(), await tokens(c))).rejects.toMatchObject({ code: 'commercial.residency_violation' });
    expect(await q('SELECT 1 FROM organisation.tenants WHERE legal_name = $1', [bad.customer.legal_name])).toEqual([]);
  });
});

describe('licence terms (11 §4.3) through the API', () => {
  it('only commercial administrators read and record them; the same terms change nothing', async () => {
    const id = countries.us.last!.ids.licence;
    await http().get(`/api/v1/global/licences/${id}/terms`).set(as(await h.staffToken('staff|admin'))).expect(403);
    await http().get(`/api/v1/global/licences/${id}/terms`).set(as(await h.token(countries.us.ownerSub))).expect(401);
    const commercial = await h.staffToken('staff|commercial');
    const t = (await http().get(`/api/v1/global/licences/${id}/terms`).set(as(commercial)).expect(200)).body.data;
    const before = await counts();
    const { licence_id: _licence, tenant_id: _tenant, ...recorded } = t;
    const body = { ...recorded, reason: 'Same terms again' };
    await http().put(`/api/v1/global/licences/${id}/terms`).set(as(commercial)).send(body).expect(200);
    expect(await counts()).toEqual(before);
    await http().put(`/api/v1/global/licences/${id}/terms`).set(as(commercial)).send({ ...body, jurisdictions: ['US', 'US'] }).expect(400);
    const changed = await http().put(`/api/v1/global/licences/${id}/terms`).set(as(commercial)).send({ ...body, institutional_users: 30, reason: 'More pilot users' }).expect(200);
    expect(changed.body.data.institutional_users).toBe(30);
    expect((await q(`SELECT payload FROM events.outbox WHERE event_type = 'licence.entitlement.changed' ORDER BY occurred_at DESC LIMIT 1`))[0].payload)
      .toMatchObject({ licence_id: id, changed_fields: ['terms.institutional_users'] });
    await http().get('/api/v1/global/licences/00000000-0000-0000-0000-000000000000/terms').set(as(commercial)).expect(404);
  });
});
