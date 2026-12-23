/**
 * THYRON pilot provisioning (milestone M12; specification 11 §14.4, 02 §1.2).
 *
 * Applies a national configuration file (any country) and provisions one
 * pilot customer end to end, through the public API only: the platform's own
 * rules (database triggers, row-level security, roles) decide every write.
 * Nothing here is specific to a country: the country, its languages,
 * currency, time zones and regions all come from the files given.
 *
 *   node tools/pilot/provision.ts --national-config tools/pilot/countries/us.json \
 *        --pilot tools/pilot/pilots/us-example.json [--dry-run] [--json] \
 *        [--secrets-out FILE] [--licence-out FILE]
 *
 * Environment: THYRON_API_URL, THYRON_STAFF_ADMIN_TOKEN (platform super
 * administrator), THYRON_COMMERCIAL_TOKEN (commercial administrator),
 * THYRON_CUSTOMER_TOKEN (the pilot customer's owner, once the owner has
 * accepted the invitation). Tokens are never printed.
 *
 * Idempotent: every step reads the current state first and writes only what
 * differs, so a second run changes nothing. It stops, with the reason, at
 * the first step that needs a person: qualified counsel's approval of the
 * rules, the contract's signature, the owner's acceptance of the invitation.
 * It never writes to the database directly; where a route it needs is
 * missing, it stops and names the route.
 *
 * Plain TypeScript with erasable syntax and no imports, so Node 22.18 or
 * later runs it directly; the planning functions are exported for tests.
 */

// ================================================================ types
export type CrossBorder = 'prohibited' | 'with_safeguards' | 'permitted';
export type ModuleStatus = 'available' | 'restricted' | 'unavailable';

export interface NationalConfig {
  format: 'thyron.national-configuration/1';
  revision: string;
  change_reason: string;
  country: { iso_code: string; name: string; status?: 'supported' | 'pending' };
  environment: {
    name: string; default_language: string; additional_languages: string[]; time_zones: string[]; default_currency: string;
    data_region: string; processing_regions: string[]; ai_processing_regions: string[]; cross_border_transfers: CrossBorder;
    security_requirements: Record<string, unknown>; configuration: Record<string, unknown>; activate_when_approved?: boolean;
  };
  platform_deployments?: { code: string; deployment_mode: string; region: string }[];
  jurisdictions: { code: string; name: string; level: string; parent?: string | null }[];
  jurisdiction_profiles: { jurisdiction: string; profile_type: string; rules: Record<string, unknown> }[];
  platform_availability: { platform: string; status: string; note?: string | null }[];
  service_availability: { module: string; status: ModuleStatus; restriction_note?: string | null }[];
}

export type ModuleWanted = string | { code: string; charge?: { amount_minor: number; currency: string; period: string }; limits?: Record<string, number> };

export interface DeploymentWanted {
  deployment_model: string; technical_mode: string; platform_deployment?: string;
  data_storage_locations: string[]; processing_locations: string[]; backup_locations: string[]; access_locations: string[];
  ai_processing_locations?: string[]; customer_managed_keys?: boolean; vendor_access?: string; transfer_mechanism?: string | null;
}

export interface PilotDocument { document_type: string; storage_key: string; content_sha256: string; title?: string }

export interface PilotDefinition {
  format: 'thyron.pilot/1';
  country: string;
  customer: { legal_name: string; tenant_type: string; edition: string; registration_country?: string; owner_email: string;
    vetting?: { level: 'standard' | 'enhanced'; vetted_by: string } };
  contract: { reference: string; approval_authority?: string; term_start: string; term_end: string; total_contract_value_minor?: number | null;
    /**
     * Set once the contract is signed by both parties. The documents are the
     * signed §9.1 documents, recorded (by reference and SHA-256) if not yet
     * recorded. Who approved it is never written here: the approvers record
     * their own approvals in the global administration (migration 0035, §16),
     * and the database derives approved_by from them.
     */
    signature?: { signed_at?: string; documents?: PilotDocument[] } | null };
  licence: { licence_model: 'subscription' | 'perpetual'; licensed_entity: string; term_months?: number; term_start: string; licensed_version_scope?: string;
    terms: { jurisdictions: string[]; environments: number; institutional_users: number; connected_accounts?: number; api_requests_per_minute?: number;
      data_limits?: Record<string, number>; deployment_model: string; affiliates?: string[]; subcontracting_rights?: string | null; partner_rights?: string | null;
      renewal_terms?: string | null; support_entitlement: string; audit_rights: string } };
  modules: ModuleWanted[];
  addons?: string[];
  go_live?: boolean;
  deployment: DeploymentWanted;
  workspaces: { name: string; purpose?: string }[];
  administrators: { email: string; role_code: string; workspace?: string }[];
}

export type ActionKind = 'create' | 'update' | 'unchanged' | 'skipped' | 'blocked' | 'conflict';
export interface Action { step: string; kind: ActionKind; detail: string }

export interface Transport {
  request(method: string, path: string, token: string, body?: unknown): Promise<{ status: number; body: any }>;
}
export interface Tokens { admin?: string; commercial?: string; customer?: string }

export interface RunOptions { dryRun?: boolean; today?: string; source?: string }

export interface RunResult {
  outcome: 'complete' | 'blocked';
  blocked?: string;
  actions: Action[];
  ids: Record<string, string>;
  /** One-time invitation tokens, returned once by the API. Kept out of the actions and logs. */
  secrets: { email: string; role_code: string; token: string }[];
  /** The fields for `licence issue` (packages/release-tools), once the licence and its terms exist. */
  licenceDocument?: Record<string, unknown>;
}

export class PilotError extends Error {
  status: number | null;
  code: string;
  constructor(message: string, code: string, status: number | null = null) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** Thrown to stop the run where a person has to act first. Not an error of the tool. */
class Blocked extends Error {}

// ================================================================ validation
const ISO2 = /^[A-Z]{2}$/;
const CUR = /^[A-Z]{3}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const LOCATION = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,62}$/;
const PROFILE_TYPES = ['election', 'political_advertising', 'campaign_finance', 'privacy', 'data_protection', 'platform_rules', 'accessibility', 'records', 'intelligence_law', 'evidence'];
const LEVELS = ['supranational', 'national', 'state', 'province', 'region', 'district', 'municipality'];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const strList = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length > 0);

/** Problems with a national configuration file; empty when it can be applied. */
export function validateNationalConfig(c: unknown): string[] {
  const p: string[] = [];
  if (!isObj(c)) return ['the national configuration is not a JSON object'];
  if (c.format !== 'thyron.national-configuration/1') p.push('format must be thyron.national-configuration/1');
  if (typeof c.change_reason !== 'string' || c.change_reason.trim().length < 5) p.push('change_reason must say why (at least 5 characters)');
  const country = c.country as NationalConfig['country'];
  if (!isObj(country) || !ISO2.test(String(country.iso_code)) || typeof country.name !== 'string') p.push('country needs iso_code (ISO 3166-1 alpha-2) and name');
  const e = c.environment as NationalConfig['environment'];
  if (!isObj(e)) return [...p, 'environment is required'];
  for (const k of ['name', 'default_language', 'data_region'] as const) if (typeof e[k] !== 'string' || e[k] === '') p.push(`environment.${k} is required`);
  if (!CUR.test(String(e.default_currency))) p.push('environment.default_currency must be an ISO 4217 code: contracts are recorded in it');
  for (const k of ['additional_languages', 'time_zones', 'processing_regions', 'ai_processing_regions'] as const) {
    if (!Array.isArray(e[k]) || !(e[k].length === 0 || strList(e[k]))) p.push(`environment.${k} must be a list of strings`);
  }
  if (Array.isArray(e.time_zones) && e.time_zones.length === 0) p.push('environment.time_zones needs at least one IANA time zone');
  if (!['prohibited', 'with_safeguards', 'permitted'].includes(e.cross_border_transfers)) p.push('environment.cross_border_transfers must be prohibited, with_safeguards or permitted');
  if (!isObj(e.security_requirements)) p.push('environment.security_requirements must be an object');
  if (!isObj(e.configuration)) p.push('environment.configuration must be an object');
  const codes = new Set<string>();
  if (!Array.isArray(c.jurisdictions) || c.jurisdictions.length === 0) p.push('jurisdictions must list at least the national jurisdiction');
  for (const j of (c.jurisdictions as NationalConfig['jurisdictions']) ?? []) {
    if (codes.has(j.code)) p.push(`jurisdiction ${j.code} is listed twice`);
    codes.add(j.code);
    if (!LEVELS.includes(j.level)) p.push(`jurisdiction ${j.code}: level must be one of ${LEVELS.join(', ')}`);
  }
  for (const j of (c.jurisdictions as NationalConfig['jurisdictions']) ?? []) {
    if (j.parent && !codes.has(j.parent)) p.push(`jurisdiction ${j.code}: parent ${j.parent} is not listed`);
  }
  const seen = new Set<string>();
  for (const r of (c.jurisdiction_profiles as NationalConfig['jurisdiction_profiles']) ?? []) {
    const key = `${r.jurisdiction}/${r.profile_type}`;
    if (seen.has(key)) p.push(`profile ${key} is listed twice`);
    seen.add(key);
    if (!codes.has(r.jurisdiction)) p.push(`profile ${key}: jurisdiction is not listed`);
    if (!PROFILE_TYPES.includes(r.profile_type)) p.push(`profile ${key}: profile_type must be one of ${PROFILE_TYPES.join(', ')}`);
    // Rules are drafts for counsel: the file must say so, and never state that a requirement is met.
    if (!isObj(r.rules) || r.rules.counsel_review_required !== true) p.push(`profile ${key}: rules must carry "counsel_review_required": true`);
  }
  const mods = new Set<string>();
  for (const m of (c.service_availability as NationalConfig['service_availability']) ?? []) {
    if (mods.has(m.module)) p.push(`module ${m.module} is listed twice`);
    mods.add(m.module);
    if (!['available', 'restricted', 'unavailable'].includes(m.status)) p.push(`module ${m.module}: status must be available, restricted or unavailable`);
  }
  for (const d of (c.platform_deployments as NationalConfig['platform_deployments']) ?? []) {
    if (!/^[a-z0-9][a-z0-9-]{2,62}$/.test(d.code)) p.push(`platform deployment ${d.code}: code must be lower-case letters, digits and hyphens`);
  }
  return p;
}

/** Problems with a pilot definition against its national configuration; empty when it can be provisioned. */
export function validatePilot(pilot: unknown, cfg: NationalConfig): string[] {
  const p: string[] = [];
  if (!isObj(pilot)) return ['the pilot definition is not a JSON object'];
  const d = pilot as unknown as PilotDefinition;
  if (d.format !== 'thyron.pilot/1') p.push('format must be thyron.pilot/1');
  if (d.country !== cfg.country.iso_code) p.push(`the pilot is for ${d.country}, the national configuration for ${cfg.country.iso_code}`);
  if (!isObj(d.customer) || !d.customer.legal_name || !d.customer.owner_email || !d.customer.tenant_type || !d.customer.edition) {
    p.push('customer needs legal_name, tenant_type, edition and owner_email');
  }
  if (!isObj(d.contract) || !d.contract.reference || !DATE.test(String(d.contract.term_start)) || !DATE.test(String(d.contract.term_end))) {
    p.push('contract needs reference, term_start and term_end (YYYY-MM-DD): a pilot has a defined operating period (11 §14.4)');
  } else if (d.contract.term_end <= d.contract.term_start) p.push('contract.term_end must be after term_start');
  if ((d.contract as unknown as Record<string, unknown>)?.currency !== undefined) p.push('contract.currency is not set in a pilot: it is the national environment\'s currency');
  if (!isObj(d.licence) || !DATE.test(String(d.licence.term_start)) || !isObj(d.licence.terms)) p.push('licence needs term_start and terms');
  else {
    const jur = new Set(cfg.jurisdictions.map((j) => j.code));
    for (const j of d.licence.terms.jurisdictions ?? []) if (!jur.has(j)) p.push(`licence.terms.jurisdictions: ${j} is not a jurisdiction of the national configuration`);
    if (d.deployment && d.licence.terms.deployment_model !== d.deployment.deployment_model) p.push('licence.terms.deployment_model and deployment.deployment_model differ');
  }
  if (!Array.isArray(d.modules)) p.push('modules must be a list');
  if (!isObj(d.deployment)) p.push('deployment is required');
  else {
    for (const k of ['data_storage_locations', 'processing_locations', 'backup_locations', 'access_locations'] as const) {
      if (!strList(d.deployment[k]) || d.deployment[k].length === 0 || !d.deployment[k].every((x) => LOCATION.test(x))) p.push(`deployment.${k} must list one or more location codes`);
    }
    if (d.deployment.platform_deployment && !(cfg.platform_deployments ?? []).some((x) => x.code === d.deployment.platform_deployment)) {
      p.push(`deployment.platform_deployment ${d.deployment.platform_deployment} is not a platform deployment of the national configuration`);
    }
  }
  const ws = new Set((d.workspaces ?? []).map((w) => w.name));
  if (ws.size !== (d.workspaces ?? []).length) p.push('workspace names must be unique');
  for (const a of d.administrators ?? []) {
    if (a.workspace && !ws.has(a.workspace)) p.push(`administrator ${a.email}: workspace ${a.workspace} is not listed`);
    if (a.email.toLowerCase() === d.customer?.owner_email?.toLowerCase()) p.push(`administrator ${a.email} is the owner: the owner's role comes from onboarding`);
  }
  return p;
}

// ================================================================ planning (pure)
/** JSON with sorted keys: jsonb does not keep key order, so compare values this way. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);

/** What both a super administrator and the national administrator may change (national.controller.ts). */
const SHARED_FIELDS = ['additional_languages', 'time_zones', 'default_currency', 'configuration', 'security_requirements', 'processing_regions',
  'ai_processing_regions', 'cross_border_transfers'] as const;
/** Residency: fixed once the environment has been active (migration 0014). */
const FIXED_FIELDS = ['default_language', 'data_region'] as const;

/** The settings to PATCH, and those that differ but can no longer change. */
export function diffEnvironment(current: Record<string, unknown>, desired: NationalConfig['environment']): { changes: Record<string, unknown>; fixed: string[] } {
  const changes: Record<string, unknown> = {};
  const fixed: string[] = [];
  const wasActive = ['active', 'suspended', 'retired'].includes(String(current.status));
  for (const k of SHARED_FIELDS) if (!same(current[k], desired[k])) changes[k] = desired[k];
  for (const k of FIXED_FIELDS) {
    if (!same(current[k], desired[k])) {
      if (wasActive) fixed.push(k);
      else changes[k] = desired[k];
    }
  }
  return { changes, fixed };
}

/** Jurisdictions to create, parents before children, and those that exist but differ (no route changes them). */
export function planJurisdictions(existing: { code: string; name: string; level: string; parent_id: string | null; id: string }[], desired: NationalConfig['jurisdictions']) {
  const byCode = new Map(existing.map((j) => [j.code, j]));
  const create: NationalConfig['jurisdictions'] = [];
  const differ: string[] = [];
  const done = new Set(existing.map((j) => j.code));
  let pending = desired.filter((j) => !byCode.has(j.code));
  while (pending.length > 0) {
    const ready = pending.filter((j) => !j.parent || done.has(j.parent));
    if (ready.length === 0) throw new PilotError(`jurisdictions ${pending.map((j) => j.code).join(', ')} have a parent that is never created`, 'pilot.config_invalid');
    for (const j of ready) { create.push(j); done.add(j.code); }
    pending = pending.filter((j) => !ready.includes(j));
  }
  const codeOf = new Map(existing.map((j) => [j.id, j.code]));
  for (const j of desired) {
    const e = byCode.get(j.code);
    if (e && (e.name !== j.name || e.level !== j.level || (e.parent_id ? codeOf.get(e.parent_id) : undefined) !== (j.parent ?? undefined))) differ.push(j.code);
  }
  return { create, differ };
}

export interface ProfileRow { id: string; jurisdiction_id: string; profile_type: string; version: number; rules: unknown; review_status: string;
  effective_from: string | null; effective_until: string | null }

/** Drafts to create, drafts to update, and profiles left as they are (already submitted or decided). */
export function planProfiles(existing: ProfileRow[], desired: NationalConfig['jurisdiction_profiles'], jurisdictionIds: Map<string, string>) {
  const latest = new Map<string, ProfileRow>();
  for (const r of existing) {
    const k = `${r.jurisdiction_id}/${r.profile_type}`;
    if (!latest.has(k) || latest.get(k)!.version < r.version) latest.set(k, r);
  }
  const create: NationalConfig['jurisdiction_profiles'] = [];
  const update: { id: string; rules: Record<string, unknown>; key: string }[] = [];
  const kept: { key: string; status: string }[] = [];
  for (const d of desired) {
    const jid = jurisdictionIds.get(d.jurisdiction);
    const r = jid ? latest.get(`${jid}/${d.profile_type}`) : undefined;
    const key = `${d.jurisdiction}/${d.profile_type}`;
    if (!r) create.push(d);
    else if (r.review_status === 'draft' && !same(r.rules, d.rules)) update.push({ id: r.id, rules: d.rules, key });
    else if (r.review_status !== 'draft') kept.push({ key, status: r.review_status });
  }
  return { create, update, kept };
}

/** Is there an approved profile of this type in force on `today`? */
export function approvedInForce(rows: ProfileRow[], type: string, today: string): boolean {
  return rows.some((r) => r.profile_type === type && r.review_status === 'approved' && r.effective_from !== null && r.effective_from <= today
    && (r.effective_until === null || r.effective_until >= today));
}

export interface CatalogueModule { id: string; code: string; status: string; requires_legal_authorisation: boolean; barred_tenant_types: string[];
  restricted_to_tenant_types: string[]; requires_platform_approval: boolean }

/**
 * Which of the pilot's modules to activate. A module is activated only where
 * the country makes it available (or restricted) and the customer's
 * category may hold it; the others are reported, not attempted.
 */
export function planModules(input: { wanted: ModuleWanted[]; availability: Map<string, string>; catalogue: Map<string, CatalogueModule>; tenantType: string;
  approvedAddons: Set<string>; existing: { module_code: string; workspace_id: string | null; enabled: boolean }[] }) {
  const activate: { code: string; charge?: { amount_minor: number; currency: string; period: string }; limits?: Record<string, number> }[] = [];
  const skipped: { module: string; reason: string }[] = [];
  const present: string[] = [];
  for (const w of input.wanted) {
    const want = typeof w === 'string' ? { code: w } : w;
    const m = input.catalogue.get(want.code);
    const existing = input.existing.find((e) => e.module_code === want.code && e.workspace_id === null);
    if (!m) { skipped.push({ module: want.code, reason: 'not in the module catalogue' }); continue; }
    if (existing) {
      if (existing.enabled) present.push(want.code);
      else skipped.push({ module: want.code, reason: 'switched off by THYRON commercial administration; left as it is' });
      continue;
    }
    const avail = input.availability.get(want.code) ?? 'unavailable';
    if (m.status === 'withdrawn') skipped.push({ module: want.code, reason: 'withdrawn from the catalogue' });
    else if (avail === 'unavailable') skipped.push({ module: want.code, reason: 'not available in the customer\'s country (national configuration)' });
    else if (m.barred_tenant_types.includes(input.tenantType)) skipped.push({ module: want.code, reason: `barred for ${input.tenantType} customers (D-13)` });
    else if (m.restricted_to_tenant_types.length > 0 && !m.restricted_to_tenant_types.includes(input.tenantType)) {
      skipped.push({ module: want.code, reason: `only for ${m.restricted_to_tenant_types.join(', ')} customers` });
    } else if (m.requires_platform_approval && !input.approvedAddons.has(want.code)) {
      skipped.push({ module: want.code, reason: 'needs THYRON platform administration\'s add-on approval for this customer (D-14)' });
    } else activate.push(want);
  }
  return { activate, skipped, present };
}

/**
 * The residency rule of migration 0023, checked before the API is called so
 * that a plan shows the refusal: locations outside the country's regions are
 * refused where transfers are prohibited and need a documented transfer
 * mechanism where they need safeguards. The database checks it again.
 */
export function residencyProblem(env: Pick<NationalConfig['environment'], 'data_region' | 'processing_regions' | 'ai_processing_regions' | 'cross_border_transfers'>,
  d: DeploymentWanted): { code: string; outside: string[] } | null {
  const regions = [env.data_region, ...(env.processing_regions ?? [])].filter(Boolean);
  let outside: string[] = [];
  if (regions.length > 0) outside = [...new Set([...d.data_storage_locations, ...d.processing_locations, ...d.backup_locations].filter((x) => !regions.includes(x)))];
  const ai = env.ai_processing_regions ?? [];
  if (ai.length > 0) outside = [...outside, ...new Set((d.ai_processing_locations ?? []).filter((x) => !ai.includes(x)))];
  if (outside.length === 0) return null;
  if (env.cross_border_transfers === 'prohibited') return { code: 'commercial.residency_violation', outside: outside.sort() };
  if (env.cross_border_transfers === 'with_safeguards' && !d.transfer_mechanism) return { code: 'commercial.transfer_mechanism_required', outside: outside.sort() };
  return null;
}

/** Invitations still to send: none is sent again while one is pending or accepted. */
export function planInvitations(existing: { email: string; role_code: string; workspace_id: string | null; status: string }[],
  desired: PilotDefinition['administrators'], workspaceIds: Map<string, string>) {
  const send: { email: string; role_code: string; workspace_id?: string }[] = [];
  for (const a of desired) {
    const email = a.email.toLowerCase();
    const ws = a.workspace ? workspaceIds.get(a.workspace) ?? null : null;
    if (a.workspace && !ws) throw new PilotError(`workspace ${a.workspace} does not exist yet`, 'pilot.workspace_missing');
    const done = existing.some((i) => i.email === email && i.role_code === a.role_code && i.workspace_id === ws && ['pending', 'accepted'].includes(i.status));
    if (!done) send.push(ws ? { email, role_code: a.role_code, workspace_id: ws } : { email, role_code: a.role_code });
  }
  return send;
}

/** The licence document (`thyron.licence/1`) that `licence issue` of packages/release-tools signs. */
export function licenceDocument(l: Record<string, any>, terms: Record<string, any>, modules: string[], issuedAt: string): Record<string, unknown> {
  const doc: Record<string, unknown> = {
    format: 'thyron.licence/1', licence_id: l.id, tenant_id: l.tenant_id, contract_id: l.contract_id, licence_model: l.licence_model, edition: l.edition,
    licensed_entity: l.licensed_entity, term_start: l.term_start, deployment_model: terms.deployment_model, jurisdictions: terms.jurisdictions,
    environments: terms.environments, institutional_users: terms.institutional_users, connected_accounts: terms.connected_accounts,
    modules: [...modules].sort(), affiliates: terms.affiliates ?? [], exclusive: l.exclusive, transferable: l.transferable,
    support_entitlement: terms.support_entitlement, issued_at: issuedAt,
  };
  if (l.licensed_version_scope) doc.licensed_version_scope = l.licensed_version_scope;
  if (l.licence_model === 'subscription') { doc.term_months = l.term_months; doc.term_end = l.term_end; }
  return doc;
}

// ================================================================ the API client
class Api {
  readonly actions: Action[] = [];
  private readonly t: Transport;
  private readonly dry: boolean;
  constructor(t: Transport, dry: boolean) { this.t = t; this.dry = dry; }

  note(step: string, kind: ActionKind, detail: string) { this.actions.push({ step, kind, detail }); }

  async call(method: string, path: string, token: string | undefined, body?: unknown, missingRouteMeans404 = false): Promise<any> {
    if (!token) throw new PilotError(`no token for ${method} ${path}`, 'pilot.token_missing');
    const r = await this.t.request(method, `/api/v1${path}`, token, body);
    if (r.status >= 200 && r.status < 300) return r.body?.data;
    const code = r.body?.code ?? `http.${r.status}`;
    if (r.status === 404 && missingRouteMeans404) {
      throw new PilotError(`the API has no route ${method} /api/v1${path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '{id}')} (or the record is not visible). `
        + 'Upgrade core-api or record this step through the admin section; this tool never writes to the database directly.', 'pilot.route_missing', 404);
    }
    const detail = r.body?.detail ? `: ${r.body.detail}` : '';
    throw new PilotError(`${method} /api/v1${path} was refused (${r.status} ${code})${detail}`, code, r.status);
  }

  get(path: string, token: string | undefined, missingRoute = false) { return this.call('GET', path, token, undefined, missingRoute); }

  async list(path: string, token: string | undefined): Promise<any[]> {
    const out: any[] = [];
    let cursor: string | null = null;
    do {
      const sep = path.includes('?') ? '&' : '?';
      if (!token) throw new PilotError(`no token for GET ${path}`, 'pilot.token_missing');
      const r = await this.t.request('GET', `/api/v1${path}${sep}limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, token);
      if (r.status !== 200) throw new PilotError(`GET /api/v1${path} was refused (${r.status} ${r.body?.code ?? ''})`, r.body?.code ?? `http.${r.status}`, r.status);
      out.push(...r.body.data);
      cursor = r.body.meta?.next_cursor ?? null;
    } while (cursor);
    return out;
  }

  /** A write: done unless this is a dry run, and recorded either way. */
  async write(step: string, kind: 'create' | 'update', detail: string, method: string, path: string, token: string | undefined, body: unknown, missingRoute = false) {
    this.note(step, kind, detail);
    if (this.dry) return null;
    return this.call(method, path, token, body, missingRoute);
  }
}

// ================================================================ the run
const todayUtc = () => new Date().toISOString().slice(0, 10);

/** Applies the national configuration, then provisions the pilot. */
export async function provision(cfg: NationalConfig, pilot: PilotDefinition, transport: Transport, tokens: Tokens, opts: RunOptions = {}): Promise<RunResult> {
  const problems = [...validateNationalConfig(cfg), ...validatePilot(pilot, cfg)];
  if (problems.length > 0) throw new PilotError(`the files cannot be applied:\n  - ${problems.join('\n  - ')}`, 'pilot.config_invalid');
  // Residency is checked before anything is written, so a pilot that breaks it leaves nothing half done.
  const residency = residencyProblem(cfg.environment, pilot.deployment);
  if (residency) {
    throw new PilotError(`the deployment's locations break ${cfg.country.iso_code}'s residency rules (${residency.code}): ${residency.outside.join(', ')}`, residency.code, 422);
  }
  const api = new Api(transport, Boolean(opts.dryRun));
  const result: RunResult = { outcome: 'complete', actions: api.actions, ids: {}, secrets: [] };
  try {
    await run(api, cfg, pilot, tokens, { today: opts.today ?? todayUtc(), dry: Boolean(opts.dryRun), source: opts.source ?? 'tools/pilot' }, result);
  } catch (e) {
    if (!(e instanceof Blocked)) throw e;
    result.outcome = 'blocked';
    result.blocked = e.message;
  }
  return result;
}

interface Ctx { today: string; dry: boolean; source: string }

async function run(api: Api, cfg: NationalConfig, pilot: PilotDefinition, tk: Tokens, ctx: Ctx, out: RunResult) {
  const why = cfg.change_reason;
  const pilotWhy = `Pilot ${pilot.contract.reference} provisioned from ${ctx.source} (${cfg.country.iso_code}, specification 11 section 14.4)`;
  const block: (msg: string) => never = (msg) => { api.note('stop', 'blocked', msg); throw new Blocked(msg); };
  const iso = cfg.country.iso_code;

  // -------------------------------------------------------------- 1. country
  const countries = await api.list('/global/countries', tk.admin);
  let country = countries.find((c) => c.iso_code === iso);
  if (!country) {
    country = await api.write('country', 'create', `register ${iso} (${cfg.country.name})`, 'POST', '/global/countries', tk.admin, { iso_code: iso, name: cfg.country.name })
      ?? { id: null, iso_code: iso, status: 'pending' };
  } else api.note('country', 'unchanged', `${iso} is registered (${country.status})`);
  const wantStatus = cfg.country.status ?? 'supported';
  if (country.status !== wantStatus) {
    if (country.id) await api.write('country', 'update', `${iso}: ${country.status} -> ${wantStatus}`, 'PATCH', `/global/countries/${country.id}`, tk.admin, { status: wantStatus, reason: why });
    else api.note('country', 'update', `${iso}: pending -> ${wantStatus}`);
  }

  // -------------------------------------------------------------- 2. platform deployments
  const deployments = await api.list('/global/deployments', tk.admin);
  const deploymentIds = new Map<string, string>();
  for (const d of cfg.platform_deployments ?? []) {
    const e = deployments.find((x) => x.code === d.code);
    if (!e) {
      const r = await api.write('platform deployment', 'create', `${d.code} (${d.deployment_mode}, ${d.region}), registered as planned`, 'POST', '/global/deployments', tk.admin, d);
      if (r) deploymentIds.set(d.code, r.id);
    } else {
      deploymentIds.set(d.code, e.id);
      if (e.deployment_mode !== d.deployment_mode || e.region !== d.region) {
        api.note('platform deployment', 'conflict', `${d.code} exists as ${e.deployment_mode} in ${e.region}; the file says ${d.deployment_mode} in ${d.region}. Not changed.`);
      } else api.note('platform deployment', 'unchanged', `${d.code} (${e.status})`);
    }
  }

  // -------------------------------------------------------------- 3. environment
  const envs = await api.list('/national/environments', tk.admin);
  const desired = cfg.environment;
  let env = envs.find((e) => e.country_code === iso && e.name === desired.name);
  if (!env) {
    if (ctx.dry && !country.id) api.note('environment', 'create', `${desired.name} (after the country is registered)`);
    else {
      const body: Record<string, unknown> = { country_code: iso, name: desired.name, default_language: desired.default_language, data_region: desired.data_region,
        additional_languages: desired.additional_languages, time_zones: desired.time_zones, default_currency: desired.default_currency, configuration: desired.configuration,
        security_requirements: desired.security_requirements, processing_regions: desired.processing_regions, ai_processing_regions: desired.ai_processing_regions,
        cross_border_transfers: desired.cross_border_transfers, reason: why };
      env = await api.write('environment', 'create', `${desired.name}: ${desired.default_language}, ${desired.default_currency}, data in ${desired.data_region}, transfers ${desired.cross_border_transfers}`,
        'POST', '/national/environments', tk.admin, body);
    }
  } else {
    const { changes, fixed } = diffEnvironment(env, desired);
    if (fixed.length > 0) {
      api.note('environment', 'conflict', `${fixed.join(', ')} differ from the file but are fixed once the environment has been active (a planned data move is needed)`);
    }
    if (Object.keys(changes).length > 0) {
      env = (await api.write('environment', 'update', `${desired.name}: ${Object.keys(changes).join(', ')}`, 'PATCH', `/national/environments/${env.id}`, tk.admin, { ...changes, reason: why })) ?? env;
    } else if (fixed.length === 0) api.note('environment', 'unchanged', `${desired.name} (${env.status}, configuration version ${env.configuration_version})`);
  }
  if (!env) {
    // Dry run with nothing yet: everything below would be created.
    for (const j of cfg.jurisdictions) api.note('jurisdiction', 'create', `${j.code} ${j.name}`);
    for (const r of cfg.jurisdiction_profiles) api.note('rules', 'create', `${r.jurisdiction}/${r.profile_type} as a draft for counsel review`);
    for (const p of cfg.platform_availability) api.note('platform availability', 'create', `${p.platform}: ${p.status}`);
    for (const m of cfg.service_availability) api.note('service availability', 'create', `${m.module}: ${m.status}`);
    block('dry run: the environment does not exist yet, so the pilot cannot be planned further');
  }
  out.ids.environment = env.id;
  out.ids.country = country.id;

  // -------------------------------------------------------------- 4. jurisdictions
  const existingJ = await api.list(`/national/environments/${env.id}/jurisdictions`, tk.admin);
  const jPlan = planJurisdictions(existingJ, cfg.jurisdictions);
  const jIds = new Map<string, string>(existingJ.map((j) => [j.code, j.id]));
  for (const j of jPlan.create) {
    const parent = j.parent ? jIds.get(j.parent) : undefined;
    const r = await api.write('jurisdiction', 'create', `${j.code} ${j.name} (${j.level})`, 'POST', `/national/environments/${env.id}/jurisdictions`, tk.admin,
      { code: j.code, name: j.name, level: j.level, ...(parent ? { parent_id: parent } : {}), reason: why });
    if (r) jIds.set(j.code, r.id);
  }
  for (const c of jPlan.differ) api.note('jurisdiction', 'conflict', `${c} differs from the file; the API has no route to change a jurisdiction`);
  if (jPlan.create.length === 0) api.note('jurisdiction', 'unchanged', `${existingJ.length} jurisdictions`);

  // -------------------------------------------------------------- 5. rules (drafts for counsel)
  let rules: ProfileRow[] = await api.list(`/national/environments/${env.id}/rules`, tk.admin);
  const pPlan = planProfiles(rules, cfg.jurisdiction_profiles, jIds);
  for (const d of pPlan.create) {
    const jid = jIds.get(d.jurisdiction);
    if (!jid) { api.note('rules', 'create', `${d.jurisdiction}/${d.profile_type} as a draft (after the jurisdiction is created)`); continue; }
    await api.write('rules', 'create', `${d.jurisdiction}/${d.profile_type} as a draft for counsel review`, 'POST', `/national/environments/${env.id}/rules`, tk.admin,
      { jurisdiction_id: jid, profile_type: d.profile_type, rules: d.rules, reason: why });
  }
  for (const u of pPlan.update) {
    await api.write('rules', 'update', `${u.key}: draft rules replaced from the file`, 'PATCH', `/national/environments/${env.id}/rules/${u.id}`, tk.admin, { rules: u.rules, reason: why });
  }
  for (const k of pPlan.kept) api.note('rules', 'unchanged', `${k.key} is ${k.status}; a change needs a new version reviewed by counsel`);
  if (pPlan.create.length + pPlan.update.length === 0) api.note('rules', 'unchanged', `${cfg.jurisdiction_profiles.length} profiles in the file, ${rules.length} versions recorded`);
  if (!ctx.dry) rules = await api.list(`/national/environments/${env.id}/rules`, tk.admin);

  // -------------------------------------------------------------- 6. availability
  const pkg = await api.get(`/national/environments/${env.id}/package`, tk.admin);
  const platforms = await api.list('/global/platforms', tk.admin);
  const catalogue = new Map<string, CatalogueModule>((await api.list('/global/modules', tk.admin)).map((m) => [m.code, m]));
  for (const p of cfg.platform_availability) {
    const g = platforms.find((x) => x.code === p.platform);
    if (!g) { api.note('platform availability', 'conflict', `${p.platform} is not a registered platform`); continue; }
    const cur = (pkg.platform_availability as { platform: string; status: string }[]).find((x) => x.platform === p.platform);
    if (cur?.status === p.status) { api.note('platform availability', 'unchanged', `${p.platform}: ${p.status}`); continue; }
    await api.write('platform availability', cur ? 'update' : 'create', `${p.platform}: ${cur?.status ?? 'none'} -> ${p.status}`, 'PUT', `/national/environments/${env.id}/platforms/${g.id}`,
      tk.admin, { status: p.status, note: p.note ?? null, reason: why });
  }
  const lawApproved = approvedInForce(rules, 'intelligence_law', ctx.today);
  const availability = new Map<string, string>((pkg.service_availability as { module: string; status: string }[]).map((s) => [s.module, s.status]));
  for (const m of cfg.service_availability) {
    const g = catalogue.get(m.module);
    if (!g) { api.note('service availability', 'conflict', `${m.module} is not in the module catalogue`); continue; }
    const cur = (pkg.service_availability as { module: string; status: string; restriction_note: string | null }[]).find((x) => x.module === m.module);
    if (cur && cur.status === m.status && (cur.restriction_note ?? null) === (m.restriction_note ?? null)) { api.note('service availability', 'unchanged', `${m.module}: ${m.status}`); continue; }
    if (m.status === 'available' && g.requires_legal_authorisation && !lawApproved) {
      api.note('service availability', 'blocked', `${m.module}: needs an approved intelligence-law profile in force before it can be available; left ${cur?.status ?? 'unset'}`);
      continue;
    }
    await api.write('service availability', cur ? 'update' : 'create', `${m.module}: ${cur?.status ?? 'none'} -> ${m.status}`, 'PUT', `/national/environments/${env.id}/modules/${g.id}`,
      tk.admin, { status: m.status, restriction_note: m.restriction_note ?? null, reason: why });
    availability.set(m.module, m.status);
  }

  // -------------------------------------------------------------- 7. activation (needs counsel's approval)
  let envActive = env.status === 'active';
  if (!envActive) {
    if (approvedInForce(rules, 'data_protection', ctx.today) && desired.activate_when_approved) {
      if (env.status === 'suspended' || env.status === 'retired') api.note('environment', 'blocked', `the environment is ${env.status}; resuming it is a decision for THYRON staff`);
      else {
        await api.write('environment', 'update', `${desired.name}: activated (an approved data-protection profile is in force)`, 'POST', `/national/environments/${env.id}/activate`, tk.admin, { reason: why });
        envActive = !ctx.dry;
      }
    } else {
      api.note('environment', 'blocked', `${desired.name} stays ${env.status}: activation needs a data-protection profile approved by a second THYRON super administrator `
        + 'who names the qualified counsel who reviewed it, and in force. The customer can be onboarded and contracted, but cannot go live until then.');
    }
  }

  // -------------------------------------------------------------- 8. the customer
  const c = pilot.customer;
  const tenants = await api.list('/global/tenants', tk.admin);
  let tenant = tenants.find((t) => t.legal_name === c.legal_name && t.national_environment_id === env.id);
  if (!tenant) {
    const r = await api.write('customer', 'create', `onboard ${c.legal_name} (${c.tenant_type}, ${c.edition}); owner invitation to ${c.owner_email}`, 'POST', '/global/tenants', tk.admin,
      { national_environment_id: env.id, tenant_type: c.tenant_type, edition: c.edition, legal_name: c.legal_name,
        ...(c.registration_country ? { registration_country: c.registration_country } : {}), owner_email: c.owner_email });
    if (!r) block('dry run: the customer does not exist yet, so its contract, licence and modules cannot be planned further');
    tenant = r.tenant;
    out.secrets.push({ email: r.owner_invitation.email, role_code: 'tenant_owner', token: r.owner_invitation.token });
  } else {
    if (tenant.tenant_type !== c.tenant_type || tenant.edition !== c.edition) {
      api.note('customer', 'conflict', `${c.legal_name} exists as ${tenant.tenant_type}/${tenant.edition}; the file says ${c.tenant_type}/${c.edition}. A customer's category and edition are not changed here.`);
    } else api.note('customer', 'unchanged', `${c.legal_name} (${tenant.status})`);
  }
  out.ids.tenant = tenant.id;

  // Add-ons switched on per customer by platform administration (D-14).
  const approvedAddons = new Set<string>();
  if ((pilot.addons ?? []).length > 0) {
    const addons = await api.list(`/global/tenants/${tenant.id}/addons`, tk.admin);
    for (const code of pilot.addons ?? []) {
      if (addons.some((a) => a.module_code === code && a.revoked_at === null)) { approvedAddons.add(code); api.note('add-on', 'unchanged', `${code} is switched on`); continue; }
      if (code !== 'own_mention_monitoring') { api.note('add-on', 'conflict', `${code}: the API switches on only own_mention_monitoring`); continue; }
      await api.write('add-on', 'create', `${code} switched on for ${c.legal_name}`, 'PUT', `/global/tenants/${tenant.id}/addons/${code}`, tk.admin, { enabled: true, reason: pilotWhy });
      approvedAddons.add(code);
    }
  }

  // -------------------------------------------------------------- 9. contract (pilot terms)
  const k = pilot.contract;
  const currency = String(desired.default_currency);
  const contracts = await api.list(`/global/contracts?tenant_id=${tenant.id}`, tk.commercial);
  let contract = contracts.find((x) => x.reference === k.reference);
  if (!contract) {
    contract = await api.write('contract', 'create', `${k.reference}: pilot, ${k.term_start} to ${k.term_end}, in ${currency}${k.approval_authority ? `, approval ${k.approval_authority}` : ''}`,
      'POST', '/global/contracts', tk.commercial, { tenant_id: tenant.id, reference: k.reference, contract_type: 'pilot',
        ...(k.approval_authority ? { approval_authority: k.approval_authority } : {}), term_start: k.term_start, term_end: k.term_end,
        currency, ...(k.total_contract_value_minor != null ? { total_contract_value_minor: k.total_contract_value_minor } : {}) });
    if (!contract) contract = { id: null, status: 'draft', currency, term_start: k.term_start };
  } else {
    if (contract.currency !== currency) api.note('contract', 'conflict', `${k.reference} is in ${contract.currency}; the country's currency is ${currency}. A contract's currency is not changed here.`);
    if (contract.contract_type !== 'pilot') api.note('contract', 'conflict', `${k.reference} is a ${contract.contract_type} contract, not a pilot`);
    const terms: Record<string, unknown> = {};
    if (contract.term_start !== k.term_start) terms.term_start = k.term_start;
    if (contract.term_end !== k.term_end) terms.term_end = k.term_end;
    if (k.total_contract_value_minor != null && Number(contract.total_contract_value_minor) !== k.total_contract_value_minor) terms.total_contract_value_minor = k.total_contract_value_minor;
    if (Object.keys(terms).length > 0) {
      if (['draft', 'negotiation'].includes(contract.status)) {
        contract = (await api.write('contract', 'update', `${k.reference}: ${Object.keys(terms).join(', ')}`, 'PATCH', `/global/contracts/${contract.id}`, tk.commercial, { ...terms, reason: pilotWhy })) ?? contract;
      } else api.note('contract', 'conflict', `${k.reference} is ${contract.status}: ${Object.keys(terms).join(', ')} differ, and signed terms change only by amendment`);
    } else api.note('contract', 'unchanged', `${k.reference} (${contract.status})`);
  }
  out.ids.contract = contract.id;
  if (['draft', 'negotiation'].includes(contract.status)) {
    if (!k.signature) block(`contract ${k.reference} is ${contract.status}: once it is signed, list its signed documents in contract.signature, then run again`);
    if (!contract.id) block('dry run: the contract does not exist yet');
    // The signed documents (§9.1), each recorded once.
    const recorded = await api.list(`/global/contracts/${contract.id}/documents`, tk.commercial);
    for (const d of k.signature!.documents ?? []) {
      if (recorded.some((x) => x.document_type === d.document_type && x.content_sha256 === d.content_sha256)) {
        api.note('contract document', 'unchanged', `${d.document_type} is recorded`);
        continue;
      }
      await api.write('contract document', 'create', `${k.reference}: ${d.document_type}`, 'POST', `/global/contracts/${contract.id}/documents`, tk.commercial,
        { document_type: d.document_type, storage_key: d.storage_key, content_sha256: d.content_sha256, ...(d.title ? { title: d.title } : {}), reason: pilotWhy });
    }
    if (!ctx.dry) {
      const lc = await api.get(`/global/contracts/${contract.id}/lifecycle`, tk.commercial);
      if (!lc.signable) {
        const missing = lc.missing_documents.signature as string[];
        const unmet = (lc.approval.unmet as { capacity: string }[]).map((u) => u.capacity);
        block(`contract ${k.reference} cannot be signed yet: ${[missing.length ? `documents missing (${missing.join(', ')})` : '',
          unmet.length ? `approvals to record in the global administration, by someone other than its recorder (${[...new Set(unmet)].join(', ')})` : '',
          lc.draft_ip_schedules > 0 ? 'IP schedules to approve' : ''].filter(Boolean).join('; ')}; then run again`);
      }
    }
    contract = (await api.write('contract', 'update', `${k.reference}: signed, under its recorded approvals`, 'PATCH', `/global/contracts/${contract.id}`, tk.commercial,
      { status: 'signed', ...(k.signature!.signed_at ? { signed_at: k.signature!.signed_at } : {}), reason: pilotWhy })) ?? { ...contract, status: 'signed' };
  }
  if (contract.status === 'signed' && contract.term_start <= ctx.today) {
    contract = (await api.write('contract', 'update', `${k.reference}: active (its term has started)`, 'PATCH', `/global/contracts/${contract.id}`, tk.commercial,
      { status: 'active', reason: pilotWhy })) ?? { ...contract, status: 'active' };
  }
  if (['expired', 'terminated'].includes(contract.status)) block(`contract ${k.reference} is ${contract.status}`);

  // -------------------------------------------------------------- 10. licence and its terms
  const L = pilot.licence;
  if (!contract.id) block('dry run: the contract does not exist yet');
  const licences = await api.list(`/global/licences?tenant_id=${tenant.id}`, tk.commercial);
  let licence = licences.find((x) => x.contract_id === contract.id && x.status !== 'terminated');
  if (!licence) {
    licence = await api.write('licence', 'create', `${L.licence_model}, ${c.edition}, ${L.term_months ?? ''} months from ${L.term_start}`, 'POST', '/global/licences', tk.commercial,
      { contract_id: contract.id, licence_model: L.licence_model, edition: c.edition, licensed_entity: L.licensed_entity, term_start: L.term_start,
        ...(L.term_months ? { term_months: L.term_months } : {}), ...(L.licensed_version_scope ? { licensed_version_scope: L.licensed_version_scope } : {}) });
    if (!licence) block('dry run: the licence does not exist yet');
  } else {
    const differs = licence.licence_model !== L.licence_model || licence.edition !== c.edition || licence.licensed_entity !== L.licensed_entity
      || licence.term_start !== L.term_start || (L.term_months ?? null) !== (licence.term_months ?? null);
    if (differs) api.note('licence', 'conflict', 'the licence differs from the file; its terms never change (issue a new licence)');
    else api.note('licence', 'unchanged', `${licence.licence_model} ${licence.term_start} to ${licence.term_end ?? 'perpetual'} (${licence.status})`);
  }
  out.ids.licence = licence.id;
  if (licence.status !== 'active') block(`licence ${licence.id} is ${licence.status}; it is restored by THYRON commercial administration`);

  const wantTerms = { connected_accounts: 0, api_requests_per_minute: 600, data_limits: {}, affiliates: [], subcontracting_rights: null, partner_rights: null,
    renewal_terms: null, ...L.terms };
  const terms = await api.get(`/global/licences/${licence.id}/terms`, tk.commercial, true);
  const termsDiffer = !terms || Object.entries(wantTerms).some(([key, v]) => !same(terms[key], v));
  let recordedTerms = terms;
  if (termsDiffer) {
    recordedTerms = (await api.write('licence terms', terms ? 'update' : 'create', `jurisdictions ${wantTerms.jurisdictions.join(', ')}; ${wantTerms.environments} environment(s); `
      + `${wantTerms.institutional_users} users; ${wantTerms.deployment_model}`, 'PUT', `/global/licences/${licence.id}/terms`, tk.commercial, { ...wantTerms, reason: pilotWhy }, true)) ?? wantTerms;
  } else api.note('licence terms', 'unchanged', `jurisdictions ${terms.jurisdictions.join(', ')}`);

  // -------------------------------------------------------------- 11. module entitlements
  const entitlements = await api.list(`/global/entitlements?tenant_id=${tenant.id}`, tk.commercial);
  const mPlan = planModules({ wanted: pilot.modules, availability, catalogue, tenantType: c.tenant_type, approvedAddons, existing: entitlements });
  for (const m of mPlan.present) api.note('module', 'unchanged', `${m} is active`);
  for (const s of mPlan.skipped) api.note('module', 'skipped', `${s.module}: ${s.reason}`);
  for (const m of mPlan.activate) {
    await api.write('module', 'create', `${m.code} activated for the whole customer`, 'POST', '/global/entitlements', tk.commercial,
      { licence_id: licence.id, module_code: m.code, ...(m.limits ? { limits: m.limits } : {}), ...(m.charge ? { charge: m.charge } : {}), reason: pilotWhy });
  }

  // -------------------------------------------------------------- 12. deployment registration
  const dep = pilot.deployment;
  const registrations = await api.list(`/global/deployment-registrations?tenant_id=${tenant.id}`, tk.commercial);
  const reg = registrations.find((r) => r.licence_id === licence.id && ['planned', 'provisioning', 'active', 'decommissioning'].includes(r.status));
  if (!reg) {
    const problem = residencyProblem(desired, dep);
    if (problem) {
      api.note('deployment registration', 'conflict', `refused before calling the API (${problem.code}): ${problem.outside.join(', ')} outside ${iso}'s regions`);
      throw new PilotError(`the deployment's locations break ${iso}'s residency rules (${problem.code}): ${problem.outside.join(', ')}`, problem.code, 422);
    }
    const gid = dep.platform_deployment ? deploymentIds.get(dep.platform_deployment) : undefined;
    const r = await api.write('deployment registration', 'create', `${dep.technical_mode} (${dep.deployment_model}), planned; data ${dep.data_storage_locations.join(', ')}, backup ${dep.backup_locations.join(', ')}`,
      'POST', '/global/deployment-registrations', tk.commercial, { licence_id: licence.id, deployment_model: dep.deployment_model, technical_mode: dep.technical_mode,
        ...(gid ? { global_deployment_id: gid } : {}), data_storage_locations: dep.data_storage_locations, processing_locations: dep.processing_locations,
        backup_locations: dep.backup_locations, access_locations: dep.access_locations, ai_processing_locations: dep.ai_processing_locations ?? [],
        customer_managed_keys: dep.customer_managed_keys ?? false, vendor_access: dep.vendor_access ?? 'just_in_time',
        ...(dep.transfer_mechanism ? { transfer_mechanism: dep.transfer_mechanism } : {}), reason: pilotWhy });
    if (r) out.ids.registration = r.id;
  } else {
    out.ids.registration = reg.id;
    const differ = ['data_storage_locations', 'processing_locations', 'backup_locations', 'access_locations', 'ai_processing_locations']
      .filter((f) => !same(reg[f], (dep as unknown as Record<string, unknown>)[f] ?? []));
    if (differ.length > 0) api.note('deployment registration', 'conflict', `${differ.join(', ')} differ from the file; moving data is a deliberate, logged change and is not made here`);
    else api.note('deployment registration', 'unchanged', `${reg.technical_mode} (${reg.status})`);
  }

  // -------------------------------------------------------------- 13. the licence file's fields
  const enabled = (ctx.dry ? entitlements : await api.list(`/global/entitlements?tenant_id=${tenant.id}`, tk.commercial))
    .filter((e) => e.enabled && e.workspace_id === null).map((e) => e.module_code as string);
  if (recordedTerms) out.licenceDocument = licenceDocument(licence, recordedTerms, ctx.dry ? [...enabled, ...mPlan.activate.map((m) => m.code)] : enabled, new Date().toISOString());

  // -------------------------------------------------------------- 14. go live
  if (tenant.status === 'onboarding') {
    if (!pilot.go_live) block(`${c.legal_name} stays onboarding (go_live is not set in the pilot definition)`);
    if (!envActive) block(`${c.legal_name} cannot go live until ${desired.name} is active (counsel's approval of the data-protection rules)`);
    if (!['signed', 'active'].includes(contract.status)) block(`${c.legal_name} cannot go live before its contract is signed`);
    tenant = (await api.write('customer', 'update', `${c.legal_name}: live`, 'PATCH', `/global/tenants/${tenant.id}`, tk.admin,
      { status: 'active', ...(c.vetting ? { vetting_level: c.vetting.level, vetted_by: c.vetting.vetted_by } : {}), reason: pilotWhy })) ?? { ...tenant, status: 'active' };
  } else if (tenant.status !== 'active') block(`${c.legal_name} is ${tenant.status}`);

  // -------------------------------------------------------------- 15. the customer's own set-up (owner's token)
  if (!tk.customer) block(`the customer's owner (${c.owner_email}) must accept the invitation and run the remaining steps with THYRON_CUSTOMER_TOKEN: `
    + `${pilot.workspaces.length} workspaces and ${pilot.administrators.length} invitations`);
  if (ctx.dry && tenant.status !== 'active') block('dry run: the customer is not live yet, so its workspaces cannot be planned');
  const orgs = await api.list('/organisations', tk.customer);
  const root = orgs.find((o) => o.parent_organisation_id === null && o.legal_name === c.legal_name) ?? orgs.find((o) => o.parent_organisation_id === null);
  if (!root) block('the customer\'s token sees no root organisation: is it the pilot customer\'s owner?');
  if (orgs.some((o) => o.tenant_id !== tenant.id)) block('the customer token belongs to another customer');
  const workspaces = await api.list('/workspaces', tk.customer);
  const wsIds = new Map<string, string>(workspaces.map((w) => [w.name, w.id]));
  for (const w of pilot.workspaces) {
    if (wsIds.has(w.name)) { api.note('workspace', 'unchanged', w.name); continue; }
    const r = await api.write('workspace', 'create', w.name, 'POST', '/workspaces', tk.customer, { organisation_id: root.id, name: w.name, ...(w.purpose ? { purpose: w.purpose } : {}) });
    wsIds.set(w.name, r?.id ?? `(new ${w.name})`);
  }
  const invitations = await api.list('/invitations', tk.customer);
  for (const i of planInvitations(invitations, pilot.administrators, wsIds)) {
    const r = await api.write('invitation', 'create', `${i.email} as ${i.role_code}${i.workspace_id ? ' in a workspace' : ''}`, 'POST', '/memberships', tk.customer, i);
    if (r) out.secrets.push({ email: r.email, role_code: r.role_code, token: r.token });
  }
  if (invitations.length > 0 && planInvitations(invitations, pilot.administrators, wsIds).length === 0) api.note('invitation', 'unchanged', `${pilot.administrators.length} administrators invited`);
  out.ids.organisation = root.id;
}

// ================================================================ command line
export function fetchTransport(baseUrl: string): Transport {
  const base = baseUrl.replace(/\/+$/, '');
  return {
    async request(method, path, token, body) {
      const r = await fetch(`${base}${path}`, { method, headers: { Authorization: `Bearer ${token}`, Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await r.text();
      let parsed: unknown = null;
      try { parsed = text ? JSON.parse(text) : null; } catch { parsed = { code: 'http.not_json' }; }
      return { status: r.status, body: parsed };
    },
  };
}

function parseArgs(argv: string[]) {
  const a: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]!;
    if (!k.startsWith('--')) throw new PilotError(`unexpected argument ${k}`, 'pilot.usage');
    if (['--dry-run', '--json', '--help'].includes(k)) a[k.slice(2)] = true;
    else { const v = argv[++i]; if (v === undefined) throw new PilotError(`${k} needs a value`, 'pilot.usage'); a[k.slice(2)] = v; }
  }
  return a;
}

const USAGE = `usage: node tools/pilot/provision.ts --national-config FILE --pilot FILE [--dry-run] [--json] [--secrets-out FILE] [--licence-out FILE]
environment: THYRON_API_URL, THYRON_STAFF_ADMIN_TOKEN, THYRON_COMMERCIAL_TOKEN, THYRON_CUSTOMER_TOKEN (after the owner has accepted)`;

async function main() {
  const fs = process.getBuiltinModule('node:fs') as typeof import('node:fs');
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args['national-config'] || !args.pilot) { console.log(USAGE); process.exit(args.help ? 0 : 2); }
  const url = process.env.THYRON_API_URL;
  if (!url) throw new PilotError('THYRON_API_URL is not set', 'pilot.usage');
  const read = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));
  const cfg = read(String(args['national-config'])) as NationalConfig;
  const pilot = read(String(args.pilot)) as PilotDefinition;
  const tokens: Tokens = { admin: process.env.THYRON_STAFF_ADMIN_TOKEN, commercial: process.env.THYRON_COMMERCIAL_TOKEN, customer: process.env.THYRON_CUSTOMER_TOKEN };
  const r = await provision(cfg, pilot, fetchTransport(url), tokens, { dryRun: Boolean(args['dry-run']), source: String(args.pilot) });
  if (r.secrets.length > 0) {
    if (typeof args['secrets-out'] === 'string') {
      fs.writeFileSync(args['secrets-out'], JSON.stringify(r.secrets, null, 2) + '\n', { mode: 0o600 });
    } else {
      console.error(`warning: ${r.secrets.length} one-time invitation token(s) were issued and not kept (no --secrets-out). Revoke and invite again to reissue them.`);
    }
  }
  if (r.licenceDocument && typeof args['licence-out'] === 'string') fs.writeFileSync(args['licence-out'], JSON.stringify(r.licenceDocument, null, 2) + '\n');
  if (args.json) console.log(JSON.stringify({ ...r, secrets: r.secrets.map((s) => ({ email: s.email, role_code: s.role_code })) }, null, 2));
  else {
    console.log(`${args['dry-run'] ? 'DRY RUN: nothing was changed. ' : ''}${cfg.country.iso_code} / ${pilot.contract.reference}`);
    for (const x of r.actions) console.log(`  ${x.kind.padEnd(9)} ${x.step}: ${x.detail}`);
    if (r.licenceDocument) {
      console.log('\nLicence fields for `licence issue` (packages/release-tools):');
      console.log(JSON.stringify(r.licenceDocument, null, 2));
    }
    console.log(r.outcome === 'complete' ? '\ncomplete: running again changes nothing' : `\nstopped: ${r.blocked}`);
  }
  process.exit(r.outcome === 'complete' ? 0 : 3);
}

if (process.argv[1] && /provision\.ts$/.test(process.argv[1])) {
  main().catch((e: unknown) => {
    console.error(e instanceof PilotError ? `error (${e.code}): ${e.message}` : e);
    process.exit(1);
  });
}
