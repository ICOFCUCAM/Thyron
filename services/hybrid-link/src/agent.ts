import { X509Certificate } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import {
  canonicalHash, checkManifestShape, compareVersions, isObject, MANIFEST_FILE, parseTrustedKeys, parseVersion, SIGNATURE_FILE,
  tryParseJson, verifyBundle, verifyLicence, verifyRevocationList, verifySignature,
  type ReleaseManifest, type RevocationList, type TrustedKeys,
} from '@thyron/release-tools';
import { LinkClient, LinkError, type LinkClientOptions } from './client';
import { writeAtomic } from './keys';
import {
  checkHeartbeat, checkMetrics, HEARTBEAT_FORMAT, LOCATION_KINDS, METRICS_FORMAT, RELEASE_INDEX_FORMAT,
  type Heartbeat, type MetricsReport, type ReleaseIndexEntry,
} from './protocol';
import { log, Metrics } from './telemetry';
import { DEPLOYMENT_CODE } from './x509';

/**
 * The Plane B agent of the hybrid link. It runs in the customer's
 * environment and only opens outbound connections to the gateway (no
 * listening socket). On a schedule it:
 *  1. sends a heartbeat (version, licence standing, health, locations);
 *  2. fetches the cancellation list, verifies it with the release-tools
 *     trusted keys (refusing an older sequence) and writes it, as signed,
 *     where the platform reads it;
 *  3. downloads newer signed releases into a staging area for the
 *     customer's operators to approve. It never installs anything.
 * When Plane A cannot be reached it keeps the last verified list, backs off
 * exponentially and reports how long it was cut off once contact returns.
 */

export interface AgentConfig {
  deployment: string;
  link: LinkClientOptions;
  trustedKeysFile: string;
  stateDir: string;
  /** Where the platform reads the verified cancellation list (default <stateDir>/thyron-revocations.json). */
  revocationsOut?: string;
  /** Staging area for downloaded releases (default <stateDir>/updates). */
  updatesDir?: string;
  productVersion: string;
  /** Optional licence file: the agent reports its standing (release-tools verifyLicence with the cancellation list). */
  licenceFile?: string;
  /** Optional facts written by the platform: health, components, observed locations and aggregate metrics. */
  factsFile?: string;
  /** Locations to report when the facts file gives none (the registered locations). */
  locations?: Heartbeat['locations'];
  intervalMs?: number;
  releaseIntervalMs?: number;
  maxBackoffMs?: number;
  maxUpdateBytes?: number;
  now?: () => Date;
  random?: () => number;
}

interface State {
  format: 'thyron.link-agent-state/1';
  accepted_sequence: number | null;
  accepted_at: string | null;
  offline_since: string | null;
  consecutive_failures: number;
  last_success: Record<string, string>;
  last_release_check: string | null;
  updates: { version: string; downloaded_at: string; status: 'awaiting_operator_approval' }[];
  refused_releases: string[];
}

const EMPTY_STATE: State = {
  format: 'thyron.link-agent-state/1', accepted_sequence: null, accepted_at: null, offline_since: null, consecutive_failures: 0,
  last_success: {}, last_release_check: null, updates: [], refused_releases: [],
};

const DAY = 86_400_000;

/** Exponential backoff with jitter: the interval when healthy; base x 2^(n-1), capped, times 0.5..1 after n failures. */
export function backoffDelay(failures: number, intervalMs: number, maxMs: number, random: () => number = Math.random): number {
  if (failures <= 0) return intervalMs;
  const raw = Math.min(maxMs, intervalMs * 2 ** Math.min(failures - 1, 30));
  return Math.round(raw * (0.5 + random() / 2));
}

export interface CycleResult {
  ok: boolean;
  heartbeat: 'sent' | 'failed';
  cancellationList: 'accepted' | 'unchanged' | 'refused' | 'unavailable' | 'failed';
  releases: 'checked' | 'skipped' | 'failed';
  problems: string[];
}

export class Agent {
  readonly metrics = new Metrics();
  private state: State = { ...EMPTY_STATE };
  private trusted!: TrustedKeys;
  private revocations: RevocationList | null = null;
  private readonly client: LinkClient;
  private readonly now: () => Date;
  private stopped = false;
  private wake: (() => void) | null = null;
  private lastMetricsAt: Date | null = null;

  private readonly mSuccess = this.metrics.gauge('thyron_link_agent_last_success_timestamp_seconds', 'Last successful exchange with Plane A, by operation.');
  private readonly mFailures = this.metrics.gauge('thyron_link_agent_consecutive_failures', 'Consecutive failed cycles (0 when the link works).');
  private readonly mSeq = this.metrics.gauge('thyron_link_agent_cancellation_list_sequence', 'Sequence of the verified cancellation list the platform reads.');
  private readonly mCert = this.metrics.gauge('thyron_link_agent_certificate_expiry_timestamp_seconds', 'Expiry of the agent\'s client certificate.');
  private readonly mUpdates = this.metrics.gauge('thyron_link_agent_updates_awaiting_approval', 'Verified releases downloaded and waiting for the operators\' approval.');
  private readonly mRefused = this.metrics.counter('thyron_link_agent_refused_total', 'Documents from Plane A the agent refused, by kind and reason.');

  constructor(private readonly cfg: AgentConfig, client?: LinkClient) {
    if (!DEPLOYMENT_CODE.test(cfg.deployment)) throw new Error('the deployment must be its code (global.deployments.code)');
    if (!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(cfg.productVersion)) throw new Error('the product version must be MAJOR.MINOR.PATCH');
    this.client = client ?? new LinkClient(cfg.link);
    this.now = cfg.now ?? (() => new Date());
  }

  private get labels() {
    return { deployment_id: this.cfg.deployment };
  }
  private get revocationsOut() {
    return this.cfg.revocationsOut ?? path.join(this.cfg.stateDir, 'thyron-revocations.json');
  }
  private get updatesDir() {
    return this.cfg.updatesDir ?? path.join(this.cfg.stateDir, 'updates');
  }
  get acceptedSequence(): number | null {
    return this.state.accepted_sequence;
  }
  get offlineSince(): string | null {
    return this.state.offline_since;
  }
  get consecutiveFailures(): number {
    return this.state.consecutive_failures;
  }

  async init(): Promise<void> {
    const parsed = parseTrustedKeys(tryParseJson(await fs.readFile(this.cfg.trustedKeysFile, 'utf8')));
    if ('errors' in parsed) throw new Error(`the trusted keys are refused: ${parsed.errors.join('; ')}`);
    this.trusted = parsed.keys;
    await fs.mkdir(this.cfg.stateDir, { recursive: true, mode: 0o750 });
    try {
      const s = JSON.parse(await fs.readFile(path.join(this.cfg.stateDir, 'state.json'), 'utf8'));
      if (s.format === EMPTY_STATE.format) this.state = { ...EMPTY_STATE, ...s };
    } catch {
      /* first start */
    }
    // The list on disk is checked again at every start: it is used only if it still verifies and is not older than the state says.
    try {
      const text = await fs.readFile(this.revocationsOut, 'utf8');
      const v = verifyRevocationList(text, this.trusted, { minSequence: this.state.accepted_sequence ?? undefined });
      if (v.valid) {
        this.revocations = v.list!;
        this.state.accepted_sequence = v.list!.sequence;
      } else {
        this.mRefused.inc({ ...this.labels, kind: 'cancellation_list', reason: 'stored_list_invalid' });
        log('error', 'the stored cancellation list does not verify; waiting for a valid list from Plane A', { problems: v.problems.length });
      }
    } catch {
      /* none yet */
    }
    if (this.state.accepted_sequence !== null) this.mSeq.set(this.labels, this.state.accepted_sequence);
    this.mUpdates.set(this.labels, this.state.updates.length);
  }

  private async saveState() {
    await writeAtomic(path.join(this.cfg.stateDir, 'state.json'), JSON.stringify(this.state, null, 2) + '\n', 0o640);
  }

  private async certificateNotAfter(): Promise<{ notAfter: Date; renewalDue: boolean }> {
    const c = new X509Certificate(await fs.readFile(this.cfg.link.certFile));
    const from = Date.parse(c.validFrom);
    const to = Date.parse(c.validTo);
    const remaining = to - this.now().getTime();
    return { notAfter: new Date(to), renewalDue: remaining < Math.max(7 * DAY, (to - from) / 3) };
  }

  private async facts(): Promise<Record<string, unknown>> {
    if (!this.cfg.factsFile) return {};
    try {
      const f = JSON.parse(await fs.readFile(this.cfg.factsFile, 'utf8'));
      return isObject(f) ? f : {};
    } catch {
      return {};
    }
  }

  private async licenceStanding(): Promise<Heartbeat['licence']> {
    if (!this.cfg.licenceFile) return { standing: 'unknown', licence_id: null };
    let text: string;
    try {
      text = await fs.readFile(this.cfg.licenceFile, 'utf8');
    } catch {
      return { standing: 'unknown', licence_id: null };
    }
    const r = verifyLicence(text, { trustedKeys: this.trusted, runningVersion: this.cfg.productVersion, at: this.now(), revocations: this.revocations ?? undefined });
    const id = r.licence?.licence_id && /^[0-9a-f-]{36}$/.test(r.licence.licence_id) ? r.licence.licence_id : null;
    if (!r.licence) return { standing: 'unknown', licence_id: null };
    if (r.valid) return { standing: r.inGrace ? 'in_grace' : 'in_term', licence_id: id };
    if (r.reasons.some((x) => /cancellation list/.test(x))) return { standing: 'cancelled', licence_id: id };
    if (r.reasons.some((x) => /starts on/.test(x))) return { standing: 'not_started', licence_id: id };
    return { standing: 'ended', licence_id: id };
  }

  /** Builds the heartbeat and checks it against the same schema the gateway applies. */
  async buildHeartbeat(): Promise<Heartbeat> {
    const f = await this.facts();
    const cert = await this.certificateNotAfter();
    const locations = isObject(f.locations) ? (f.locations as Heartbeat['locations']) : this.cfg.locations ?? { data_storage: [], processing: [], backup: [], ai_processing: [] };
    const hb: Heartbeat = {
      format: HEARTBEAT_FORMAT, deployment: this.cfg.deployment, sent_at: this.now().toISOString(), product_version: this.cfg.productVersion,
      // Without facts from the platform the agent cannot vouch for its health.
      status: (typeof f.status === 'string' ? f.status : 'degraded') as Heartbeat['status'],
      components: isObject(f.components) ? (f.components as Heartbeat['components']) : {},
      licence: await this.licenceStanding(),
      locations: Object.fromEntries(LOCATION_KINDS.map((k) => [k, locations[k] ?? []])) as Heartbeat['locations'],
      cancellation_list_sequence: this.state.accepted_sequence,
      certificate_not_after: cert.notAfter.toISOString(),
      link: { offline_since: this.state.offline_since, consecutive_failures: this.state.consecutive_failures },
    };
    const checked = checkHeartbeat(hb);
    if (!checked.value) {
      log('error', 'the platform facts do not fit the heartbeat schema; they are left out', { problems: checked.problems.length });
      return { ...hb, status: 'degraded', components: {}, locations: Object.fromEntries(LOCATION_KINDS.map((k) => [k, this.cfg.locations?.[k] ?? []])) as Heartbeat['locations'] };
    }
    return checked.value;
  }

  private async buildMetrics(): Promise<MetricsReport | null> {
    const f = await this.facts();
    if (!isObject(f.gauges) && !isObject(f.counters) && !isObject(f.states)) return null;
    const end = this.now();
    const m = {
      format: METRICS_FORMAT, deployment: this.cfg.deployment, period_start: (this.lastMetricsAt ?? new Date(end.getTime() - (this.cfg.intervalMs ?? 60_000))).toISOString(),
      period_end: end.toISOString(), gauges: isObject(f.gauges) ? f.gauges : {}, counters: isObject(f.counters) ? f.counters : {}, states: isObject(f.states) ? f.states : {},
    };
    const checked = checkMetrics(m);
    if (!checked.value) {
      log('error', 'the platform metrics do not fit the metrics schema; not sent', { problems: checked.problems.length });
      return null;
    }
    return checked.value;
  }

  private ok(operation: string) {
    const t = this.now();
    this.state.last_success[operation] = t.toISOString();
    this.mSuccess.set({ ...this.labels, operation }, Math.floor(t.getTime() / 1000));
  }

  private async fetchCancellationList(): Promise<CycleResult['cancellationList']> {
    const res = await this.client.request('GET', '/v1/cancellation-list', undefined, 16 * 1024 * 1024);
    if (res.status === 404) return 'unavailable';
    if (res.status !== 200) throw new LinkError(`the gateway answered HTTP ${res.status}`, 'protocol');
    this.ok('cancellation_list');
    const v = verifyRevocationList(res.body.toString('utf8'), this.trusted, { minSequence: this.state.accepted_sequence ?? undefined });
    if (!v.valid) {
      const older = v.problems.some((p) => /older than list/.test(p));
      this.mRefused.inc({ ...this.labels, kind: 'cancellation_list', reason: older ? 'older_sequence' : 'invalid_signature_or_shape' });
      log('error', 'refused a cancellation list from Plane A; keeping the last verified list', { reason: older ? 'older_sequence' : 'invalid', kept_sequence: this.state.accepted_sequence });
      return 'refused';
    }
    if (v.list!.sequence === this.state.accepted_sequence) return 'unchanged';
    // Written exactly as signed, so the platform (and anyone) can verify it again.
    await writeAtomic(this.revocationsOut, res.body, 0o644);
    this.revocations = v.list!;
    this.state.accepted_sequence = v.list!.sequence;
    this.state.accepted_at = this.now().toISOString();
    this.mSeq.set(this.labels, v.list!.sequence);
    log('info', 'accepted a new cancellation list', { sequence: v.list!.sequence, entries: v.list!.entries.length });
    return 'accepted';
  }

  private verifyIndexEntry(e: unknown): { version: string; manifest: ReleaseManifest } | null {
    if (!isObject(e) || typeof e.version !== 'string' || !parseVersion(e.version)) return null;
    if (checkManifestShape(e.manifest).length) return null;
    const manifest = e.manifest as unknown as ReleaseManifest;
    if (manifest.version !== e.version) return null;
    if (!verifySignature(e.signature, canonicalHash(manifest), 'release', this.trusted).valid) return null;
    return { version: e.version, manifest };
  }

  private async checkReleases(latestHint: string | null): Promise<CycleResult['releases']> {
    const now = this.now();
    const due = !this.state.last_release_check || now.getTime() - Date.parse(this.state.last_release_check) >= (this.cfg.releaseIntervalMs ?? 6 * 3600_000);
    const running = parseVersion(this.cfg.productVersion)!;
    const known = new Set([...this.state.updates.map((u) => u.version), ...this.state.refused_releases]);
    const hinted = latestHint && parseVersion(latestHint) && compareVersions(parseVersion(latestHint)!, running) > 0 && !known.has(latestHint);
    if (!due && !hinted) return 'skipped';
    const res = await this.client.request('GET', '/v1/releases', undefined, 32 * 1024 * 1024);
    if (res.status !== 200) throw new LinkError(`the gateway answered HTTP ${res.status}`, 'protocol');
    const index = tryParseJson(res.body.toString('utf8'));
    if (!isObject(index) || index.format !== RELEASE_INDEX_FORMAT || !Array.isArray(index.releases)) {
      this.mRefused.inc({ ...this.labels, kind: 'release_index', reason: 'malformed' });
      return 'checked';
    }
    this.ok('release_index');
    this.state.last_release_check = now.toISOString();
    for (const raw of index.releases as ReleaseIndexEntry[]) {
      const version = isObject(raw) && typeof raw.version === 'string' ? raw.version : null;
      if (!version || known.has(version) || !parseVersion(version) || compareVersions(parseVersion(version)!, running) <= 0) continue;
      const entry = this.verifyIndexEntry(raw);
      if (!entry) {
        this.mRefused.inc({ ...this.labels, kind: 'release', reason: 'manifest_signature' });
        log('error', 'refused a release whose manifest does not verify', { version });
        this.state.refused_releases.push(version);
        known.add(version);
        continue;
      }
      await this.download(entry.version, entry.manifest);
      known.add(entry.version);
    }
    return 'checked';
  }

  private async download(version: string, manifest: ReleaseManifest) {
    const total = manifest.files.reduce((n, f) => n + f.size, 0);
    if (total > (this.cfg.maxUpdateBytes ?? 20 * 1024 ** 3)) {
      this.mRefused.inc({ ...this.labels, kind: 'release', reason: 'too_large' });
      this.state.refused_releases.push(version);
      return;
    }
    const staging = path.join(this.updatesDir, `.partial-${version}`);
    const final = path.join(this.updatesDir, version);
    await fs.rm(staging, { recursive: true, force: true });
    await fs.mkdir(staging, { recursive: true, mode: 0o750 });
    const files = [...manifest.files.map((f) => ({ path: f.path, size: f.size as number | null, sha256: f.sha256 as string | null })),
      { path: MANIFEST_FILE, size: null, sha256: null }, { path: SIGNATURE_FILE, size: null, sha256: null }];
    for (const f of files) {
      const dest = path.join(staging, ...f.path.split('/'));
      await fs.mkdir(path.dirname(dest), { recursive: true });
      const urlPath = `/v1/releases/${version}/files/${f.path.split('/').map(encodeURIComponent).join('/')}`;
      let got = await this.client.download(urlPath, dest, f.size ?? 16 * 1024 * 1024);
      for (let tries = 0; got.status === 429 && tries < 5; tries++) {
        await this.sleep((got.retryAfter ?? 5) * 1000);
        got = await this.client.download(urlPath, dest, f.size ?? 16 * 1024 * 1024);
      }
      if (got.status !== 200) throw new LinkError(`release ${version}: ${f.path} could not be downloaded (HTTP ${got.status})`, 'protocol');
      if (got.tooLarge || (f.sha256 !== null && (got.size !== f.size || got.sha256 !== f.sha256))) {
        await fs.rm(staging, { recursive: true, force: true });
        this.mRefused.inc({ ...this.labels, kind: 'release', reason: 'file_hash' });
        this.state.refused_releases.push(version);
        log('error', 'refused a release: a file differs from its signed manifest', { version });
        return;
      }
    }
    const v = await verifyBundle(staging, this.trusted);
    if (!v.valid || v.version !== version) {
      await fs.rm(staging, { recursive: true, force: true });
      this.mRefused.inc({ ...this.labels, kind: 'release', reason: 'bundle_verification' });
      this.state.refused_releases.push(version);
      log('error', 'refused a release: the bundle does not verify', { version, problems: v.problems.length });
      return;
    }
    await fs.rm(final, { recursive: true, force: true });
    await fs.rename(staging, final);
    this.state.updates.push({ version, downloaded_at: this.now().toISOString(), status: 'awaiting_operator_approval' });
    this.mUpdates.set(this.labels, this.state.updates.length);
    await writeAtomic(path.join(this.updatesDir, 'awaiting-approval.json'), JSON.stringify({
      note: 'Verified THYRON releases downloaded over the hybrid link. Nothing here is installed automatically: the operators verify again (thyron-release verify), approve and install them.',
      releases: this.state.updates,
    }, null, 2) + '\n');
    log('info', 'downloaded and verified a release; it waits for the operators\' approval', { version });
  }

  /** One round: heartbeat, metrics, cancellation list, releases. Never throws. */
  async cycle(): Promise<CycleResult> {
    const result: CycleResult = { ok: false, heartbeat: 'failed', cancellationList: 'failed', releases: 'skipped', problems: [] };
    let latestHint: string | null = null;
    try {
      const hb = await this.buildHeartbeat();
      const res = await this.client.request('POST', '/v1/heartbeat', hb, 1024 * 1024);
      if (res.status === 202) {
        result.heartbeat = 'sent';
        this.ok('heartbeat');
        const body = tryParseJson(res.body.toString('utf8'));
        if (isObject(body) && typeof body.latest_release === 'string') latestHint = body.latest_release;
        if (hb.link.offline_since) log('info', 'contact with Plane A is back; reported the outage', { offline_since: hb.link.offline_since });
      } else {
        result.problems.push(`heartbeat: HTTP ${res.status}`);
        if (res.status !== 429 && res.status !== 503) log('error', 'the gateway refused the heartbeat', { status: res.status });
      }
      const m = await this.buildMetrics();
      if (m) {
        const r = await this.client.request('POST', '/v1/metrics', m, 1024 * 1024);
        if (r.status === 202) this.lastMetricsAt = new Date(m.period_end);
        else result.problems.push(`metrics: HTTP ${r.status}`);
      }
    } catch (e) {
      result.problems.push(`heartbeat: ${(e as Error).message}`);
    }
    try {
      result.cancellationList = await this.fetchCancellationList();
    } catch (e) {
      result.problems.push(`cancellation list: ${(e as Error).message}`);
    }
    if (result.heartbeat === 'sent') {
      try {
        result.releases = await this.checkReleases(latestHint);
      } catch (e) {
        result.releases = 'failed';
        result.problems.push(`releases: ${(e as Error).message}`);
      }
    }
    result.ok = result.heartbeat === 'sent' && result.cancellationList !== 'failed' && result.releases !== 'failed';
    if (result.heartbeat === 'sent') {
      this.state.offline_since = null;
      this.state.consecutive_failures = result.ok ? 0 : this.state.consecutive_failures + 1;
    } else {
      this.state.consecutive_failures += 1;
      if (!this.state.offline_since) {
        this.state.offline_since = this.now().toISOString();
        log('warn', 'Plane A cannot be reached; keeping the last verified cancellation list', { kept_sequence: this.state.accepted_sequence });
      }
    }
    this.mFailures.set(this.labels, this.state.consecutive_failures);
    await this.saveState().catch((e) => result.problems.push(`state: ${(e as Error).message}`));
    await this.writeStatus(result).catch(() => undefined);
    return result;
  }

  private async writeStatus(r: CycleResult) {
    const cert = await this.certificateNotAfter().catch(() => null);
    if (cert) this.mCert.set(this.labels, Math.floor(cert.notAfter.getTime() / 1000));
    if (cert?.renewalDue) log('warn', 'the link client certificate is due for renewal (README, "Rotation")', { not_after: cert.notAfter.toISOString() });
    await writeAtomic(path.join(this.cfg.stateDir, 'status.json'), JSON.stringify({
      deployment: this.cfg.deployment, at: this.now().toISOString(), ok: r.ok, heartbeat: r.heartbeat, cancellation_list: r.cancellationList, releases: r.releases,
      offline_since: this.state.offline_since, consecutive_failures: this.state.consecutive_failures, accepted_sequence: this.state.accepted_sequence,
      certificate_not_after: cert?.notAfter.toISOString() ?? null, certificate_renewal_due: cert?.renewalDue ?? null,
      updates_awaiting_approval: this.state.updates.map((u) => u.version),
    }, null, 2) + '\n');
    await writeAtomic(path.join(this.cfg.stateDir, 'agent.prom'), this.metrics.render());
  }

  nextDelay(): number {
    return backoffDelay(this.state.consecutive_failures, this.cfg.intervalMs ?? 60_000, this.cfg.maxBackoffMs ?? 15 * 60_000, this.cfg.random);
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        this.wake = null;
        resolve();
      }, ms);
      this.wake = () => {
        clearTimeout(t);
        this.wake = null;
        resolve();
      };
    });
  }

  async run(): Promise<void> {
    while (!this.stopped) {
      await this.cycle();
      if (this.stopped) break;
      await this.sleep(this.nextDelay());
    }
  }

  stop() {
    this.stopped = true;
    this.wake?.();
  }
}
