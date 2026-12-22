import { isObject, isTimestamp, isValidVersion } from '@thyron/release-tools';
import { DEPLOYMENT_CODE } from './x509';

/**
 * What crosses the hybrid link (spec 10 section 2: "metadata and updates
 * only"). The gateway offers exactly the operations below and nothing else.
 *
 * Plane B sends only:
 *  - a heartbeat: version, licence standing, health enumerations, observed
 *    locations (location codes), the cancellation list it holds and link state;
 *  - aggregate operational metrics: numbers under fixed names and values from
 *    fixed enumerations.
 * Neither schema has a field that can hold free text: every string is an
 * enumeration value or matches a short, closed pattern (a version, a location
 * code, a timestamp, a UUID), unknown fields are refused, and bodies are
 * limited in size. So customer content (posts, messages, case files,
 * evidence, names, credentials) has no place to go.
 *
 * Plane A sends only: the signed cancellation list, the signed release
 * manifests and the files of signed release bundles. Plane B verifies every
 * signature itself with the release-tools trusted keys.
 */

export const API_PREFIX = '/v1';

export type OperationName = 'heartbeat' | 'metrics' | 'cancellation_list' | 'release_index' | 'release_file';

export interface Operation {
  name: OperationName;
  method: 'GET' | 'POST';
  pattern: RegExp;
}

/** The allow-list. A request matching none of these is refused and audited. */
export const OPERATIONS: readonly Operation[] = [
  { name: 'heartbeat', method: 'POST', pattern: /^\/v1\/heartbeat$/ },
  { name: 'metrics', method: 'POST', pattern: /^\/v1\/metrics$/ },
  { name: 'cancellation_list', method: 'GET', pattern: /^\/v1\/cancellation-list$/ },
  { name: 'release_index', method: 'GET', pattern: /^\/v1\/releases$/ },
  { name: 'release_file', method: 'GET', pattern: /^\/v1\/releases\/([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)\/files\/([A-Za-z0-9._~%/-]+)$/ },
];

export function matchOperation(method: string, pathname: string): { op: Operation; params: string[] } | null {
  for (const op of OPERATIONS) {
    if (op.method !== method) continue;
    const m = op.pattern.exec(pathname);
    if (m) return { op, params: m.slice(1) };
  }
  return null;
}

export const MAX_BODY_BYTES = 8192;

export const HEARTBEAT_FORMAT = 'thyron.link-heartbeat/1';
export const METRICS_FORMAT = 'thyron.link-metrics/1';
export const RELEASE_INDEX_FORMAT = 'thyron.link-release-index/1';

export const HEALTH = ['healthy', 'degraded', 'down'] as const;
/** commercial.licence_standing() (migration 0024), plus cancelled (named by the cancellation list) and unknown. */
export const LICENCE_STANDING = ['in_term', 'in_grace', 'ended', 'not_started', 'cancelled', 'unknown'] as const;
export const COMPONENTS = ['api', 'workers', 'database', 'object_storage', 'redis', 'vault', 'ai_provider', 'evidence_store'] as const;
export const COMPONENT_STATE = ['healthy', 'degraded', 'down', 'not_deployed'] as const;
export const LOCATION_KINDS = ['data_storage', 'processing', 'backup', 'ai_processing'] as const;

/** The numbers global.deployment_heartbeats accepts (global.valid_metrics, migration 0013). */
export const GAUGES = ['availability_pct', 'p95_latency_ms', 'error_rate_pct', 'queue_depth', 'publishing_backlog', 'outbox_lag_seconds',
  'cpu_pct', 'memory_pct', 'disk_pct', 'active_tenants', 'open_incidents'] as const;
/** Counters since the previous report: whole numbers only. */
export const COUNTERS = ['http_requests', 'http_errors', 'publishing_jobs_completed', 'publishing_jobs_failed', 'ai_tasks_completed', 'ai_tasks_failed',
  'ai_requests_blocked_residency', 'audit_chain_verifications_failed', 'custody_verifications_failed', 'backup_runs_failed', 'licence_checks_refused'] as const;
/** Enumerated states. */
export const STATES: Record<string, readonly string[]> = {
  backup_status: ['ok', 'late', 'failed', 'not_configured'],
  restore_check: ['passed', 'failed', 'not_run'],
  audit_chain: ['intact', 'broken', 'not_verified'],
  kill_switch: ['off', 'tenant', 'platform'],
  update_pending_approval: ['none', 'available', 'downloaded'],
};

const LOCATION = /^[a-z0-9][a-z0-9-]{1,62}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface Heartbeat {
  format: typeof HEARTBEAT_FORMAT;
  deployment: string;
  sent_at: string;
  product_version: string;
  status: (typeof HEALTH)[number];
  components: Partial<Record<(typeof COMPONENTS)[number], (typeof COMPONENT_STATE)[number]>>;
  licence: { standing: (typeof LICENCE_STANDING)[number]; licence_id: string | null };
  locations: Record<(typeof LOCATION_KINDS)[number], string[]>;
  cancellation_list_sequence: number | null;
  certificate_not_after: string;
  link: { offline_since: string | null; consecutive_failures: number };
}

export interface MetricsReport {
  format: typeof METRICS_FORMAT;
  deployment: string;
  period_start: string;
  period_end: string;
  gauges: Partial<Record<(typeof GAUGES)[number], number>>;
  counters: Partial<Record<(typeof COUNTERS)[number], number>>;
  states: Record<string, string>;
}

type Problems = string[];

function onlyKeys(o: Record<string, unknown>, allowed: readonly string[], at: string, p: Problems) {
  // The name of an unknown field is not echoed: it could itself carry text.
  const unknown = Object.keys(o).filter((k) => !allowed.includes(k)).length;
  if (unknown) p.push(`${at || 'the message '}has ${unknown} field(s) that this message does not have`);
}

function oneOf(v: unknown, values: readonly string[], at: string, p: Problems) {
  if (typeof v !== 'string' || !values.includes(v)) p.push(`${at} must be one of ${values.join(', ')}`);
}

function deploymentField(v: unknown, p: Problems) {
  if (typeof v !== 'string' || !DEPLOYMENT_CODE.test(v)) p.push('deployment must be the deployment code');
}

/** Validates a heartbeat. Free text has no field to go in: anything outside the schema is refused. */
export function checkHeartbeat(input: unknown): { value?: Heartbeat; problems: Problems } {
  const p: Problems = [];
  if (!isObject(input)) return { problems: ['the heartbeat is not a JSON object'] };
  onlyKeys(input, ['format', 'deployment', 'sent_at', 'product_version', 'status', 'components', 'licence', 'locations', 'cancellation_list_sequence', 'certificate_not_after', 'link'], '', p);
  if (input.format !== HEARTBEAT_FORMAT) p.push(`format must be ${HEARTBEAT_FORMAT}`);
  deploymentField(input.deployment, p);
  if (!isTimestamp(input.sent_at)) p.push('sent_at must be a UTC timestamp');
  // global.deployment_heartbeats.product_version is MAJOR.MINOR.PATCH.
  if (typeof input.product_version !== 'string' || !/^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}$/.test(input.product_version)) p.push('product_version must be MAJOR.MINOR.PATCH');
  oneOf(input.status, HEALTH, 'status', p);
  if (!isObject(input.components)) p.push('components must be an object');
  else {
    onlyKeys(input.components, COMPONENTS, 'components.', p);
    for (const [k, v] of Object.entries(input.components)) oneOf(v, COMPONENT_STATE, `components.${k}`, p);
  }
  if (!isObject(input.licence)) p.push('licence must be an object');
  else {
    onlyKeys(input.licence, ['standing', 'licence_id'], 'licence.', p);
    oneOf(input.licence.standing, LICENCE_STANDING, 'licence.standing', p);
    if (input.licence.licence_id !== null && (typeof input.licence.licence_id !== 'string' || !UUID.test(input.licence.licence_id))) p.push('licence.licence_id must be a UUID or null');
  }
  if (!isObject(input.locations)) p.push('locations must be an object');
  else {
    onlyKeys(input.locations, LOCATION_KINDS, 'locations.', p);
    for (const k of LOCATION_KINDS) {
      const v = input.locations[k];
      if (!Array.isArray(v) || v.length > 16 || !v.every((x) => typeof x === 'string' && LOCATION.test(x))) p.push(`locations.${k} must be a list of at most 16 location codes`);
    }
  }
  const seq = input.cancellation_list_sequence;
  if (seq !== null && (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1)) p.push('cancellation_list_sequence must be a whole number of at least 1, or null');
  if (!isTimestamp(input.certificate_not_after)) p.push('certificate_not_after must be a UTC timestamp');
  if (!isObject(input.link)) p.push('link must be an object');
  else {
    onlyKeys(input.link, ['offline_since', 'consecutive_failures'], 'link.', p);
    if (input.link.offline_since !== null && !isTimestamp(input.link.offline_since)) p.push('link.offline_since must be a UTC timestamp or null');
    const f = input.link.consecutive_failures;
    if (typeof f !== 'number' || !Number.isSafeInteger(f) || f < 0 || f > 1_000_000) p.push('link.consecutive_failures must be a whole number');
  }
  return p.length ? { problems: p } : { value: input as unknown as Heartbeat, problems: [] };
}

/** Validates a metrics report: numbers under fixed names and enumerated states, nothing else. */
export function checkMetrics(input: unknown): { value?: MetricsReport; problems: Problems } {
  const p: Problems = [];
  if (!isObject(input)) return { problems: ['the metrics report is not a JSON object'] };
  onlyKeys(input, ['format', 'deployment', 'period_start', 'period_end', 'gauges', 'counters', 'states'], '', p);
  if (input.format !== METRICS_FORMAT) p.push(`format must be ${METRICS_FORMAT}`);
  deploymentField(input.deployment, p);
  if (!isTimestamp(input.period_start) || !isTimestamp(input.period_end)) p.push('period_start and period_end must be UTC timestamps');
  else if (Date.parse(input.period_end) < Date.parse(input.period_start)) p.push('period_end precedes period_start');
  if (!isObject(input.gauges)) p.push('gauges must be an object');
  else {
    onlyKeys(input.gauges, GAUGES, 'gauges.', p);
    for (const [k, v] of Object.entries(input.gauges)) {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1e12) p.push(`gauges.${k} must be a non-negative number`);
      else if (k.endsWith('_pct') && v > 100) p.push(`gauges.${k} is a percentage`);
    }
  }
  if (!isObject(input.counters)) p.push('counters must be an object');
  else {
    onlyKeys(input.counters, COUNTERS, 'counters.', p);
    for (const [k, v] of Object.entries(input.counters)) if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) p.push(`counters.${k} must be a whole number`);
  }
  if (!isObject(input.states)) p.push('states must be an object');
  else {
    onlyKeys(input.states, Object.keys(STATES), 'states.', p);
    for (const [k, v] of Object.entries(input.states)) if (STATES[k]) oneOf(v, STATES[k]!, `states.${k}`, p);
  }
  return p.length ? { problems: p } : { value: input as unknown as MetricsReport, problems: [] };
}

export interface ReleaseIndexEntry {
  version: string;
  /** The manifest as THYRON signed it (thyron-release.json) and its detached signature (thyron-release.sig.json), unchanged. */
  manifest: unknown;
  signature: unknown;
}

export interface ReleaseIndex {
  format: typeof RELEASE_INDEX_FORMAT;
  generated_at: string;
  releases: ReleaseIndexEntry[];
}

export const isReleaseVersion = (v: string) => isValidVersion(v);
