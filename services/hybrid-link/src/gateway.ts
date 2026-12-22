import { createHash, randomUUID, constants as cryptoConstants, X509Certificate } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import type { TLSSocket } from 'node:tls';
import {
  canonicalHash, checkManifestShape, checkRevocationList, compareVersions, isObject, MANIFEST_FILE, parseCanonical, parseTrustedKeys,
  parseVersion, REVOCATION_FILE_FORMAT, SIGNATURE_FILE, tryParseJson, verifyRevocationList, verifySignature,
  type ReleaseManifest, type TrustedKeys,
} from '@thyron/release-tools';
import { checkAllowList, type AllowList, type AllowListEntry } from './ca';
import { ControlPlaneError, type ControlPlane } from './control-plane';
import * as der from './der';
import {
  checkHeartbeat, checkMetrics, LOCATION_KINDS, matchOperation, MAX_BODY_BYTES, RELEASE_INDEX_FORMAT,
  type Heartbeat, type MetricsReport, type ReleaseIndex, type ReleaseIndexEntry,
} from './protocol';
import { auditSink, log, Metrics, RateLimiter, type AuditRecord, type AuditSink } from './telemetry';
import { DEPLOYMENT_URI, normaliseSerial, OID, readCrl } from './x509';

/**
 * The Plane A gateway of the hybrid link (spec 10 section 2; ADR-0035).
 *
 * - Accepts TLS 1.3 connections with a client certificate only, issued by
 *   the link CA and not on its CRL (checked by OpenSSL in the handshake).
 * - Maps the certificate to exactly one deployment through the CA's signed
 *   allow-list (serial -> deployment code and id); the certificate's subject
 *   and URI name must agree with it. A body naming another deployment is
 *   refused.
 * - Offers only the operations of protocol.ts.
 * - Rate-limits each deployment and audits every request (who, what, when,
 *   outcome) without its content.
 * - Never opens a connection to Plane B: it only answers.
 */

export interface GatewayConfig {
  host: string;
  port: number;
  /** Plain HTTP for /metrics and /healthz inside Plane A; 0 picks a free port, null turns it off. */
  metricsHost?: string;
  metricsPort?: number | null;
  serverCertFile: string;
  serverKeyFile: string;
  caCertFile: string;
  crlFile: string;
  allowListFile: string;
  /** Signed cancellation list (release-tools format) published to Plane B as it is. */
  revocationsFile?: string;
  /** Release bundles, one directory per version (release-tools layout). */
  releasesDir?: string;
  /** Optional: release-tools trusted keys, so the gateway refuses to publish a list or manifest that does not verify. */
  trustedKeysFile?: string;
  controlPlane: ControlPlane;
  rateLimitPerMinute?: number;
  rateLimitBurst?: number;
  reloadIntervalMs?: number;
  /** How long a metrics report is attached to heartbeats forwarded to the control plane. */
  metricsFreshMs?: number;
  maxReleases?: number;
  audit?: AuditSink;
  auditFile?: string;
  now?: () => Date;
}

interface Trust {
  caCert: X509Certificate;
  allowList: AllowList;
  bySerial: Map<string, AllowListEntry>;
  crlRevoked: Set<string>;
  crlNextUpdate: Date;
  hash: string;
}

interface Identity {
  serial: string;
  entry: AllowListEntry;
  notAfter: Date;
}

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

class Refusal extends Error {
  constructor(readonly status: number, readonly outcome: string, message: string, readonly retryAfter?: number) {
    super(message);
  }
}

export class Gateway {
  readonly metrics = new Metrics();
  private server!: https.Server;
  private metricsServer: http.Server | null = null;
  private trust!: Trust;
  private tlsHash = '';
  private revocations: { bytes: Buffer; sequence: number } | null = null;
  private releases: { index: ReleaseIndex; dirs: Map<string, { dir: string; files: Set<string> }> } = { index: { format: RELEASE_INDEX_FORMAT, generated_at: new Date(0).toISOString(), releases: [] }, dirs: new Map() };
  private trustedKeys: TrustedKeys | null = null;
  private readonly latestMetrics = new Map<string, { report: MetricsReport; at: number }>();
  private readonly limiter: RateLimiter;
  private readonly audit: AuditSink;
  private readonly now: () => Date;
  private reloadTimer: NodeJS.Timeout | null = null;

  private readonly mRequests = this.metrics.counter('thyron_link_requests_total', 'Requests to the hybrid link gateway by deployment, operation and outcome.');
  private readonly mHandshake = this.metrics.counter('thyron_link_handshake_failures_total', 'TLS connections refused before a deployment was identified, by reason.');
  private readonly mLastContact = this.metrics.gauge('thyron_link_last_contact_timestamp_seconds', 'Time of the last accepted request from each Plane B deployment.');
  private readonly mCertExpiry = this.metrics.gauge('thyron_link_client_certificate_expiry_timestamp_seconds', 'Expiry of the client certificate each Plane B deployment last connected with.');
  private readonly mReportedSeq = this.metrics.gauge('thyron_link_reported_cancellation_list_sequence', 'Highest cancellation list sequence each Plane B deployment reports it has accepted.');
  private readonly mServedSeq = this.metrics.gauge('thyron_link_served_cancellation_list_sequence', 'Sequence of the cancellation list the gateway serves.');
  private readonly mStanding = this.metrics.gauge('thyron_link_reported_licence_standing', 'Licence standing each Plane B deployment reports (value 1 for its standing).');
  private readonly mDrift = this.metrics.gauge('thyron_link_location_drift', 'Whether a Plane B deployment reports a location outside its registered locations (1) or not (0), by kind.');
  private readonly mOffline = this.metrics.gauge('thyron_link_reported_offline_seconds', 'How long the Plane B agent was cut off before its last heartbeat (0 when it never was).');
  private readonly mCrlNext = this.metrics.gauge('thyron_link_crl_next_update_timestamp_seconds', 'nextUpdate of the CRL the gateway applies; after it, every connection is refused.');
  private readonly mReload = this.metrics.counter('thyron_link_trust_reload_failures_total', 'Refused reloads of the CA certificate, CRL, allow-list or server certificate.');

  constructor(private readonly cfg: GatewayConfig) {
    this.limiter = new RateLimiter(cfg.rateLimitPerMinute ?? 120, cfg.rateLimitBurst ?? 60);
    this.audit = cfg.audit ?? auditSink(cfg.auditFile);
    this.now = cfg.now ?? (() => new Date());
  }

  // ---------------------------------------------------------------- loading

  private async loadTrust(): Promise<{ trust: Trust; tls: https.ServerOptions; tlsHash: string }> {
    const [caPem, crlPem, allowText, certPem, keyPem] = await Promise.all([
      fs.readFile(this.cfg.caCertFile, 'utf8'), fs.readFile(this.cfg.crlFile, 'utf8'), fs.readFile(this.cfg.allowListFile, 'utf8'),
      fs.readFile(this.cfg.serverCertFile, 'utf8'), fs.readFile(this.cfg.serverKeyFile),
    ]);
    const caCert = new X509Certificate(caPem);
    if (!caCert.ca) throw new Error('the link CA certificate is not a CA');
    const server = new X509Certificate(certPem);
    if (!server.checkIssued(caCert) || !server.verify(caCert.publicKey)) throw new Error('the gateway certificate was not issued by the link CA');
    const crl = readCrl(der.unpem('X509 CRL', crlPem));
    const checked = checkAllowList(tryParseJson(allowText), caCert);
    if (!checked.list) throw new Error(`the allow-list is refused: ${checked.problems.join('; ')}`);
    if (this.trust && Date.parse(checked.list.issued_at) < Date.parse(this.trust.allowList.issued_at) && this.trust.caCert.fingerprint256 === caCert.fingerprint256)
      throw new Error('the allow-list is older than the one in use');
    const bySerial = new Map(checked.list.entries.map((e) => [normaliseSerial(e.serial), e]));
    const tls: https.ServerOptions = {
      cert: certPem, key: keyPem, ca: [caPem], crl: [crlPem],
      requestCert: true, rejectUnauthorized: false, minVersion: 'TLSv1.3',
      // No session tickets: every connection presents and verifies its certificate.
      secureOptions: cryptoConstants.SSL_OP_NO_TICKET,
    };
    const tlsHash = sha([caPem, crlPem, certPem, sha(keyPem)].join('\n'));
    return { trust: { caCert, allowList: checked.list, bySerial, crlRevoked: new Set(crl.revokedSerials), crlNextUpdate: crl.nextUpdate, hash: sha(allowText) }, tls, tlsHash };
  }

  private async loadTrustedKeys() {
    if (!this.cfg.trustedKeysFile) return;
    const parsed = parseTrustedKeys(tryParseJson(await fs.readFile(this.cfg.trustedKeysFile, 'utf8')));
    if ('errors' in parsed) throw new Error(`the trusted keys are refused: ${parsed.errors.join('; ')}`);
    this.trustedKeys = parsed.keys;
  }

  private async loadRevocations() {
    if (!this.cfg.revocationsFile) return;
    let bytes: Buffer;
    try {
      bytes = await fs.readFile(this.cfg.revocationsFile);
    } catch {
      return;
    }
    const f = tryParseJson(bytes.toString('utf8'));
    if (!isObject(f) || f.format !== REVOCATION_FILE_FORMAT || checkRevocationList(f.list).length) {
      log('error', 'the cancellation list file is malformed; still serving the previous one');
      return;
    }
    if (this.trustedKeys) {
      const v = verifyRevocationList(f, this.trustedKeys);
      if (!v.valid) {
        log('error', 'the cancellation list does not verify with the trusted keys; still serving the previous one');
        return;
      }
    }
    const sequence = (f.list as { sequence: number }).sequence;
    if (this.revocations && sequence < this.revocations.sequence) {
      log('error', 'the new cancellation list is older than the one served; still serving the newer one', { sequence });
      return;
    }
    this.revocations = { bytes, sequence };
    this.mServedSeq.set({}, sequence);
  }

  private async loadReleases() {
    const root = this.cfg.releasesDir;
    if (!root) return;
    let names: string[] = [];
    try {
      names = (await fs.readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
      return;
    }
    const found: { entry: ReleaseIndexEntry; dir: string; files: Set<string> }[] = [];
    for (const name of names) {
      const v = parseVersion(name);
      if (!v) continue;
      const dir = path.join(root, name);
      try {
        const parsed = parseCanonical(await fs.readFile(path.join(dir, MANIFEST_FILE), 'utf8'));
        if ('error' in parsed || checkManifestShape(parsed.value).length) continue;
        const manifest = parsed.value as ReleaseManifest;
        if (manifest.version !== name) continue;
        const signature = tryParseJson(await fs.readFile(path.join(dir, SIGNATURE_FILE), 'utf8'));
        if (this.trustedKeys && !verifySignature(signature, canonicalHash(manifest), 'release', this.trustedKeys).valid) continue;
        found.push({ entry: { version: name, manifest, signature }, dir, files: new Set([...manifest.files.map((f) => f.path), MANIFEST_FILE, SIGNATURE_FILE]) });
      } catch {
        continue;
      }
    }
    found.sort((a, b) => compareVersions(parseVersion(b.entry.version)!, parseVersion(a.entry.version)!));
    const kept = found.slice(0, this.cfg.maxReleases ?? 10);
    this.releases = {
      index: { format: RELEASE_INDEX_FORMAT, generated_at: this.now().toISOString(), releases: kept.map((k) => k.entry) },
      dirs: new Map(kept.map((k) => [k.entry.version, { dir: k.dir, files: k.files }])),
    };
  }

  /** Re-reads every file; a refused change keeps what is in use. */
  async reload(): Promise<void> {
    try {
      const { trust, tls, tlsHash } = await this.loadTrust();
      this.trust = trust;
      if (tlsHash !== this.tlsHash) {
        this.server?.setSecureContext(tls);
        this.tlsHash = tlsHash;
      }
      this.mCrlNext.set({}, Math.floor(trust.crlNextUpdate.getTime() / 1000));
    } catch (e) {
      this.mReload.inc({});
      log('error', 'link trust material refused; keeping the material in use', { error: (e as Error).message });
    }
    await this.loadTrustedKeys().catch((e) => log('error', 'trusted keys refused', { error: (e as Error).message }));
    await this.loadRevocations();
    await this.loadReleases();
  }

  // ---------------------------------------------------------------- serving

  async start(): Promise<{ port: number; metricsPort: number | null }> {
    await this.loadTrustedKeys();
    const { trust, tls, tlsHash } = await this.loadTrust();
    this.trust = trust;
    this.tlsHash = tlsHash;
    this.mCrlNext.set({}, Math.floor(trust.crlNextUpdate.getTime() / 1000));
    await this.loadRevocations();
    await this.loadReleases();
    this.server = https.createServer(tls, (req, res) => void this.handle(req, res));
    this.server.keepAliveTimeout = 5_000;
    this.server.headersTimeout = 10_000;
    this.server.requestTimeout = 600_000;
    // OpenSSL verifies every client certificate against the link CA and its CRL during the handshake
    // (requestCert; rejectUnauthorized is false only so that the reason can be recorded here). A connection
    // that is not authorised is closed in this listener, which runs before the HTTP parser sees any byte,
    // and identify() refuses it again on every request.
    this.server.prependListener('secureConnection', (socket: TLSSocket) => {
      if (socket.authorized) return;
      const peer = socket.getPeerCertificate();
      const reason = !peer || Object.keys(peer).length === 0 ? 'no_certificate' : verifyReason(socket.authorizationError);
      this.refuseConnection(reason);
      socket.destroy();
    });
    this.server.on('tlsClientError', (err: Error & { code?: string }) => {
      this.refuseConnection(handshakeReason(err));
    });
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.cfg.port, this.cfg.host, () => resolve());
    });
    let metricsPort: number | null = null;
    if (this.cfg.metricsPort !== null && this.cfg.metricsPort !== undefined) {
      this.metricsServer = http.createServer((req, res) => {
        if (req.method === 'GET' && req.url === '/metrics') {
          res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' }).end(this.metrics.render());
        } else if (req.method === 'GET' && req.url === '/healthz') {
          const ok = this.trust.crlNextUpdate.getTime() > this.now().getTime();
          res.writeHead(ok ? 200 : 503, { 'content-type': 'text/plain' }).end(ok ? 'ok\n' : 'crl expired\n');
        } else res.writeHead(404).end();
      });
      await new Promise<void>((resolve) => this.metricsServer!.listen(this.cfg.metricsPort!, this.cfg.metricsHost ?? '0.0.0.0', () => resolve()));
      metricsPort = (this.metricsServer.address() as AddressInfo).port;
    }
    const interval = this.cfg.reloadIntervalMs ?? 30_000;
    if (interval > 0) {
      this.reloadTimer = setInterval(() => void this.reload(), interval);
      this.reloadTimer.unref();
    }
    return { port: (this.server.address() as AddressInfo).port, metricsPort };
  }

  async stop(): Promise<void> {
    if (this.reloadTimer) clearInterval(this.reloadTimer);
    this.server?.closeAllConnections();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
    if (this.metricsServer) {
      this.metricsServer.closeAllConnections();
      await new Promise<void>((r) => this.metricsServer!.close(() => r()));
    }
  }

  private refuseConnection(reason: string) {
    this.mHandshake.inc({ reason });
    this.writeAudit({ deployment: null, serial: null, operation: 'handshake', method: '-', target: null, outcome: `refused_${reason}`, status: 0, bytes: 0, requestId: randomUUID() });
  }

  private writeAudit(a: { deployment: string | null; serial: string | null; operation: string; method: string; target: string | null; outcome: string; status: number; bytes: number; requestId: string }) {
    const r: AuditRecord = {
      type: 'hybrid_link.audit', at: this.now().toISOString(), request_id: a.requestId, deployment: a.deployment, certificate_serial: a.serial,
      operation: a.operation, method: a.method, target: a.target, outcome: a.outcome, status: a.status, bytes_out: a.bytes,
    };
    this.audit(r);
  }

  /** The deployment a connection belongs to, or a refusal. */
  private identify(socket: TLSSocket): Identity {
    if (!socket.authorized) throw new Refusal(401, 'refused_certificate', 'a client certificate issued by the link CA is required');
    const peer = socket.getPeerCertificate();
    if (!peer || !peer.serialNumber) throw new Refusal(401, 'refused_certificate', 'a client certificate is required');
    const serial = normaliseSerial(peer.serialNumber);
    if (this.trust.crlRevoked.has(serial)) throw new Refusal(403, 'refused_revoked', 'this certificate is revoked');
    const entry = this.trust.bySerial.get(serial);
    if (!entry) throw new Refusal(403, 'refused_not_allowed', 'this certificate is not on the allow-list');
    const uris = (peer.subjectaltname ?? '').split(', ').filter((s) => s.startsWith('URI:')).map((s) => s.slice(4));
    const codes = uris.map((u) => DEPLOYMENT_URI.exec(u)?.[1]).filter((c): c is string => !!c);
    const cn = typeof peer.subject?.CN === 'string' ? peer.subject.CN : undefined;
    if (codes.length !== 1 || codes[0] !== entry.deployment_code || cn !== entry.deployment_code)
      throw new Refusal(403, 'refused_identity_mismatch', 'the certificate does not name exactly the deployment it was issued to');
    const eku = (peer as { ext_key_usage?: string[] }).ext_key_usage ?? [];
    if (!eku.includes(OID.clientAuth)) throw new Refusal(403, 'refused_certificate', 'the certificate is not a client certificate');
    const notAfter = new Date(peer.valid_to);
    if (!(notAfter.getTime() > this.now().getTime()) || Date.parse(entry.not_after) <= this.now().getTime()) throw new Refusal(403, 'refused_expired', 'the certificate has expired');
    return { serial, entry, notAfter };
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const requestId = randomUUID();
    const method = req.method ?? '-';
    let pathname = '/';
    try {
      pathname = new URL(req.url ?? '/', 'https://link.invalid').pathname;
    } catch {
      /* refused below as an unknown operation */
    }
    const matched = matchOperation(method, pathname);
    const opName = matched?.op.name ?? 'unknown';
    let id: Identity | null = null;
    let bytes = 0;
    let target: string | null = null;
    const finish = (status: number, outcome: string) => {
      const deployment = id?.entry.deployment_code ?? null;
      this.mRequests.inc({ deployment_id: deployment ?? 'unidentified', operation: opName, outcome });
      if (id && status < 400) this.mLastContact.set({ deployment_id: id.entry.deployment_code }, Math.floor(this.now().getTime() / 1000));
      this.writeAudit({ deployment, serial: id?.serial ?? null, operation: opName, method, target, outcome, status, bytes, requestId });
    };
    const json = (status: number, outcome: string, body: unknown, headers: Record<string, string> = {}) => {
      const text = JSON.stringify(body);
      bytes = Buffer.byteLength(text);
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-request-id': requestId, ...headers }).end(text);
      finish(status, outcome);
    };
    try {
      id = this.identify(req.socket as TLSSocket);
      this.mCertExpiry.set({ deployment_id: id.entry.deployment_code }, Math.floor(id.notAfter.getTime() / 1000));
      const wait = this.limiter.take(id.entry.deployment_code);
      if (wait > 0) throw new Refusal(429, 'rate_limited', 'too many requests from this deployment', wait);
      if (!matched) throw new Refusal(404, 'refused_operation', 'the link offers no such operation');
      switch (matched.op.name) {
        case 'heartbeat': {
          const hb = await this.body(req, checkHeartbeat);
          if (hb.deployment !== id.entry.deployment_code) throw new Refusal(403, 'refused_deployment_mismatch', 'the heartbeat names another deployment than the certificate');
          const drift = this.recordHeartbeat(id, hb);
          try {
            const fresh = this.latestMetrics.get(id.entry.deployment_code);
            const gauges = fresh && this.now().getTime() - fresh.at <= (this.cfg.metricsFreshMs ?? 900_000) ? fresh.report.gauges : {};
            await this.cfg.controlPlane.recordHeartbeat({ deploymentId: id.entry.deployment_id, productVersion: hb.product_version, status: hb.status, metrics: gauges });
          } catch (e) {
            log('warn', 'the control plane did not record a heartbeat', { deployment: id.entry.deployment_code, status: e instanceof ControlPlaneError ? e.status ?? null : null });
            throw new Refusal(503, 'control_plane_unavailable', 'the heartbeat could not be recorded; send it again later', 30);
          }
          const latest = this.releases.index.releases[0]?.version ?? null;
          return json(202, 'ok', { accepted: true, server_time: this.now().toISOString(), cancellation_list_sequence: this.revocations?.sequence ?? null, latest_release: latest, location_drift: drift });
        }
        case 'metrics': {
          const m = await this.body(req, checkMetrics);
          if (m.deployment !== id.entry.deployment_code) throw new Refusal(403, 'refused_deployment_mismatch', 'the report names another deployment than the certificate');
          this.latestMetrics.set(id.entry.deployment_code, { report: m, at: this.now().getTime() });
          return json(202, 'ok', { accepted: true });
        }
        case 'cancellation_list': {
          if (!this.revocations) throw new Refusal(404, 'not_available', 'no cancellation list is published');
          bytes = this.revocations.bytes.length;
          res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-request-id': requestId, 'content-length': String(bytes) }).end(this.revocations.bytes);
          return finish(200, 'ok');
        }
        case 'release_index':
          return json(200, 'ok', this.releases.index);
        case 'release_file': {
          const [version, rawPath] = matched.params as [string, string];
          target = version;
          const rel = this.releases.dirs.get(version);
          let file: string;
          try {
            file = decodeURIComponent(rawPath);
          } catch {
            throw new Refusal(404, 'not_available', 'no such release file');
          }
          if (!rel || !rel.files.has(file)) throw new Refusal(404, 'not_available', 'no such release file');
          const full = path.join(rel.dir, ...file.split('/'));
          const real = await fs.realpath(full).catch(() => null);
          const root = await fs.realpath(rel.dir);
          if (!real || !real.startsWith(root + path.sep)) throw new Refusal(404, 'not_available', 'no such release file');
          const st = await fs.stat(real);
          res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(st.size), 'x-request-id': requestId });
          await new Promise<void>((resolve, reject) => {
            const s = createReadStream(real);
            s.on('data', (c) => (bytes += (c as Buffer).length));
            s.on('error', reject);
            res.on('finish', () => resolve());
            res.on('close', () => resolve());
            s.pipe(res);
          });
          return finish(200, 'ok');
        }
      }
    } catch (e) {
      if (e instanceof Refusal) {
        return json(e.status, e.outcome, { error: e.outcome, message: e.message }, e.retryAfter ? { 'retry-after': String(e.retryAfter) } : {});
      }
      log('error', 'gateway request failed', { operation: opName, error: (e as Error).message });
      if (!res.headersSent) return json(500, 'error', { error: 'error', message: 'the request failed' });
      res.destroy();
      finish(500, 'error');
    }
  }

  /** Reads a JSON body of at most MAX_BODY_BYTES and checks it against its schema. */
  private async body<T>(req: http.IncomingMessage, check: (v: unknown) => { value?: T; problems: string[] }): Promise<T> {
    const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim();
    if (type !== 'application/json') throw new Refusal(415, 'refused_schema', 'the body must be application/json');
    const declared = Number(req.headers['content-length'] ?? NaN);
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) throw new Refusal(413, 'refused_schema', `the body is limited to ${MAX_BODY_BYTES} bytes`);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > MAX_BODY_BYTES) throw new Refusal(413, 'refused_schema', `the body is limited to ${MAX_BODY_BYTES} bytes`);
      chunks.push(c as Buffer);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new Refusal(400, 'refused_schema', 'the body is not JSON');
    }
    const r = check(parsed);
    // The problems name fields only, never values, so nothing a client sent is echoed back or logged.
    if (!r.value) throw new Refusal(422, 'refused_schema', r.problems.slice(0, 10).join('; '));
    return r.value;
  }

  private recordHeartbeat(id: Identity, hb: Heartbeat): string[] {
    const d = id.entry.deployment_code;
    if (hb.cancellation_list_sequence !== null) this.mReportedSeq.set({ deployment_id: d }, hb.cancellation_list_sequence);
    this.mStanding.clear({ deployment_id: d });
    this.mStanding.set({ deployment_id: d, standing: hb.licence.standing }, 1);
    this.mOffline.set({ deployment_id: d }, hb.link.offline_since ? Math.max(0, Math.floor((Date.parse(hb.sent_at) - Date.parse(hb.link.offline_since)) / 1000)) : 0);
    const drift: string[] = [];
    const expected = id.entry.expected_locations;
    for (const kind of LOCATION_KINDS) {
      if (!expected) continue;
      const outside = hb.locations[kind].filter((l) => !expected[kind].includes(l));
      this.mDrift.set({ deployment_id: d, kind }, outside.length ? 1 : 0);
      if (outside.length) drift.push(kind);
    }
    if (drift.length) log('warn', 'a Plane B deployment reports locations outside its registration', { deployment: d, kinds: drift.join(',') });
    if (hb.link.offline_since) log('info', 'a Plane B deployment is back in contact', { deployment: d, offline_since: hb.link.offline_since });
    return drift;
  }
}

/** Reason for a certificate OpenSSL did not authorise (X509_V_ERR names as Node reports them). */
function verifyReason(e: unknown): string {
  const c = String((e as { code?: string } | undefined)?.code ?? e ?? '').toUpperCase();
  if (c.includes('REVOKED')) return 'revoked';
  if (c === 'CERT_HAS_EXPIRED' || c === 'CERT_NOT_YET_VALID') return 'expired';
  if (c.includes('CRL')) return 'crl_invalid';
  if (c.includes('PURPOSE')) return 'wrong_purpose';
  return 'untrusted';
}

function handshakeReason(err: Error & { code?: string }): string {
  const c = `${err.code ?? ''} ${err.message}`.toUpperCase();
  if (c.includes('PEER_DID_NOT_RETURN_A_CERTIFICATE') || c.includes('NO CERTIFICATE')) return 'no_certificate';
  if (c.includes('REVOKED')) return 'revoked';
  if (c.includes('EXPIRED') && !c.includes('CRL')) return 'expired';
  if (c.includes('CRL')) return 'crl_invalid';
  if (c.includes('UNKNOWN_CA') || c.includes('ISSUER') || c.includes('SELF_SIGNED') || c.includes('UNABLE_TO_VERIFY') || c.includes('CERTIFICATE VERIFY FAILED')) return 'untrusted';
  if (c.includes('VERSION') || c.includes('PROTOCOL')) return 'protocol';
  return 'other';
}
