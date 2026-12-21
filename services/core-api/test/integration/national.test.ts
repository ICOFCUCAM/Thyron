import request from 'supertest';
import { startHarness, type Harness } from './harness';

// Milestone M3: the national configuration engine through the API (F-001).
let h: Harness;
const TESTLAND = 'e0000000-0000-0000-0000-000000000001';
const ADMIN = '99999999-0000-0000-0000-000000000001';
const ADMIN_2 = '99999999-0000-0000-0000-000000000011';
const NO_ADMIN = '99999999-0000-0000-0000-000000000021';
let NO: string;           // Norway's environment, created through the API
let linkedin: string;
let crimeIntel: string;
let analytics: string;

beforeAll(async () => {
  h = await startHarness({ staff: true });
  await h.admin.query(`
    INSERT INTO global.countries (iso_code, name, status) VALUES ('NO', 'Norway', 'supported'), ('UG', 'Uganda', 'supported'), ('XQ', 'Pendingland', 'pending');
    INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
      ('${ADMIN_2}', 'staff|admin-2', 'Second Admin', 'human', 'platform_super_admin', 'active');
    INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status, environment_id) VALUES
      ('99999999-0000-0000-0000-000000000022', 'staff|zz-admin', 'Testland administrator', 'human', 'national_admin', 'active', '${TESTLAND}');`);
  const ids = await h.admin.query(`SELECT (SELECT id FROM global.platforms WHERE code = 'linkedin') AS l,
    (SELECT id FROM global.service_modules WHERE code = 'crime_intel') AS c, (SELECT id FROM global.service_modules WHERE code = 'analytics') AS a`);
  ({ l: linkedin, c: crimeIntel, a: analytics } = ids.rows[0]);
});
afterAll(async () => { await h?.close(); });

const http = () => request(h.app.getHttpServer());
const as = (t: string) => ({ Authorization: `Bearer ${t}` });
const admin = () => h.staffToken('staff|admin');
const admin2 = () => h.staffToken('staff|admin-2');
const operator = () => h.staffToken('staff|operator');
const noAdmin = () => h.staffToken('staff|no-admin');
const zzAdmin = () => h.staffToken('staff|zz-admin');
const env = (path = '') => `/api/v1/national/environments/${NO}${path}`;
const versions = async () => (await h.admin.query('SELECT version, change_reason FROM national.configuration_versions WHERE environment_id = $1 ORDER BY version', [NO])).rows;

describe('language packs', () => {
  it('customers see packs that are not withdrawn; staff and national administrators see them too', async () => {
    const c = await http().get('/api/v1/global/language-packs?limit=200').set(as(await h.token('idp|owner-a'))).expect(200);
    expect(c.body.data.map((p: { code: string }) => p.code)).toEqual(expect.arrayContaining(['en', 'nb', 'nn', 'fr-CM', 'sw']));
    const page = await http().get('/api/v1/global/language-packs?limit=2').set(as(await zzAdmin())).expect(200);
    expect(page.body.data).toHaveLength(2);
    const next = await http().get(`/api/v1/global/language-packs?limit=2&cursor=${page.body.meta.next_cursor}`).set(as(await zzAdmin())).expect(200);
    expect(next.body.data[0].code > page.body.data[1].code).toBe(true);
  });
});

describe('creating a national environment', () => {
  const body = {
    country_code: 'NO', name: 'Norway national', default_language: 'nb', additional_languages: ['nn'], time_zones: ['Europe/Oslo'],
    default_currency: 'NOK', data_region: 'eu-north', processing_regions: ['eu-north'], cross_border_transfers: 'with_safeguards',
    module_availability: [{ module_code: 'comms_ops', status: 'available' }], reason: 'Signed national agreement',
  };
  it('only a super administrator creates one; customers and national administrators cannot', async () => {
    expect((await http().post('/api/v1/national/environments').set(as(await h.token('idp|owner-a'))).send(body).expect(401)).body.code).toBe('auth.token_invalid');
    expect((await http().post('/api/v1/national/environments').set(as(await zzAdmin())).send(body).expect(403)).body.code).toBe('auth.role_required');
  });
  it('needs a reason, a supported country and usable language packs', async () => {
    const noReason = await http().post('/api/v1/national/environments').set(as(await admin())).send({ ...body, reason: undefined }).expect(400);
    expect(noReason.body.errors.map((e: { field: string }) => e.field)).toEqual(['/reason']);
    expect((await http().post('/api/v1/national/environments').set(as(await admin())).send({ ...body, country_code: 'XQ' }).expect(409)).body.code)
      .toBe('national.country_not_supported');
    const lang = await http().post('/api/v1/national/environments').set(as(await admin())).send({ ...body, country_code: 'UG', default_language: 'sw' }).expect(409);
    expect(lang.body.code).toBe('national.language_unavailable');
  });
  it('creates it pending validation, as configuration version 1 with its reason, audited and announced', async () => {
    const r = await http().post('/api/v1/national/environments').set(as(await admin())).send(body).expect(201);
    NO = r.body.data.id;
    expect(r.headers.location).toBe(`/api/v1/national/environments/${NO}`);
    expect(r.body.data).toMatchObject({ country_code: 'NO', status: 'pending_validation', configuration_version: 1, default_language: 'nb',
      additional_languages: ['nn'], cross_border_transfers: 'with_safeguards', data_region: 'eu-north' });
    expect(await versions()).toEqual([{ version: 1, change_reason: 'Signed national agreement' }]);
    const ev = await h.admin.query(`SELECT payload, tenant_id FROM events.outbox WHERE event_type = 'national.environment.created' AND aggregate_id = $1`, [NO]);
    expect(ev.rows[0]).toMatchObject({ tenant_id: null, payload: { environment_id: NO, status: 'pending_validation', default_language: 'nb' } });
    const audit = await h.admin.query(`SELECT tenant_id, actor_id, details->>'reason' AS reason FROM compliance.audit_events WHERE action = 'national.environment.created' AND object_id = $1`, [NO]);
    expect(audit.rows).toEqual([{ tenant_id: null, actor_id: ADMIN, reason: 'Signed national agreement' }]);
    await h.admin.query(`INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status, environment_id)
      VALUES ('${NO_ADMIN}', 'staff|no-admin', 'Norway administrator', 'human', 'national_admin', 'active', '${NO}')`);
  });
});

describe('a national administrator works only in its own country', () => {
  it('lists and reads only its own environment; any other answers 404', async () => {
    const list = await http().get('/api/v1/national/environments').set(as(await noAdmin())).expect(200);
    expect(list.body.data.map((e: { id: string }) => e.id)).toEqual([NO]);
    expect((await http().get(`/api/v1/national/environments/${TESTLAND}`).set(as(await noAdmin())).expect(404)).body.code).toBe('request.not_found');
    await http().patch(`/api/v1/national/environments/${TESTLAND}`).set(as(await noAdmin())).send({ name: 'Taken over', reason: 'Not allowed here' }).expect(404);
    await http().get(env()).set(as(await zzAdmin())).expect(404);
    const all = await http().get('/api/v1/national/environments').set(as(await operator())).expect(200);
    expect(all.body.data.map((e: { id: string }) => e.id)).toEqual(expect.arrayContaining([NO, TESTLAND]));
  });
  it('changes national settings; one request is one new version', async () => {
    const r = await http().patch(env()).set(as(await noAdmin()))
      .send({ additional_languages: ['nn', 'en'], security_requirements: { session_timeout_minutes: 30, phishing_resistant_mfa: true }, reason: 'Add English, tighten sessions' })
      .expect(200);
    expect(r.body.data).toMatchObject({ configuration_version: 2, additional_languages: ['nn', 'en'], security_requirements: { session_timeout_minutes: 30 } });
    expect((await versions()).map((v) => v.version)).toEqual([1, 2]);
    const ev = await h.admin.query(`SELECT payload FROM events.outbox WHERE event_type = 'national.configuration.updated' AND aggregate_id = $1`, [NO]);
    expect(ev.rows.map((e) => e.payload)).toEqual([{ environment_id: NO, configuration_version: 2, changed_by: NO_ADMIN, change_reason: 'Add English, tighten sessions' }]);
  });
  it('cannot change residency or hosting, and security can only get stricter', async () => {
    expect((await http().patch(env()).set(as(await noAdmin())).send({ data_region: 'us-east', reason: 'Move the data' }).expect(403)).body.code).toBe('auth.role_required');
    const weak = await http().patch(env()).set(as(await noAdmin())).send({ security_requirements: { session_timeout_minutes: 1 }, reason: 'Too short' }).expect(409);
    expect(weak.body.code).toBe('rule.violated');
    expect((await http().patch(env()).set(as(await noAdmin())).send({ default_language: 'xx', reason: 'Not mine' }).expect(403)).body.code).toBe('auth.role_required');
  });
  it('platform operators may read but not change', async () => {
    await http().get(env()).set(as(await operator())).expect(200);
    expect((await http().patch(env()).set(as(await operator())).send({ name: 'X', reason: 'Not permitted' }).expect(403)).body.code).toBe('auth.role_required');
  });
});

describe('availability', () => {
  it('records who verified a platform; each change is a new version', async () => {
    const r = await http().put(env(`/platforms/${linkedin}`)).set(as(await noAdmin())).send({ status: 'verified_available', reason: 'Verified with the platform' }).expect(200);
    expect(r.body.data).toMatchObject({ platform_code: 'linkedin', status: 'verified_available', verified_by: NO_ADMIN });
    expect(r.body.data.verified_at).not.toBeNull();
    const m = await http().put(env(`/modules/${analytics}`)).set(as(await noAdmin())).send({ status: 'available', reason: 'Analytics licensed nationally' }).expect(200);
    expect(m.body.data).toMatchObject({ module_code: 'analytics', status: 'available' });
    expect((await versions()).map((v) => v.version)).toEqual([1, 2, 3, 4]);
  });
  it('a module that needs legal authorisation needs an approved intelligence-law profile', async () => {
    const r = await http().put(env(`/modules/${crimeIntel}`)).set(as(await admin())).send({ status: 'available', reason: 'Requested by the ministry' }).expect(409);
    expect(r.body.code).toBe('national.legal_basis_required');
  });
});

describe('rules registry and activation', () => {
  let jurisdiction: string;
  let dataProtection: string;
  it('adds the national jurisdiction', async () => {
    const r = await http().post(env('/jurisdictions')).set(as(await noAdmin())).send({ code: 'NO', name: 'Norway', level: 'national', reason: 'National jurisdiction' }).expect(201);
    jurisdiction = r.body.data.id;
    const list = await http().get(env('/jurisdictions')).set(as(await noAdmin())).expect(200);
    expect(list.body.data.map((j: { code: string }) => j.code)).toEqual(['NO']);
  });
  it('the national administrator drafts, edits and submits the rules', async () => {
    const d = await http().post(env('/rules')).set(as(await noAdmin()))
      .send({ jurisdiction_id: jurisdiction, profile_type: 'data_protection', rules: { law: 'Personopplysningsloven' }, effective_from: '2026-01-01', reason: 'First draft' }).expect(201);
    dataProtection = d.body.data.id;
    expect(d.body.data).toMatchObject({ review_status: 'draft', version: 1, created_by: NO_ADMIN, effective_from: '2026-01-01' });
    await http().patch(env(`/rules/${dataProtection}`)).set(as(await noAdmin())).send({ rules: { law: 'Personopplysningsloven', gdpr: true }, reason: 'Add GDPR' }).expect(200);
    const s = await http().post(env(`/rules/${dataProtection}/submit`)).set(as(await noAdmin())).send({ reason: 'Ready for counsel' }).expect(200);
    expect(s.body.data.review_status).toBe('under_review');
    const edit = await http().patch(env(`/rules/${dataProtection}`)).set(as(await noAdmin())).send({ rules: {}, reason: 'Change after submission' }).expect(409);
    expect(edit.body.code).toBe('rule.violated');
  });
  it('the national administrator cannot approve; activation waits for approved rules', async () => {
    expect((await http().post(env(`/rules/${dataProtection}/review`)).set(as(await noAdmin())).send({ decision: 'approve', reviewed_by: 'Counsel', reason: 'Self approval' })
      .expect(403)).body.code).toBe('auth.role_required');
    const a = await http().post(env('/activate')).set(as(await admin())).send({ reason: 'Go live' }).expect(409);
    expect(a.body.code).toBe('national.no_approved_profile');
  });
  it('approval needs the counsel, and a second person', async () => {
    const noCounsel = await http().post(env(`/rules/${dataProtection}/review`)).set(as(await admin())).send({ decision: 'approve', reason: 'Approve' }).expect(400);
    expect(noCounsel.body.errors[0].field).toBe('/reviewed_by');
    const p = await http().post(env('/rules')).set(as(await admin())).send({ jurisdiction_id: jurisdiction, profile_type: 'privacy', rules: {}, effective_from: '2026-01-01', reason: 'Privacy draft' }).expect(201);
    await http().post(env(`/rules/${p.body.data.id}/submit`)).set(as(await admin())).send({ reason: 'For review' }).expect(200);
    const self = await http().post(env(`/rules/${p.body.data.id}/review`)).set(as(await admin())).send({ decision: 'approve', reviewed_by: 'Counsel AS', reason: 'Own rules' }).expect(409);
    expect(self.body.code).toBe('national.second_person_required');
    const ret = await http().post(env(`/rules/${p.body.data.id}/review`)).set(as(await admin2())).send({ decision: 'return', reason: 'Needs the retention rules' }).expect(200);
    expect(ret.body.data.review_status).toBe('draft');
    const w = await http().post(env(`/rules/${p.body.data.id}/withdraw`)).set(as(await noAdmin())).send({ reason: 'Replaced by another draft' }).expect(200);
    expect(w.body.data.review_status).toBe('withdrawn');
  });
  it('approval records the counsel and the approver, makes a new version and is announced', async () => {
    const before = (await versions()).length;
    const r = await http().post(env(`/rules/${dataProtection}/review`)).set(as(await admin())).send({ decision: 'approve', reviewed_by: 'Advokatfirma Example AS', reason: 'Counsel approved' }).expect(200);
    expect(r.body.data).toMatchObject({ review_status: 'approved', reviewed_by: 'Advokatfirma Example AS', approved_by: ADMIN });
    expect((await versions()).length).toBe(before + 1);
    const ev = await h.admin.query(`SELECT payload FROM events.outbox WHERE event_type = 'national.rules.approved' AND aggregate_id = $1`, [dataProtection]);
    expect(ev.rows[0].payload).toMatchObject({ environment_id: NO, profile_type: 'data_protection', version: 1, reviewed_by: 'Advokatfirma Example AS' });
    const approved = await http().get(env('/rules?review_status=approved')).set(as(await noAdmin())).expect(200);
    expect(approved.body.data.map((p: { id: string }) => p.id)).toEqual([dataProtection]);
  });
  it('activates; residency is then fixed', async () => {
    const a = await http().post(env('/activate')).set(as(await admin())).send({ reason: 'Go live' }).expect(200);
    expect(a.body.data.status).toBe('active');
    const ev = await h.admin.query(`SELECT payload FROM events.outbox WHERE event_type = 'national.environment.status_changed' AND aggregate_id = $1`, [NO]);
    expect(ev.rows[0].payload).toMatchObject({ from: 'pending_validation', to: 'active', reason: 'Go live' });
    const fixed = await http().patch(env()).set(as(await admin())).send({ data_region: 'eu-west', reason: 'Move the data' }).expect(409);
    expect(fixed.body.code).toBe('national.residency_fixed');
  });
});

describe('the configuration package and its history', () => {
  it('exports the current package', async () => {
    const r = await http().get(env('/package')).set(as(await noAdmin())).expect(200);
    expect(r.body.data).toMatchObject({ country: { iso_code: 'NO' }, data_residency: { data_region: 'eu-north', cross_border_transfers: 'with_safeguards' } });
    expect(r.body.data.jurisdictions[0].approved_profiles).toEqual([expect.objectContaining({ type: 'data_protection', version: 1, effective_from: '2026-01-01' })]);
    expect(r.body.data.security_requirements).toMatchObject({ mfa_required: true, session_timeout_minutes: 30 });
  });
  it('lists versions newest first, in pages, each with its reason', async () => {
    const all = await versions();
    const p1 = await http().get(env('/configuration-versions?limit=2')).set(as(await noAdmin())).expect(200);
    expect(p1.body.data.map((v: { version: number }) => v.version)).toEqual([all.length, all.length - 1]);
    expect(p1.body.meta.has_more).toBe(true);
    const p2 = await http().get(env(`/configuration-versions?limit=2&cursor=${p1.body.meta.next_cursor}`)).set(as(await noAdmin())).expect(200);
    expect(p2.body.data[0].version).toBe(all.length - 2);
    expect(p1.body.data[0].change_reason.length).toBeGreaterThanOrEqual(5);
    await http().get(`/api/v1/national/environments/${TESTLAND}/configuration-versions`).set(as(await noAdmin())).expect(404);
  });
});

describe('suspension, resumption and retirement', () => {
  it('suspends and resumes through the status operation only', async () => {
    expect((await http().post(env('/status')).set(as(await noAdmin())).send({ status: 'suspended', reason: 'Not mine' }).expect(403)).body.code).toBe('auth.role_required');
    expect((await http().post(env('/status')).set(as(await admin())).send({ status: 'suspended', reason: 'Security review' }).expect(200)).body.data.status).toBe('suspended');
    const again = await http().post(env('/activate')).set(as(await admin())).send({ reason: 'Back again' }).expect(409);
    expect(again.body.detail).toBe('A suspended environment is resumed through the status operation.');
    expect((await http().post(env('/status')).set(as(await admin())).send({ status: 'active', reason: 'Review complete' }).expect(200)).body.data.status).toBe('active');
  });
  it('retirement is final', async () => {
    await http().post(env('/status')).set(as(await admin())).send({ status: 'retired', reason: 'Contract ended' }).expect(200);
    expect((await http().patch(env()).set(as(await admin())).send({ name: 'Again', reason: 'After retirement' }).expect(409)).body.code).toBe('rule.violated');
    await http().post(env('/status')).set(as(await admin())).send({ status: 'active', reason: 'Bring it back' }).expect(409);
  });
  it('every national change was audited in the platform chain', async () => {
    const r = await h.admin.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE tenant_id IS NOT NULL)::int AS tenant FROM compliance.audit_events WHERE action LIKE 'national.%'`);
    expect(r.rows[0].tenant).toBe(0);
    expect(r.rows[0].n).toBeGreaterThanOrEqual(15);
  });
});
