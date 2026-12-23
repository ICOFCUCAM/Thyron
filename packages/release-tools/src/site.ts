import { isObject, isTimestamp } from './canonical';

/**
 * The sovereignty verification kit (spec 10 §6.4): lets a customer check the
 * four sovereignty dimensions of spec 10 §6.1 on site, from a site
 * description that holds the deployment registration (as recorded in
 * commercial.deployment_registrations, migration 0004) and the facts
 * observed at the site.
 *
 * It is honest about what software can know:
 *  - it checks what is declared and what was observed, not the world;
 *  - an unobserved fact is "review" (needs a person), never "pass";
 *  - legal sovereignty is a declaration to record and have counsel review.
 *    Software cannot prove which foreign laws can compel the operator, so the
 *    legal dimension never passes on its own; it is "recorded" at best.
 */

export const SITE_FORMAT = 'thyron.site-description/1';

export type Dimension = 'data' | 'operational' | 'legal' | 'technical';
/** recorded: a declaration kept for the record, which software does not verify (legal items). */
export type Status = 'pass' | 'fail' | 'review' | 'recorded';
/** How a finding is known: from the declaration alone, from an observation, from a check this kit ran, or only a person can say. */
export type Basis = 'declared' | 'observed' | 'verified' | 'human';

export interface Finding { dimension: Dimension; status: Status; basis: Basis; check: string; detail: string }

export type DimensionStatus = 'pass' | 'fail' | 'review' | 'recorded';
export interface SiteReport {
  format: 'thyron.site-report/1';
  site: string | null;
  jurisdiction: string | null;
  checked_at: string;
  /** fail if any check failed; review if anything needs a person; pass only when every dimension passed and the legal declaration is recorded and reviewed. */
  overall: 'pass' | 'fail' | 'review' | 'invalid';
  dimensions: Record<Dimension, DimensionStatus>;
  findings: Finding[];
  errors: string[];
  notice: string;
}

export const LEGAL_NOTICE =
  'Legal sovereignty (whether a foreign law can compel the operator to disclose data or stop the service) cannot be verified by software. '
  + 'This kit records the operator\'s declaration and whether counsel has reviewed it; the conclusion is a legal one.';

/** Results of checks the kit ran itself (release bundle and licence), passed in by the caller. */
export interface KitChecks {
  bundle?: { valid: boolean; problems: string[]; version?: string };
  /** The bundle's signed image attestation (M15); given when the bundle carries images or an attestation. */
  images?: { present: boolean; valid: boolean; problems: string[]; images?: { name: string; digest: string }[] };
  licence?: { valid: boolean; reasons: string[]; warnings?: string[]; deploymentModel?: string; jurisdictions?: string[] };
}

const ROLES = ['data_storage', 'processing', 'backup', 'access', 'ai_processing', 'logs'] as const;
type Role = (typeof ROLES)[number];
const ROLE_FIELD: Record<Role, string | null> = {
  data_storage: 'data_storage_locations', processing: 'processing_locations', backup: 'backup_locations',
  access: 'access_locations', ai_processing: 'ai_processing_locations', logs: null,
};
const KEY_PURPOSES = ['database', 'object_storage', 'vault', 'backups'] as const;
const CUSTODIANS = ['customer', 'partner', 'vendor', 'cloud_provider'];
const MODES = ['shared_cloud', 'dedicated_cloud', 'private', 'hybrid'];
const MODELS = ['vendor_operated', 'customer_operated', 'hybrid'];
/** NFR-SE-09: just-in-time privileged access lasts at most four hours. */
export const MAX_JIT_HOURS = 4;

const strList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim() !== '');
const PRIVATE_ADDR = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|fd|fc|::1$)/i;

/** Checks a site description. Never throws; malformed input gives overall "invalid" with the errors. */
export function verifySite(input: unknown, kit: KitChecks = {}, at: Date = new Date()): SiteReport {
  const report: SiteReport = {
    format: 'thyron.site-report/1', site: null, jurisdiction: null, checked_at: at.toISOString(), overall: 'invalid',
    dimensions: { data: 'review', operational: 'review', legal: 'review', technical: 'review' }, findings: [], errors: [], notice: LEGAL_NOTICE,
  };
  try {
    const errors = validate(input);
    if (errors.length) { report.errors = errors; return report; }
    run(input as Record<string, unknown>, kit, at, report);
  } catch (e) {
    report.errors.push(`the site description could not be checked: ${(e as Error).message}`);
    report.overall = 'invalid';
    report.findings = [];
  }
  return report;
}

function validate(s: unknown): string[] {
  const e: string[] = [];
  if (!isObject(s)) return ['the site description is not a JSON object'];
  if (s.format !== SITE_FORMAT) e.push(`the site description format must be ${SITE_FORMAT}`);
  if (typeof s.jurisdiction !== 'string' || !/^[A-Z]{2}(-[A-Z0-9]{1,3})?$/.test(s.jurisdiction)) e.push('jurisdiction must be an ISO 3166 code such as KE or US-VA');
  if (!MODES.includes(s.technical_mode as string)) e.push(`technical_mode must be one of ${MODES.join(', ')}`);
  if (s.deployment_model !== undefined && !MODELS.includes(s.deployment_model as string)) e.push(`deployment_model must be one of ${MODELS.join(', ')}`);
  const r = s.registration;
  if (!isObject(r)) return [...e, 'registration (the deployment registration) is required'];
  for (const f of ['data_storage_locations', 'processing_locations', 'backup_locations', 'access_locations']) {
    if (!strList(r[f]) || r[f].length === 0) e.push(`registration.${f} must list at least one location (as the database requires)`);
  }
  if (r.ai_processing_locations !== undefined && !strList(r.ai_processing_locations)) e.push('registration.ai_processing_locations must be a list of locations');
  if (typeof r.customer_managed_keys !== 'boolean') e.push('registration.customer_managed_keys must be true or false');
  if (s.location_jurisdictions !== undefined && (!isObject(s.location_jurisdictions) || !Object.values(s.location_jurisdictions).every((x) => typeof x === 'string')))
    e.push('location_jurisdictions must map each location to a jurisdiction code');
  const o = s.observed;
  if (o !== undefined && !isObject(o)) e.push('observed must be an object');
  if (isObject(o)) {
    const lists: Record<string, (x: Record<string, unknown>) => string | null> = {
      endpoints: (x) => (typeof x.name !== 'string' ? 'has no name' : !ROLES.includes(x.role as Role) ? `role must be one of ${ROLES.join(', ')}` : typeof x.location !== 'string' ? 'has no location' : x.resolves_to !== undefined && !strList(x.resolves_to) ? 'resolves_to must be a list of addresses' : null),
      key_custody: (x) => (!KEY_PURPOSES.includes(x.purpose as never) ? `purpose must be one of ${KEY_PURPOSES.join(', ')}` : !CUSTODIANS.includes(x.custodian as string) ? `custodian must be one of ${CUSTODIANS.join(', ')}` : typeof x.location !== 'string' ? 'has no location' : null),
      vendor_access_grants: (x) => (typeof x.grantee !== 'string' ? 'has no grantee' : typeof x.standing !== 'boolean' ? 'standing must be true or false' : x.granted_at !== undefined && !isTimestamp(x.granted_at) ? 'granted_at must be a UTC timestamp' : x.expires_at !== undefined && x.expires_at !== null && !isTimestamp(x.expires_at) ? 'expires_at must be a UTC timestamp or null' : null),
      operators: (x) => (typeof x.organisation !== 'string' ? 'has no organisation' : typeof x.location !== 'string' ? 'has no location' : typeof x.cleared !== 'boolean' ? 'cleared must be true or false' : null),
      outbound_connections: (x) => (typeof x.destination !== 'string' ? 'has no destination' : typeof x.location !== 'string' ? 'has no location' : typeof x.purpose !== 'string' ? 'has no purpose' : null),
      ai_providers: (x) => (typeof x.name !== 'string' ? 'has no name' : typeof x.location !== 'string' ? 'has no location' : typeof x.self_hosted !== 'boolean' ? 'self_hosted must be true or false' : null),
    };
    for (const [k, fn] of Object.entries(lists)) {
      if (o[k] === undefined) continue;
      if (!Array.isArray(o[k])) { e.push(`observed.${k} must be a list`); continue; }
      (o[k] as unknown[]).forEach((x, i) => {
        const why = isObject(x) ? fn(x) : 'is not an object';
        if (why) e.push(`observed.${k}[${i}] ${why}`);
      });
    }
    for (const k of ['disconnected_operation_test', 'audit_chain_verification']) {
      const t = o[k];
      if (t !== undefined && !(isObject(t) && typeof t.passed === 'boolean' && isTimestamp(t.at))) e.push(`observed.${k} must be { "passed": true|false, "at": "<UTC timestamp>" }`);
    }
  }
  const l = s.legal;
  if (l !== undefined && !isObject(l)) e.push('legal must be an object');
  if (isObject(l)) {
    if (l.foreign_parent_jurisdictions !== undefined && !strList(l.foreign_parent_jurisdictions)) e.push('legal.foreign_parent_jurisdictions must be a list');
    if (l.review !== undefined && !(isObject(l.review) && typeof l.review.reviewed_by === 'string' && isTimestamp(l.review.reviewed_at))) e.push('legal.review must be { "reviewed_by": ..., "reviewed_at": "<UTC timestamp>" }');
  }
  return e;
}

function run(s: Record<string, unknown>, kit: KitChecks, at: Date, report: SiteReport) {
  const J = s.jurisdiction as string;
  const country = J.slice(0, 2);
  report.site = typeof s.site === 'string' ? s.site : null;
  report.jurisdiction = J;
  const reg = s.registration as Record<string, unknown>;
  const map = (s.location_jurisdictions ?? {}) as Record<string, string>;
  const obs = (s.observed ?? {}) as Record<string, unknown>;
  const add = (dimension: Dimension, status: Status, basis: Basis, check: string, detail: string) => report.findings.push({ dimension, status, basis, check, detail });

  /** The jurisdiction of a location: its mapping, or the location itself when it is a jurisdiction code. */
  const where = (loc: string): string | null => map[loc] ?? (/^[A-Z]{2}(-[A-Z0-9]{1,3})?$/.test(loc) ? loc : null);
  const inside = (loc: string): boolean | null => {
    const j = where(loc);
    if (j === null) return null;
    if (j === J) return true;
    if (j.slice(0, 2) !== country) return false;
    if (J.length === 2) return true; // a subdivision of the country
    return j.length === 2 ? null : false; // the site is one subdivision: a bare country code does not say which

  };
  const checkLocations = (dim: Dimension, label: string, locs: string[], basis: Basis) => {
    const outside = locs.filter((x) => inside(x) === false);
    const unknown = locs.filter((x) => inside(x) === null);
    if (outside.length) add(dim, 'fail', basis, label, `outside ${J}: ${outside.map((x) => `${x} (${where(x)})`).join(', ')}`);
    if (unknown.length) add(dim, 'review', basis, label, `cannot tell which jurisdiction ${unknown.join(', ')} is in; add it to location_jurisdictions`);
    if (!outside.length && !unknown.length) add(dim, 'pass', basis, label, locs.length ? `all in ${J}: ${locs.join(', ')}` : 'none declared');
  };

  // ---------------------------------------------------------------- data
  const declared = (role: Role) => (ROLE_FIELD[role] ? ((reg[ROLE_FIELD[role]!] as string[] | undefined) ?? []) : []);
  checkLocations('data', 'data storage locations (registration)', declared('data_storage'), 'declared');
  checkLocations('data', 'processing locations (registration)', declared('processing'), 'declared');
  checkLocations('data', 'backup locations (registration)', declared('backup'), 'declared');
  checkLocations('data', 'AI processing locations (registration)', declared('ai_processing'), 'declared');

  const endpoints = (obs.endpoints ?? []) as { name: string; role: Role; location: string; host?: string; resolves_to?: string[] }[];
  for (const role of ROLES) {
    const seen = endpoints.filter((x) => x.role === role);
    const dim: Dimension = role === 'access' ? 'operational' : 'data';
    if (!seen.length) {
      if (role === 'ai_processing' && declared('ai_processing').length === 0) continue;
      add(dim, 'review', 'human', `observed ${role.replace('_', ' ')} endpoints`, 'none observed; the declaration is not confirmed on site');
      continue;
    }
    for (const ep of seen) {
      const label = `${role.replace('_', ' ')} endpoint ${ep.name}${ep.host ? ` (${ep.host})` : ''}`;
      const loc = inside(ep.location);
      const addrs = ep.resolves_to?.length ? `; resolves to ${ep.resolves_to.join(', ')}` : '';
      const priv = ep.resolves_to?.length && ep.resolves_to.every((a) => PRIVATE_ADDR.test(a)) ? '; private addresses, so the location comes from the site inventory' : '';
      if (loc === false) add(dim, 'fail', 'observed', label, `is in ${ep.location} (${where(ep.location)}), outside ${J}${addrs}`);
      else if (loc === null) add(dim, 'review', 'observed', label, `location ${ep.location} has no known jurisdiction${addrs}`);
      else if (ROLE_FIELD[role] && !declared(role).includes(ep.location)) add(dim, 'fail', 'observed', label, `is in ${ep.location}, which the registration does not list for ${role.replace('_', ' ')}`);
      else add(dim, 'pass', 'observed', label, `in ${ep.location}${addrs}${priv}`);
    }
  }

  const providers = (obs.ai_providers ?? []) as { name: string; location: string; self_hosted: boolean }[];
  for (const p of providers) {
    const loc = inside(p.location);
    if (loc === false) add('data', 'fail', 'observed', `AI provider ${p.name}`, `processes in ${p.location} (${where(p.location)}), outside ${J}`);
    else if (loc === null) add('data', 'review', 'observed', `AI provider ${p.name}`, `location ${p.location} has no known jurisdiction`);
    else add('data', 'pass', 'observed', `AI provider ${p.name}`, `${p.self_hosted ? 'self-hosted' : 'in-country provider'} in ${p.location}`);
  }
  if (declared('ai_processing').length && !providers.length) add('data', 'review', 'human', 'AI providers', 'AI processing is declared but no provider was observed');

  const outbound = (obs.outbound_connections ?? []) as { destination: string; location: string; purpose: string }[];
  for (const c of outbound) {
    const loc = inside(c.location);
    const label = `outbound connection to ${c.destination}`;
    if (loc === true) add('data', 'pass', 'observed', label, `stays in ${J} (${c.purpose})`);
    else if (s.technical_mode === 'hybrid' && ['metadata', 'updates'].includes(c.purpose))
      add('data', 'review', 'observed', label, `leaves ${J} for the control plane (${c.purpose}); spec 10 §2 allows metadata and updates only, so confirm that no customer data uses it`);
    else if (loc === null) add('data', 'review', 'observed', label, `location ${c.location} has no known jurisdiction (${c.purpose})`);
    else add('data', 'fail', 'observed', label, `leaves ${J} for ${c.location} (${c.purpose})`);
  }

  // --------------------------------------------------------- operational
  checkLocations('operational', 'access locations (registration)', declared('access'), 'declared');
  if (s.deployment_model === 'vendor_operated' || s.technical_mode === 'shared_cloud' || s.technical_mode === 'dedicated_cloud')
    add('operational', 'review', 'human', 'operating model', 'the platform is vendor-operated; spec 10 §6.3 expects the customer or a certified in-country partner to operate a sovereign deployment, so confirm who holds administrative access and where');
  else add('operational', 'pass', 'declared', 'operating model', `${String(s.deployment_model ?? s.technical_mode)}: operated by the customer or its partner`);
  if (s.technical_mode === 'shared_cloud') add('data', 'fail', 'declared', 'technical mode', 'the shared cloud is multi-tenant vendor infrastructure; it is not a sovereign deployment (spec 10 §1)');

  const operators = (obs.operators ?? []) as { organisation: string; location: string; cleared: boolean; role?: string; clearance_confirmed_by?: string }[];
  if (!operators.length) add('operational', 'review', 'human', 'operators', 'no operators listed; confirm that staff who run the platform are in the jurisdiction and cleared');
  for (const op of operators) {
    const loc = inside(op.location);
    const label = `operator ${op.organisation}${op.role ? ` (${op.role})` : ''}`;
    if (loc === false) add('operational', 'fail', 'declared', label, `located in ${op.location} (${where(op.location)}), outside ${J}`);
    else if (loc === null) add('operational', 'review', 'declared', label, `location ${op.location} has no known jurisdiction`);
    else if (!op.cleared) add('operational', 'fail', 'declared', label, 'not cleared under the jurisdiction\'s rules');
    else if (op.clearance_confirmed_by) add('operational', 'pass', 'human', label, `in ${op.location}; clearance confirmed by ${op.clearance_confirmed_by}`);
    else add('operational', 'review', 'human', label, `declared in ${op.location} and cleared; a person must confirm the clearance (set clearance_confirmed_by)`);
  }

  const grants = (obs.vendor_access_grants ?? []) as { grantee: string; standing: boolean; approved_by?: string; granted_at?: string; expires_at?: string | null; logged_in_audit?: boolean; location?: string }[];
  if (!grants.length) add('operational', 'pass', 'observed', 'vendor access grants', 'none recorded');
  for (const g of grants) {
    const label = `vendor access for ${g.grantee}`;
    const problems: string[] = [];
    if (g.standing || g.expires_at === null || g.expires_at === undefined) problems.push('standing access (no expiry); spec 10 §6.3 allows no vendor standing access');
    if (g.granted_at && g.expires_at && Date.parse(g.expires_at) - Date.parse(g.granted_at) > MAX_JIT_HOURS * 3_600_000) problems.push(`lasts longer than ${MAX_JIT_HOURS} hours (NFR-SE-09)`);
    if (!g.approved_by) problems.push('not approved by the customer');
    if (g.logged_in_audit !== true) problems.push('not logged in the audit chain');
    if (problems.length) add('operational', 'fail', 'observed', label, problems.join('; '));
    else {
      const active = g.granted_at && g.expires_at && Date.parse(g.granted_at) <= at.getTime() && at.getTime() < Date.parse(g.expires_at!);
      const abroad = g.location && inside(g.location) === false ? `; the grantee is in ${g.location}, outside ${J}, so confirm the session was supervised` : '';
      add('operational', abroad ? 'review' : 'pass', 'observed', label, `just-in-time, approved by ${g.approved_by}, logged${active ? ', active now' : ', not active now'}${abroad}`);
    }
  }

  // ------------------------------------------------------------- technical
  if (reg.customer_managed_keys === true) add('technical', 'pass', 'declared', 'customer-managed keys (registration)', 'declared');
  else add('technical', 'fail', 'declared', 'customer-managed keys (registration)', 'the registration does not declare customer-managed keys');
  const custody = (obs.key_custody ?? []) as { purpose: string; custodian: string; location: string; kms?: string; hsm?: boolean }[];
  for (const purpose of KEY_PURPOSES) {
    const k = custody.filter((x) => x.purpose === purpose);
    if (!k.length) { add('technical', 'review', 'human', `${purpose} key custody`, 'not observed; confirm who holds the key and where'); continue; }
    for (const x of k) {
      const loc = inside(x.location);
      const label = `${purpose} key custody${x.kms ? ` (${x.kms})` : ''}`;
      if (x.custodian === 'vendor' || x.custodian === 'cloud_provider') add('technical', 'fail', 'observed', label, `held by the ${x.custodian.replace('_', ' ')}, not the customer`);
      else if (loc === false) add('technical', 'fail', 'observed', label, `held in ${x.location} (${where(x.location)}), outside ${J}`);
      else if (loc === null) add('technical', 'review', 'observed', label, `location ${x.location} has no known jurisdiction`);
      else add('technical', x.custodian === 'customer' ? 'pass' : 'review', 'observed', label,
        `held by the ${x.custodian} in ${x.location}${x.hsm ? ' in an HSM' : ''}${x.custodian === 'partner' ? '; a partner holds the key, so confirm the customer controls it' : ''}`);
    }
  }
  if (kit.bundle) {
    if (kit.bundle.valid) add('technical', 'pass', 'verified', 'release bundle', `signature and every file verified${kit.bundle.version ? ` (version ${kit.bundle.version})` : ''}`);
    else add('technical', 'fail', 'verified', 'release bundle', kit.bundle.problems.join('; '));
  } else add('technical', 'review', 'human', 'release bundle', 'not verified by this run; pass --bundle and --trusted-keys');
  if (kit.images) {
    if (kit.images.valid) add('technical', 'pass', 'verified', 'signed images',
      `every image of the bundle is attested by digest with its SBOM and build provenance (${(kit.images.images ?? []).map((i) => i.name).join(', ')})`);
    else if (!kit.images.present) add('technical', 'review', 'verified', 'signed images', kit.images.problems.join('; '));
    else add('technical', 'fail', 'verified', 'signed images', kit.images.problems.join('; '));
  }
  if (kit.licence) {
    if (!kit.licence.valid) add('technical', 'fail', 'verified', 'licence file', kit.licence.reasons.join('; '));
    else if (kit.licence.warnings?.length) add('technical', 'review', 'verified', 'licence file', kit.licence.warnings.join('; '));
    else {
      add('technical', 'pass', 'verified', 'licence file', 'valid offline, without a call home');
      if (kit.licence.jurisdictions && !kit.licence.jurisdictions.some((j) => j === J || j === country))
        add('legal', 'fail', 'verified', 'licensed jurisdictions', `the licence does not permit operation in ${J} (it lists ${kit.licence.jurisdictions.join(', ')})`);
      if (kit.licence.deploymentModel && s.deployment_model && kit.licence.deploymentModel !== s.deployment_model)
        add('technical', 'fail', 'verified', 'licensed deployment model', `the licence is for ${kit.licence.deploymentModel}, the site is ${String(s.deployment_model)}`);
    }
  } else add('technical', 'review', 'human', 'licence file', 'not verified by this run; pass --licence and --trusted-keys');
  for (const [k, label] of [['disconnected_operation_test', 'disconnected operation'], ['audit_chain_verification', 'audit and custody chain verification']] as const) {
    const t = obs[k] as { passed: boolean; at: string } | undefined;
    if (!t) add('technical', 'review', 'human', label, 'no test recorded');
    else add('technical', t.passed ? 'pass' : 'fail', 'observed', label, `${t.passed ? 'passed' : 'failed'} at ${t.at} (as reported to this kit)`);
  }

  // ----------------------------------------------------------------- legal
  const legal = isObject(s.legal) ? s.legal : null;
  const rv = legal && isObject(legal.review) ? legal.review as { reviewed_by: string; reviewed_at: string; reference?: string } : null;
  // A concern stays "review" until counsel has reviewed the declaration; then it is recorded with the review.
  const concern = (check: string, detail: string) => add('legal', rv ? 'recorded' : 'review', 'declared', check, rv ? `${detail} (reviewed by counsel)` : detail);
  if (!legal) add('legal', 'review', 'human', 'legal declaration', 'none recorded; the operator must declare its legal exposure');
  else {
    const entity = typeof legal.operator_entity === 'string' ? legal.operator_entity : 'the operator';
    const inc = typeof legal.operator_incorporated_in === 'string' ? legal.operator_incorporated_in : null;
    if (!inc) add('legal', 'review', 'declared', 'operator incorporation', `${entity} has not declared where it is incorporated`);
    else if (inside(inc) === false) concern('operator incorporation', `${entity} is incorporated in ${inc}, outside ${J}; counsel must assess whether ${inc} law can compel disclosure or a shutdown`);
    else add('legal', 'recorded', 'declared', 'operator incorporation', `${entity} declares incorporation in ${inc}`);
    for (const p of (legal.foreign_parent_jurisdictions as string[] | undefined) ?? [])
      concern('foreign parent', `a parent or controlling company is subject to ${p} law; counsel must assess its reach`);
    if (typeof legal.foreign_law_exposure === 'string') add('legal', 'recorded', 'declared', 'declared foreign-law exposure', legal.foreign_law_exposure);
    if (rv) add('legal', 'recorded', 'human', 'legal review', `reviewed by ${rv.reviewed_by} at ${rv.reviewed_at}${rv.reference ? ` (${rv.reference})` : ''}; recorded, not verified by software`);
    else add('legal', 'review', 'human', 'legal review', 'the declaration has not been reviewed by counsel');
  }

  // --------------------------------------------------------------- summary
  for (const d of ['data', 'operational', 'technical'] as const) {
    const f = report.findings.filter((x) => x.dimension === d);
    report.dimensions[d] = f.some((x) => x.status === 'fail') ? 'fail' : f.some((x) => x.status === 'review') ? 'review' : 'pass';
  }
  const lf = report.findings.filter((x) => x.dimension === 'legal');
  // Never "pass": at best the declaration is recorded and reviewed by counsel.
  report.dimensions.legal = lf.some((x) => x.status === 'fail') ? 'fail' : lf.some((x) => x.status === 'review') ? 'review' : 'recorded';
  const dims = Object.values(report.dimensions);
  report.overall = dims.includes('fail') ? 'fail' : dims.includes('review') ? 'review' : 'pass';
}

/** A short text report for people. */
export function formatSiteReport(r: SiteReport): string {
  const lines = [`THYRON sovereignty verification: ${r.site ?? 'site'} (${r.jurisdiction ?? 'no jurisdiction'}) at ${r.checked_at}`];
  if (r.errors.length) return [...lines, 'The site description is invalid:', ...r.errors.map((e) => `  - ${e}`)].join('\n');
  const mark: Record<Status, string> = { pass: 'PASS    ', fail: 'FAIL    ', review: 'REVIEW  ', recorded: 'RECORDED' };
  for (const d of ['data', 'operational', 'legal', 'technical'] as const) {
    lines.push('', `${d.toUpperCase()} SOVEREIGNTY: ${r.dimensions[d].toUpperCase()}`);
    for (const f of r.findings.filter((x) => x.dimension === d)) lines.push(`  ${mark[f.status]} [${f.basis}] ${f.check}: ${f.detail}`);
  }
  lines.push('', `OVERALL: ${r.overall.toUpperCase()}`, r.notice);
  lines.push('Basis: declared = stated in the description; observed = measured on site and reported; verified = checked by this kit; human = a person must confirm (or has confirmed, where named).');
  return lines.join('\n');
}
