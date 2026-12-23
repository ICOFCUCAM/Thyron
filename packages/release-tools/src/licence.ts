import type { KeyObject } from 'node:crypto';
import { canonicalHash, isDate, isObject, isTimestamp, tryParseJson } from './canonical';
import type { RevocationList } from './revocation';
import type { Signer } from './signer';
import { signPayload, signPayloadWith, verifySignature, type SignatureEnvelope, type TrustedKeys } from './keys';
import { isValidRange, isValidVersion, satisfies } from './semver';

/**
 * Signed licence files that need no call home (spec 10 §6.3; spec 11 §4).
 * The fields follow `commercial.licences` and `commercial.licence_entitlements`
 * (migration 0004) and the entitlements list of spec 11 §4.3.
 *
 * Validity, as the database's security.module_enabled() reads it:
 *  - subscription: valid on day d when term_start <= d < term_end, and
 *    term_end = term_start + term_months (12, 36 or 60), as the
 *    licence_term_rules constraint requires. After term_end a grace period
 *    of LICENCE_GRACE_DAYS (30) days follows, by the owner's decision: the
 *    licence is still valid, but marked in grace with a warning, until
 *    term_end + 30 days (exclusive).
 *  - perpetual: never expires (spec 10 §6.3, spec 11 §17); valid from
 *    term_start, and only for running versions inside licensed_version_scope.
 *    Its maintenance (spec 11 §4.2, C-003; commercial.maintenance_periods,
 *    migration 0035) decides which later releases it may install:
 *    maintenance_until is the end (exclusive) of its latest maintenance
 *    period, and a release published before that day is an update it is
 *    entitled to (checkUpdateEntitlement). Without maintenance it keeps
 *    running, with no updates.
 * Days are UTC calendar days.
 */

export const LICENCE_FORMAT = 'thyron.licence/1';
export const LICENCE_FILE_FORMAT = 'thyron.licence-file/1';

export const EDITIONS = ['institutional', 'enterprise', 'agency', 'national', 'sovereign'] as const;
export const DEPLOYMENT_MODELS = ['vendor_operated', 'customer_operated', 'hybrid'] as const;
export const SUBSCRIPTION_TERMS = [12, 36, 60] as const;

export interface Licence {
  format: typeof LICENCE_FORMAT;
  licence_id: string;
  tenant_id?: string;
  contract_id?: string;
  licence_model: 'subscription' | 'perpetual';
  edition: (typeof EDITIONS)[number];
  licensed_entity: string;
  /** Required for perpetual licences; optional for subscriptions. A semver range, e.g. ">=2.0.0 <3.0.0" or "^2.1". */
  licensed_version_scope?: string;
  /** Subscriptions only: 12, 36 or 60. */
  term_months?: number;
  term_start: string;
  /** Subscriptions only: term_start + term_months (exclusive). */
  term_end?: string;
  /**
   * Subscriptions only, optional, set by contract: the date by which a fresh
   * licence file must be issued. From that day the licence runs in grace, and
   * 30 days later it stops, so a site that is cut off from THYRON cannot run
   * on a suspended or terminated contract for longer than that.
   */
  refresh_by?: string;
  /**
   * Perpetual licences only, optional: the end (exclusive) of the latest
   * maintenance period, commercial.updates_entitled_until() (migration 0035).
   * Releases published before it may be installed; the licence itself never
   * depends on it.
   */
  maintenance_until?: string;
  deployment_model: (typeof DEPLOYMENT_MODELS)[number];
  jurisdictions: string[];
  environments: number;
  institutional_users: number;
  connected_accounts?: number;
  modules: string[];
  affiliates?: string[];
  exclusive?: boolean;
  transferable?: boolean;
  support_entitlement?: string;
  issued_at: string;
}

export interface LicenceFile {
  format: typeof LICENCE_FILE_FORMAT;
  licence: Licence;
  signature: SignatureEnvelope;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** term_start + months, with PostgreSQL's rule: the day is clamped to the end of a shorter month. */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12), nm = total % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${String(ny).padStart(4, '0')}-${String(nm + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

const isCount = (v: unknown, min: number) => typeof v === 'number' && Number.isSafeInteger(v) && v >= min;
const isStringList = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string' && x !== '');

/** The rule checks of a licence document (no signature, no dates against today). */
export function checkLicenceShape(l: unknown): string[] {
  const p: string[] = [];
  if (!isObject(l)) return ['the licence is not a JSON object'];
  if (l.format !== LICENCE_FORMAT) p.push(`the licence format must be ${LICENCE_FORMAT}`);
  if (typeof l.licence_id !== 'string' || !UUID.test(l.licence_id)) p.push('licence_id must be a UUID');
  for (const k of ['tenant_id', 'contract_id']) if (l[k] !== undefined && (typeof l[k] !== 'string' || !UUID.test(l[k] as string))) p.push(`${k} must be a UUID`);
  if (l.licence_model !== 'subscription' && l.licence_model !== 'perpetual') p.push('licence_model must be subscription or perpetual');
  if (!EDITIONS.includes(l.edition as never)) p.push(`edition must be one of ${EDITIONS.join(', ')}`);
  if (typeof l.licensed_entity !== 'string' || l.licensed_entity.trim() === '') p.push('licensed_entity is required');
  if (!DEPLOYMENT_MODELS.includes(l.deployment_model as never)) p.push(`deployment_model must be one of ${DEPLOYMENT_MODELS.join(', ')}`);
  if (!isStringList(l.jurisdictions) || (l.jurisdictions as string[]).length === 0) p.push('jurisdictions must list at least one jurisdiction');
  if (!isCount(l.environments, 1)) p.push('environments must be a whole number of at least 1');
  if (!isCount(l.institutional_users, 1)) p.push('institutional_users must be a whole number of at least 1');
  if (l.connected_accounts !== undefined && !isCount(l.connected_accounts, 0)) p.push('connected_accounts must be a whole number');
  if (!isStringList(l.modules)) p.push('modules must be a list of module codes');
  if (l.affiliates !== undefined && !isStringList(l.affiliates)) p.push('affiliates must be a list of names');
  for (const k of ['exclusive', 'transferable']) if (l[k] !== undefined && typeof l[k] !== 'boolean') p.push(`${k} must be true or false`);
  if (!isTimestamp(l.issued_at)) p.push('issued_at must be a UTC timestamp');
  if (!isDate(l.term_start)) p.push('term_start must be a date (YYYY-MM-DD)');
  const scope = l.licensed_version_scope;
  if (scope !== undefined && (typeof scope !== 'string' || !isValidRange(scope))) p.push('licensed_version_scope is not a valid version range');
  if (l.licence_model === 'perpetual') {
    if (scope === undefined) p.push('a perpetual licence must state licensed_version_scope');
    if (l.term_end !== undefined || l.term_months !== undefined) p.push('a perpetual licence has no term_end or term_months: it never expires');
  }
  if (l.licence_model === 'subscription') {
    if (!SUBSCRIPTION_TERMS.includes(l.term_months as never)) p.push('a subscription term_months must be 12, 36 or 60');
    if (!isDate(l.term_end)) p.push('a subscription must state term_end (YYYY-MM-DD)');
    else if (isDate(l.term_start) && SUBSCRIPTION_TERMS.includes(l.term_months as never) && l.term_end !== addMonths(l.term_start, l.term_months as number))
      p.push(`term_end must be term_start plus ${String(l.term_months)} months (${addMonths(l.term_start, l.term_months as number)})`);
  }
  if (l.maintenance_until !== undefined) {
    if (l.licence_model !== 'perpetual') p.push('only a perpetual licence has maintenance_until: a subscription includes its updates');
    else if (!isDate(l.maintenance_until)) p.push('maintenance_until must be a date (YYYY-MM-DD)');
    else if (isDate(l.term_start) && l.maintenance_until <= l.term_start) p.push('maintenance_until must fall after term_start');
  }
  if (l.refresh_by !== undefined) {
    if (l.licence_model !== 'subscription') p.push('only a subscription can have refresh_by: perpetual licences must keep running');
    else if (!isDate(l.refresh_by)) p.push('refresh_by must be a date (YYYY-MM-DD)');
    else if (isDate(l.term_start) && isDate(l.term_end) && !(l.refresh_by > l.term_start && l.refresh_by <= l.term_end))
      p.push('refresh_by must fall after term_start and no later than term_end');
  }
  return p;
}

/** Signs a licence with a Signer (an HSM or key service). Throws when the licence breaks the rules. */
export async function issueLicenceWith(licence: Licence, signer: Signer, signedAt: Date = new Date()): Promise<LicenceFile> {
  const problems = checkLicenceShape(licence);
  if (problems.length) throw new Error(`the licence cannot be issued: ${problems.join('; ')}`);
  return { format: LICENCE_FILE_FORMAT, licence, signature: await signPayloadWith(canonicalHash(licence), 'licence', signer, signedAt) };
}

/** Signs a licence. Throws when the licence breaks the rules (issuing is the vendor's step). */
export function issueLicence(licence: Licence, privateKey: KeyObject, signedAt: Date = new Date()): LicenceFile {
  const problems = checkLicenceShape(licence);
  if (problems.length) throw new Error(`the licence cannot be issued: ${problems.join('; ')}`);
  return { format: LICENCE_FILE_FORMAT, licence, signature: signPayload(canonicalHash(licence), 'licence', privateKey, signedAt) };
}

export interface LicenceCheckOptions {
  trustedKeys: TrustedKeys;
  /** The version of THYRON that is running. Required to check a perpetual licence's scope. */
  runningVersion?: string;
  /** The moment to check at; defaults to now. */
  at?: Date;
  /** When set, the licence must name this entity. */
  licensedEntity?: string;
  /** When set, the licence must include this module. */
  module?: string;
  /** A verified cancellation list (verifyRevocationList): a licence it lists is refused from the entry's effective date. */
  revocations?: RevocationList;
}

export interface UpdateEntitlement { entitled: boolean; reason?: string }

/**
 * Whether a licence may install a release published on releasedOn
 * (YYYY-MM-DD, UTC): a subscription in its term receives every release; a
 * perpetual licence only those published while its maintenance was current
 * (before maintenance_until), as commercial.release_entitlement decides
 * (C-003). The release must also satisfy licensed_version_scope, which
 * verifyLicence checks for the running version.
 */
export function checkUpdateEntitlement(l: Licence, releasedOn: string): UpdateEntitlement {
  if (!isDate(releasedOn)) return { entitled: false, reason: 'the release date must be a date (YYYY-MM-DD)' };
  if (l.licence_model === 'subscription') return { entitled: true };
  if (l.maintenance_until === undefined) return { entitled: false, reason: 'the perpetual licence has no maintenance: it keeps running its licensed versions, without updates' };
  if (releasedOn >= l.maintenance_until) {
    return { entitled: false, reason: `the release was published on ${releasedOn}, after maintenance ended on ${l.maintenance_until}: renew maintenance to install it` };
  }
  return { entitled: true };
}

/** Days a subscription stays valid after term_end, by the owner's decision (ADR-0035). */
export const LICENCE_GRACE_DAYS = 30;

export interface LicenceCheck {
  valid: boolean;
  reasons: string[];
  /** Problems that do not make the licence invalid, such as running in the grace period. */
  warnings: string[];
  /** True when a subscription is past term_end but inside its grace period. */
  inGrace?: boolean;
  /** The first day on which a subscription is no longer valid even in grace; null for a perpetual licence. */
  graceUntil?: string | null;
  licence?: Licence;
  keyId?: string;
  /** term_end, the first day of the grace period; null for a perpetual licence. */
  validUntil?: string | null;
  daysRemaining?: number | null;
}

const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: string, n: number) => dayOf(new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000));
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/**
 * Verifies a licence file offline. Accepts the file's text or parsed JSON.
 * Never throws: every problem is returned as a reason.
 */
export function verifyLicence(file: unknown, opts: LicenceCheckOptions): LicenceCheck {
  try {
    return check(typeof file === 'string' ? tryParseJson(file) : file, opts);
  } catch (e) {
    return { valid: false, reasons: [`the licence could not be checked: ${(e as Error).message}`], warnings: [] };
  }
}

function check(f: unknown, opts: LicenceCheckOptions): LicenceCheck {
  if (!isObject(f)) return { valid: false, reasons: ['the licence file is not a JSON object'], warnings: [] };
  if (f.format !== LICENCE_FILE_FORMAT) return { valid: false, reasons: [`the licence file format must be ${LICENCE_FILE_FORMAT}`], warnings: [] };
  const reasons = checkLicenceShape(f.licence);
  let hash: string;
  try {
    hash = canonicalHash(f.licence);
  } catch (e) {
    return { valid: false, reasons: [...reasons, `the licence cannot be hashed: ${(e as Error).message}`], warnings: [] };
  }
  const sig = verifySignature(f.signature, hash, 'licence', opts.trustedKeys);
  reasons.push(...sig.problems);
  if (!isObject(f.licence) || reasons.length) return { valid: false, reasons, warnings: [], keyId: sig.keyId };

  const l = f.licence as unknown as Licence;
  const at = opts.at ?? new Date();
  const today = dayOf(at);
  if (sig.signedAt && Date.parse(sig.signedAt) > at.getTime()) reasons.push(`the licence is signed in the future (${sig.signedAt})`);
  if (today < l.term_start) reasons.push(`the licence starts on ${l.term_start}`);
  const warnings: string[] = [];
  let validUntil: string | null = null;
  let graceUntil: string | null = null;
  let inGrace = false;
  if (l.licence_model === 'subscription') {
    validUntil = l.term_end!;
    graceUntil = addDays(l.term_end!, LICENCE_GRACE_DAYS);
    if (today >= graceUntil) reasons.push(`the subscription ended on ${l.term_end} and its ${LICENCE_GRACE_DAYS}-day grace period ended on ${graceUntil}`);
    else if (today >= l.term_end!) {
      inGrace = true;
      warnings.push(`the subscription ended on ${l.term_end}; it runs in its ${LICENCE_GRACE_DAYS}-day grace period until ${graceUntil} (exclusive): renew it`);
    }
    if (l.refresh_by !== undefined && l.refresh_by < l.term_end!) {
      const refreshGrace = addDays(l.refresh_by, LICENCE_GRACE_DAYS);
      if (refreshGrace < graceUntil) { validUntil = l.refresh_by; graceUntil = refreshGrace; }
      if (today >= refreshGrace) reasons.push(`the licence file was due to be refreshed by ${l.refresh_by} and its ${LICENCE_GRACE_DAYS}-day grace period ended on ${refreshGrace}`);
      else if (today >= l.refresh_by) {
        inGrace = true;
        warnings.push(`the licence file was due to be refreshed by ${l.refresh_by}; it runs in its ${LICENCE_GRACE_DAYS}-day grace period until ${refreshGrace} (exclusive): obtain a fresh licence file`);
      }
    }
  }
  const revoked = opts.revocations?.entries.find((e) => e.licence_id === l.licence_id);
  if (revoked && Date.parse(revoked.effective_at) <= at.getTime())
    reasons.push(`the licence was ${revoked.status} on ${revoked.effective_at} (cancellation list ${opts.revocations!.sequence}): ${revoked.reason}`);
  else if (revoked) warnings.push(`the licence will be ${revoked.status} on ${revoked.effective_at}: ${revoked.reason}`);
  if (l.licensed_version_scope !== undefined) {
    if (opts.runningVersion === undefined) reasons.push('the running version is needed to check licensed_version_scope');
    else if (!isValidVersion(opts.runningVersion)) reasons.push(`the running version ${opts.runningVersion} is not a semantic version`);
    else if (!satisfies(opts.runningVersion, l.licensed_version_scope)) reasons.push(`version ${opts.runningVersion} is outside the licensed scope ${l.licensed_version_scope}`);
  }
  if (opts.licensedEntity !== undefined && opts.licensedEntity !== l.licensed_entity) reasons.push(`the licence is for ${l.licensed_entity}, not ${opts.licensedEntity}`);
  if (opts.module !== undefined && !l.modules.includes(opts.module)) reasons.push(`the licence does not include module ${opts.module}`);
  return {
    valid: reasons.length === 0, reasons, warnings, inGrace, licence: l, keyId: sig.keyId, validUntil, graceUntil,
    daysRemaining: graceUntil === null ? null : Math.max(0, daysBetween(today, graceUntil)),
  };
}
