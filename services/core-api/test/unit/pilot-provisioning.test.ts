import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkLicenceShape } from '../../../../packages/release-tools/src/licence';
import {
  canonical, diffEnvironment, licenceDocument, planInvitations, planJurisdictions, planModules, planProfiles, provision, residencyProblem,
  validateNationalConfig, validatePilot, type CatalogueModule, type NationalConfig, type PilotDefinition, type ProfileRow, type Transport,
} from '../../../../tools/pilot/provision';

// The planning logic of tools/pilot/provision.ts (M12): pure functions, no API.
const ROOT = join(__dirname, '../../../../tools/pilot');
const read = <T>(f: string): T => JSON.parse(readFileSync(join(ROOT, f), 'utf8')) as T;
const us = () => read<NationalConfig>('countries/us.json');
const gh = () => read<NationalConfig>('countries/gh.json');
const usPilot = () => read<PilotDefinition>('pilots/us-example.json');
const ghPilot = () => read<PilotDefinition>('pilots/gh-example.json');
const ug = () => read<NationalConfig>('countries/ug.json');
const ugPilot = () => read<PilotDefinition>('pilots/ug-example.json');

describe('the files', () => {
  it('the example countries, the template and the example pilots are valid', () => {
    expect(validateNationalConfig(us())).toEqual([]);
    expect(validateNationalConfig(gh())).toEqual([]);
    expect(validateNationalConfig(read('countries/TEMPLATE.json'))).toEqual([]);
    expect(validatePilot(usPilot(), us())).toEqual([]);
    expect(validatePilot(ghPilot(), gh())).toEqual([]);
    expect(validateNationalConfig(ug())).toEqual([]);
    expect(validatePilot(ugPilot(), ug())).toEqual([]);
  });

  it('the two example countries really differ', () => {
    const a = us().environment, b = gh().environment;
    for (const k of ['default_language', 'default_currency', 'data_region', 'cross_border_transfers'] as const) expect(a[k]).not.toEqual(b[k]);
    expect(a.time_zones.some((z) => b.time_zones.includes(z))).toBe(false);
  });

  it('every rule is a draft for counsel, never a conclusion', () => {
    for (const c of [us(), gh(), ug()]) {
      for (const p of c.jurisdiction_profiles) expect(p.rules).toMatchObject({ counsel_review_required: true, review_status: 'pending_counsel_review' });
    }
    const bad = us();
    bad.jurisdiction_profiles[0]!.rules = { requirement_area: 'x' };
    expect(validateNationalConfig(bad)).toContainEqual(expect.stringMatching(/counsel_review_required/));
  });

  it('a pilot must match its country, never names a currency and lists known jurisdictions and workspaces', () => {
    expect(validatePilot(usPilot(), gh())).toEqual(expect.arrayContaining([expect.stringMatching(/the pilot is for US, the national configuration for GH/),
      expect.stringMatching(/US is not a jurisdiction/), expect.stringMatching(/us-shared-1 is not a platform deployment/)]));
    const p = usPilot() as PilotDefinition & { contract: { currency?: string } };
    p.contract.currency = 'EUR';
    p.administrators.push({ email: 'x@example.test', role_code: 'client_admin', workspace: 'Nowhere' });
    p.contract.term_end = p.contract.term_start;
    expect(validatePilot(p, us())).toEqual(expect.arrayContaining([expect.stringMatching(/currency is not set in a pilot/),
      expect.stringMatching(/workspace Nowhere is not listed/), expect.stringMatching(/term_end must be after term_start/)]));
  });

  it('a configuration needs a currency, time zones and jurisdictions whose parents exist', () => {
    const c = us() as unknown as { environment: Record<string, unknown>; jurisdictions: { code: string; parent?: string }[] };
    delete c.environment.default_currency;
    c.environment.time_zones = [];
    c.jurisdictions.push({ code: 'X1', parent: 'NOPE' } as never);
    const p = validateNationalConfig(c);
    expect(p).toEqual(expect.arrayContaining([expect.stringMatching(/default_currency/), expect.stringMatching(/time_zones needs at least one/),
      expect.stringMatching(/parent NOPE is not listed/)]));
  });

  it('the tool holds no country: no country, currency, region, language or time zone in its code', () => {
    const src = readFileSync(join(ROOT, 'provision.ts'), 'utf8');
    for (const literal of ['US', 'GH', 'UG', 'USD', 'GHS', 'UGX', 'EUR', 'en-US', 'en-GB', 'en-UG', 'us-east-1', 'us-west-2', 'af-south-1', 'ug-incountry-1', 'America/', 'Africa/']) {
      expect(src).not.toMatch(new RegExp(`['"\`]${literal.replace('/', '\\/')}`));
    }
  });
});

// Milestone M14: Ghana prepared as the candidate second launch country
// (docs/pilot/launch-gh.md, docs/pilot/backup-locations.md).
describe('Ghana (M14)', () => {
  const variant = () => read<NationalConfig>('countries/gh-backup-abroad.example.json');

  it('uses the English (Ghana) language pack of migration 0029 as its default language', () => {
    expect(gh().environment.default_language).toBe('en-GH');
    expect(us().environment.default_language).toBe('en-US');
  });

  it('the prepared backup-abroad variant is a valid national configuration, and the default file is unchanged in residency', () => {
    expect(validateNationalConfig(variant())).toEqual([]);
    expect(validatePilot(ghPilot(), variant())).toEqual([]);
    const residency = (c: NationalConfig) => (c.environment.configuration as { residency: Record<string, unknown> }).residency;
    expect(residency(gh()).backup_region).toBeNull();
    expect(residency(variant()).backup_region).toEqual(expect.any(String));
    // The variant changes only the backup decision: same regions, transfer setting, rules and availability.
    const strip = (c: NationalConfig) => {
      const x = JSON.parse(JSON.stringify(c)) as Record<string, unknown> & { environment: { configuration: Record<string, unknown> } };
      delete x.revision; delete x.change_reason;
      delete x.environment.configuration.residency;
      return canonical(x);
    };
    expect(strip(variant())).toEqual(strip(gh()));
    for (const k of ['data_region', 'processing_regions', 'ai_processing_regions', 'cross_border_transfers'] as const) {
      expect(variant().environment[k]).toEqual(gh().environment[k]);
    }
    // The backup region is not added to the environment's regions: it stays a transfer.
    const backup = residency(variant()).backup_region as string;
    expect([variant().environment.data_region, ...variant().environment.processing_regions]).not.toContain(backup);
  });

  it('the backup options have the consequences docs/pilot/backup-locations.md describes', () => {
    const d = ghPilot().deployment;
    // Option A (as in the example pilot): backups in the data region. The database's residency rule accepts it,
    // but the Terraform contract refuses a vendor-operated deployment whose backups are all in its data locations.
    expect(d.deployment_model).toBe('vendor_operated');
    expect(d.backup_locations.every((x) => d.data_storage_locations.includes(x))).toBe(true);
    expect(residencyProblem(gh().environment, d)).toBeNull();
    // Option B: a second region abroad needs a documented transfer mechanism on the registration.
    const backup = (variant().environment.configuration as { residency: { backup_region: string } }).residency.backup_region;
    const abroad = { ...d, backup_locations: [backup] };
    expect(residencyProblem(variant().environment, abroad)).toEqual({ code: 'commercial.transfer_mechanism_required', outside: [backup] });
    expect(residencyProblem(variant().environment, { ...abroad, transfer_mechanism: 'Documented transfer mechanism, reference to counsel\'s record' })).toBeNull();
    expect(validatePilot({ ...ghPilot(), deployment: { ...abroad, transfer_mechanism: 'Documented transfer mechanism' } }, variant())).toEqual([]);
    // Were transfers prohibited, no mechanism would help.
    expect(residencyProblem({ ...variant().environment, cross_border_transfers: 'prohibited' }, { ...abroad, transfer_mechanism: 'Documented transfer mechanism' }))
      .toEqual({ code: 'commercial.residency_violation', outside: [backup] });
  });
});

describe('planning', () => {
  it('environment: shared settings are patched; residency is fixed once active', () => {
    const want = us().environment;
    const current = { ...want, status: 'pending_validation', time_zones: ['America/New_York'], configuration: { ...want.configuration } };
    expect(diffEnvironment(current, want)).toEqual({ changes: { time_zones: want.time_zones }, fixed: [] });
    // Key order of jsonb does not count as a change.
    const reordered = { ...want, status: 'active', security_requirements: Object.fromEntries(Object.entries(want.security_requirements).reverse()) };
    expect(diffEnvironment(reordered, want)).toEqual({ changes: {}, fixed: [] });
    expect(diffEnvironment({ ...want, status: 'active', data_region: 'elsewhere' }, want)).toEqual({ changes: {}, fixed: ['data_region'] });
    expect(diffEnvironment({ ...want, status: 'pending_validation', data_region: 'elsewhere' }, want).changes).toEqual({ data_region: want.data_region });
    expect(canonical({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe(canonical({ a: [2, { c: 2, d: 1 }], b: 1 }));
  });

  it('jurisdictions: parents first, existing ones left, differences reported', () => {
    const desired = [{ code: 'C', name: 'C', level: 'region', parent: 'B' }, { code: 'B', name: 'B', level: 'state', parent: 'A' }, { code: 'A', name: 'A', level: 'national' }];
    expect(planJurisdictions([], desired).create.map((j) => j.code)).toEqual(['A', 'B', 'C']);
    const existing = [{ id: '1', code: 'A', name: 'A', level: 'national', parent_id: null }, { id: '2', code: 'B', name: 'Renamed', level: 'state', parent_id: '1' }];
    expect(planJurisdictions(existing, desired)).toEqual({ create: [desired[0]], differ: ['B'] });
  });

  it('rules: a draft is created once, updated while a draft, and left alone once submitted', () => {
    const ids = new Map([['XX', 'j1']]);
    const rules = { counsel_review_required: true, requirement_area: 'a' };
    const row = (over: Partial<ProfileRow>): ProfileRow => ({ id: 'p1', jurisdiction_id: 'j1', profile_type: 'privacy', version: 1, rules, review_status: 'draft',
      effective_from: null, effective_until: null, ...over });
    const desired = [{ jurisdiction: 'XX', profile_type: 'privacy', rules }, { jurisdiction: 'XX', profile_type: 'records', rules }];
    expect(planProfiles([], desired, ids).create).toHaveLength(2);
    expect(planProfiles([row({})], desired, ids)).toEqual({ create: [desired[1]], update: [], kept: [] });
    expect(planProfiles([row({ rules: { counsel_review_required: true } })], desired, ids).update).toEqual([{ id: 'p1', rules, key: 'XX/privacy' }]);
    expect(planProfiles([row({ review_status: 'draft', version: 1 }), row({ id: 'p2', version: 2, review_status: 'approved', rules: {} })], desired, ids).kept)
      .toEqual([{ key: 'XX/privacy', status: 'approved' }]);
  });

  const catalogue = new Map<string, CatalogueModule>([
    ['comms_ops', { id: 'm1', code: 'comms_ops', status: 'available', requires_legal_authorisation: false, barred_tenant_types: [], restricted_to_tenant_types: [], requires_platform_approval: false }],
    ['media_monitoring', { id: 'm2', code: 'media_monitoring', status: 'available', requires_legal_authorisation: false, barred_tenant_types: ['political_organisation'], restricted_to_tenant_types: [], requires_platform_approval: false }],
    ['crime_intel', { id: 'm3', code: 'crime_intel', status: 'available', requires_legal_authorisation: true, barred_tenant_types: ['political_organisation'], restricted_to_tenant_types: [], requires_platform_approval: false }],
    ['own_mention_monitoring', { id: 'm4', code: 'own_mention_monitoring', status: 'available', requires_legal_authorisation: false, barred_tenant_types: [],
      restricted_to_tenant_types: ['political_organisation'], requires_platform_approval: true }],
  ]);

  it('modules: only where the country makes them available and the customer\'s category may hold them', () => {
    const availability = new Map([['comms_ops', 'available'], ['media_monitoring', 'restricted'], ['crime_intel', 'unavailable'], ['own_mention_monitoring', 'restricted']]);
    const base = { availability, catalogue, approvedAddons: new Set<string>(), existing: [] };
    const gov = planModules({ ...base, wanted: ['comms_ops', 'media_monitoring', 'crime_intel', 'own_mention_monitoring', 'nope'], tenantType: 'government' });
    expect(gov.activate.map((m) => m.code)).toEqual(['comms_ops', 'media_monitoring']);
    expect(gov.skipped.map((s) => s.module)).toEqual(['crime_intel', 'own_mention_monitoring', 'nope']);
    const party = planModules({ ...base, wanted: ['media_monitoring', { code: 'own_mention_monitoring', charge: { amount_minor: 100, currency: 'XXX', period: 'monthly' } }], tenantType: 'political_organisation' });
    expect(party.activate).toEqual([]);
    expect(party.skipped.map((s) => s.reason)).toEqual([expect.stringMatching(/barred/), expect.stringMatching(/add-on approval/)]);
    const approved = planModules({ ...base, approvedAddons: new Set(['own_mention_monitoring']), wanted: [{ code: 'own_mention_monitoring', charge: { amount_minor: 100, currency: 'XXX', period: 'monthly' } }], tenantType: 'political_organisation' });
    expect(approved.activate).toEqual([{ code: 'own_mention_monitoring', charge: { amount_minor: 100, currency: 'XXX', period: 'monthly' } }]);
    // Already there: left alone, including a module staff switched off.
    const again = planModules({ ...base, wanted: ['comms_ops', 'media_monitoring'], tenantType: 'government',
      existing: [{ module_code: 'comms_ops', workspace_id: null, enabled: true }, { module_code: 'media_monitoring', workspace_id: null, enabled: false }] });
    expect(again).toEqual({ activate: [], present: ['comms_ops'], skipped: [{ module: 'media_monitoring', reason: expect.stringMatching(/switched off/) }] });
    // A country that makes it unavailable: never attempted.
    expect(planModules({ ...base, availability: new Map([['media_monitoring', 'unavailable']]), wanted: ['media_monitoring'], tenantType: 'government' }).activate).toEqual([]);
  });

  it('residency follows each country\'s rule', () => {
    const d = usPilot().deployment;
    expect(residencyProblem(us().environment, d)).toBeNull();
    expect(residencyProblem(us().environment, { ...d, backup_locations: ['eu-west-1'] })).toEqual({ code: 'commercial.residency_violation', outside: ['eu-west-1'] });
    expect(residencyProblem(us().environment, { ...d, ai_processing_locations: ['af-south-1'] })).toEqual({ code: 'commercial.residency_violation', outside: ['af-south-1'] });
    const c = ghPilot().deployment;
    expect(residencyProblem(gh().environment, c)).toBeNull();
    expect(residencyProblem(gh().environment, { ...c, backup_locations: ['us-east-1'] })).toEqual({ code: 'commercial.transfer_mechanism_required', outside: ['us-east-1'] });
    expect(residencyProblem(gh().environment, { ...c, backup_locations: ['us-east-1'], transfer_mechanism: 'Documented safeguards' })).toBeNull();
    expect(residencyProblem({ ...gh().environment, cross_border_transfers: 'permitted' }, { ...c, backup_locations: ['us-east-1'] })).toBeNull();
  });

  it('invitations are sent once, again only after expiry or revocation', () => {
    const ws = new Map([['Comms', 'w1']]);
    const want = [{ email: 'A@x.test', role_code: 'tenant_operator' }, { email: 'b@x.test', role_code: 'client_admin', workspace: 'Comms' }];
    expect(planInvitations([], want, ws)).toEqual([{ email: 'a@x.test', role_code: 'tenant_operator' }, { email: 'b@x.test', role_code: 'client_admin', workspace_id: 'w1' }]);
    expect(planInvitations([{ email: 'a@x.test', role_code: 'tenant_operator', workspace_id: null, status: 'accepted' },
      { email: 'b@x.test', role_code: 'client_admin', workspace_id: 'w1', status: 'expired' }], want, ws)).toEqual([{ email: 'b@x.test', role_code: 'client_admin', workspace_id: 'w1' }]);
    expect(() => planInvitations([], want, new Map())).toThrow(/workspace Comms does not exist/);
  });

  it('the licence document is what packages/release-tools signs', () => {
    const l = { id: '0b2f7a4e-0000-4000-8000-000000000001', tenant_id: '0b2f7a4e-0000-4000-8000-000000000002', contract_id: '0b2f7a4e-0000-4000-8000-000000000003',
      licence_model: 'subscription', edition: 'institutional', licensed_entity: 'Example', term_months: 12, term_start: '2027-01-04', term_end: '2028-01-04', exclusive: false, transferable: false };
    const doc = licenceDocument(l, { ...usPilot().licence.terms, affiliates: [] }, ['comms_ops', 'analytics'], '2026-12-22T10:00:00Z');
    expect(checkLicenceShape(doc)).toEqual([]);
    expect(doc).toMatchObject({ modules: ['analytics', 'comms_ops'], jurisdictions: ['US'], deployment_model: 'vendor_operated', term_end: '2028-01-04' });
  });
});

describe('a dry run', () => {
  it('reads only, and stops where nothing exists yet', async () => {
    const calls: string[] = [];
    const t: Transport = { async request(method, path) {
      calls.push(`${method} ${path}`);
      return { status: 200, body: { data: [], meta: { next_cursor: null } } };
    } };
    const r = await provision(us(), usPilot(), t, { admin: 'a', commercial: 'c' }, { dryRun: true });
    expect(calls.every((c) => c.startsWith('GET '))).toBe(true);
    expect(r.outcome).toBe('blocked');
    expect(r.actions.filter((a) => a.kind === 'create').map((a) => a.step)).toEqual(expect.arrayContaining(['country', 'platform deployment', 'environment', 'jurisdiction', 'rules']));
  });

  it('refuses a pilot that breaks residency before any call', async () => {
    const calls: string[] = [];
    const t: Transport = { async request(method, path) { calls.push(`${method} ${path}`); return { status: 200, body: { data: [] } }; } };
    const p = usPilot();
    p.deployment.data_storage_locations = ['eu-west-1'];
    await expect(provision(us(), p, t, { admin: 'a', commercial: 'c' })).rejects.toMatchObject({ code: 'commercial.residency_violation' });
    expect(calls).toEqual([]);
  });

  it('names a missing route instead of working around it', async () => {
    const t: Transport = { async request(method, path) {
      if (path.includes('/terms')) return { status: 404, body: { code: 'request.not_found' } };
      const lists: Record<string, unknown[]> = {
        '/api/v1/global/countries': [{ id: 'c1', iso_code: 'US', status: 'supported' }],
        '/api/v1/global/deployments': [{ id: 'd1', code: 'us-shared-1', deployment_mode: 'shared_cloud', region: 'us-east-1', status: 'active' }],
        '/api/v1/national/environments': [{ id: 'e1', country_code: 'US', ...us().environment, status: 'active', configuration_version: 3 }],
        '/api/v1/global/tenants': [{ id: 't1', legal_name: usPilot().customer.legal_name, national_environment_id: 'e1', tenant_type: 'government', edition: 'institutional', status: 'active' }],
        '/api/v1/global/contracts': [{ id: 'k1', reference: 'PILOT-US-0001', contract_type: 'pilot', currency: 'USD', status: 'active', term_start: '2027-01-04', term_end: '2027-07-04' }],
        '/api/v1/global/licences': [{ id: '0b2f7a4e-0000-4000-8000-0000000000aa', contract_id: 'k1', status: 'active', licence_model: 'subscription', edition: 'institutional',
          licensed_entity: usPilot().licence.licensed_entity, term_start: '2027-01-04', term_months: 12 }],
      };
      if (method === 'GET' && path.includes('/package')) return { status: 200, body: { data: { platform_availability: [], service_availability: [] } } };
      const key = path.split('?')[0]!;
      return { status: 200, body: { data: lists[key] ?? [], meta: { next_cursor: null } } };
    } };
    await expect(provision(us(), usPilot(), t, { admin: 'a', commercial: 'c' }, { dryRun: true }))
      .rejects.toMatchObject({ code: 'pilot.route_missing', message: expect.stringContaining('GET /api/v1/global/licences/{id}/terms') });
  });
});

// Milestone M18: Uganda, the first launch country chosen by the owner (D-32;
// docs/pilot/launch-ug.md). Uganda is data like any other country.
describe('Uganda (M18)', () => {
  it('follows its own file: English (Uganda) of migration 0039, Swahili listed, UGX, Africa/Kampala', () => {
    const e = ug().environment;
    expect(e.default_language).toBe('en-UG');
    expect(e.additional_languages).toContain('sw');
    expect(e.default_currency).toBe('UGX');
    expect(e.time_zones).toEqual(['Africa/Kampala']);
    expect(ug().country.iso_code).toBe('UG');
  });

  it('differs from the other example countries in language, currency, time zone and data region', () => {
    for (const other of [us(), gh()]) {
      const a = ug().environment, b = other.environment;
      for (const k of ['default_language', 'default_currency', 'data_region'] as const) expect(a[k]).not.toEqual(b[k]);
      expect(a.time_zones.some((z) => b.time_zones.includes(z))).toBe(false);
    }
  });

  it('every intelligence module stays unavailable until counsel has reviewed, and Facebook is not offered', () => {
    const mods = Object.fromEntries(ug().service_availability.map((m) => [m.module, m.status]));
    for (const m of ['media_monitoring', 'psi', 'threat_detection', 'evidence', 'crime_intel', 'own_mention_monitoring']) expect(mods[m]).toBe('unavailable');
    const fb = ug().platform_availability.find((p) => p.platform === 'facebook');
    expect(fb?.status).toBe('unavailable');
    expect(ug().platform_availability.some((p) => p.status === 'verified_available')).toBe(false);
    // The example pilot asks only for modules the country makes available.
    const offered = new Set(ug().service_availability.filter((m) => m.status !== 'unavailable').map((m) => m.module));
    for (const m of ugPilot().modules) expect(offered.has(typeof m === 'string' ? m : m.code)).toBe(true);
  });

  it('the owner\'s locations (D-48): data at one provider, backups at another outside the regions, AI off until chosen', () => {
    const e = ug().environment;
    const residency = (e.configuration as { residency: Record<string, unknown> }).residency;
    expect(residency.backup_region).toEqual(expect.any(String));
    expect(residency.transfer_mechanism_required).toBe(true);
    // The backup region is outside the environment's regions, so it is a transfer, never a processing location.
    expect([e.data_region, ...e.processing_regions]).not.toContain(residency.backup_region);
    expect(e.ai_processing_regions).toEqual([]);
    expect(String(residency.note)).toMatch(/provisional/);
    // The example pilot keeps its backups there: refused until counsel's transfer mechanism is recorded, accepted with one.
    expect(ugPilot().deployment.backup_locations).toEqual([residency.backup_region]);
    expect(residencyProblem(e, ugPilot().deployment)).toEqual({ code: 'commercial.transfer_mechanism_required', outside: [residency.backup_region] });
    expect(residencyProblem(e, { ...ugPilot().deployment, transfer_mechanism: 'The mechanism counsel advises (example text)' })).toBeNull();
    expect(residencyProblem({ ...e, cross_border_transfers: 'prohibited' }, { ...ugPilot().deployment, transfer_mechanism: 'Any' }))
      .toEqual(expect.objectContaining({ code: 'commercial.residency_violation' }));
  });

  it('a Uganda pilot does not validate against another country, and the other pilots not against Uganda', () => {
    expect(validatePilot(ugPilot(), gh())).toEqual(expect.arrayContaining([expect.stringMatching(/the pilot is for UG, the national configuration for GH/)]));
    expect(validatePilot(usPilot(), ug())).toEqual(expect.arrayContaining([expect.stringMatching(/the pilot is for US, the national configuration for UG/)]));
  });
});
