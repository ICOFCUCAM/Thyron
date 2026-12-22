import { createPublicKey, sign, verify, X509Certificate, type KeyObject } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { canonicalJson, isObject, isTimestamp, sha256Hex } from '@thyron/release-tools';
import * as der from './der';
import { generateKey, parsePublicKey, readPrivateKey, writeAtomic, writePrivateKey } from './keys';
import {
  buildCertificate, buildCrl, DEPLOYMENT_CODE, deploymentUri, normaliseSerial, randomSerial, REVOCATION_REASONS,
  serialHex, type DistinguishedName, type RevocationReason,
} from './x509';

/**
 * The hybrid link's private certificate authority (ADR-0035 section 1,
 * hybrid; spec 10 section 2). It runs on an offline host at a recorded
 * ceremony (README, "CA ceremony"), separate from the release signing keys.
 *
 * It issues two kinds of certificate:
 *  - client certificates for Plane B agents, one deployment each: the
 *    deployment's code (global.deployments.code) is the subject common name
 *    and a URI subject alternative name urn:thyron:deployment:<code>;
 *    short-lived (default 30 days, at most 90);
 *  - server certificates for the Plane A gateway (default 90 days, at most 397).
 *
 * The register (register.json) records every certificate issued. From it the
 * CA produces the two files the gateway checks on every connection: a CRL,
 * which the TLS handshake applies, and a signed allow-list that maps each
 * active client certificate serial to exactly one deployment.
 */

export const REGISTER_FORMAT = 'thyron.link-register/1';
export const ALLOW_LIST_FORMAT = 'thyron.link-allow-list/1';
export const CA_KEY_FILE = 'ca.key.pem';
export const CA_CERT_FILE = 'ca.cert.pem';
export const REGISTER_FILE = 'register.json';

export const LIMITS = {
  caDaysDefault: 1826,
  caDaysMax: 3653,
  clientDaysDefault: 30,
  clientDaysMax: 90,
  serverDaysDefault: 90,
  serverDaysMax: 397,
  crlDaysDefault: 30,
  crlDaysMax: 92,
  /** At most two active client certificates per deployment: the current one and its replacement during rotation. */
  activePerDeployment: 2,
} as const;

const DAY = 86_400_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LOCATION = /^[a-z0-9][a-z0-9-]{1,62}$/;

export interface ExpectedLocations {
  data_storage: string[];
  processing: string[];
  backup: string[];
  ai_processing: string[];
}

export interface RegisterEntry {
  serial: string;
  profile: 'client' | 'server';
  subject: string;
  sans: string[];
  deployment_code: string | null;
  deployment_id: string | null;
  /** Registered locations of the deployment (commercial.deployment_registrations), compared with what Plane B reports. */
  expected_locations: ExpectedLocations | null;
  public_key_sha256: string;
  issued_at: string;
  not_before: string;
  not_after: string;
  status: 'active' | 'revoked';
  revoked_at: string | null;
  revocation_reason: RevocationReason | null;
}

export interface Register {
  format: typeof REGISTER_FORMAT;
  ca_subject: string;
  ca_key_sha256: string;
  crl_number: number;
  certificates: RegisterEntry[];
}

export interface AllowListEntry {
  serial: string;
  deployment_code: string;
  deployment_id: string;
  not_after: string;
  expected_locations: ExpectedLocations | null;
}

export interface AllowList {
  format: typeof ALLOW_LIST_FORMAT;
  issued_at: string;
  ca_key_sha256: string;
  entries: AllowListEntry[];
  /** ECDSA P-256 / SHA-256 over the canonical JSON of every other field, by the CA key (base64). */
  signature: string;
}

export const CA_NAME: DistinguishedName = { commonName: 'THYRON hybrid link CA', organization: 'THYRON', organizationalUnit: 'Hybrid link' };

const publicKeyHash = (k: KeyObject) => sha256Hex(k.export({ type: 'spki', format: 'der' }));

export interface CaHandle {
  dir: string;
  key: KeyObject;
  cert: X509Certificate;
  certPem: string;
  register: Register;
}

async function exists(p: string) {
  return fs.stat(p).then(() => true, () => false);
}

/** Creates a CA in an empty directory. Refuses to replace an existing CA. */
export async function initCa(dir: string, opts: { days?: number; now?: Date; commonName?: string } = {}): Promise<{ certPem: string }> {
  const days = opts.days ?? LIMITS.caDaysDefault;
  if (!Number.isInteger(days) || days < 1 || days > LIMITS.caDaysMax) throw new Error(`a CA is valid for 1 to ${LIMITS.caDaysMax} days`);
  if (await exists(path.join(dir, CA_KEY_FILE)) || await exists(path.join(dir, REGISTER_FILE))) throw new Error(`a CA already exists in ${dir}; it is never replaced in place`);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const now = opts.now ?? new Date();
  const { privateKey, publicKey } = generateKey();
  const name = { ...CA_NAME, commonName: opts.commonName ?? CA_NAME.commonName };
  const certDer = buildCertificate({ profile: 'ca', serial: randomSerial(), subject: name, issuer: name, notBefore: new Date(now.getTime() - 60_000), notAfter: new Date(now.getTime() + days * DAY), publicKey, issuerKey: privateKey });
  const certPem = der.pem('CERTIFICATE', certDer);
  await writePrivateKey(path.join(dir, CA_KEY_FILE), privateKey);
  await writeAtomic(path.join(dir, CA_CERT_FILE), certPem);
  const register: Register = { format: REGISTER_FORMAT, ca_subject: new X509Certificate(certDer).subject, ca_key_sha256: publicKeyHash(publicKey), crl_number: 0, certificates: [] };
  await writeAtomic(path.join(dir, REGISTER_FILE), JSON.stringify(register, null, 2) + '\n');
  return { certPem };
}

export async function openCa(dir: string): Promise<CaHandle> {
  const key = await readPrivateKey(path.join(dir, CA_KEY_FILE));
  const certPem = await fs.readFile(path.join(dir, CA_CERT_FILE), 'utf8');
  const cert = new X509Certificate(certPem);
  if (!cert.ca || publicKeyHash(cert.publicKey) !== publicKeyHash(createPublicKey(key))) throw new Error('the CA key and certificate do not match');
  const register = JSON.parse(await fs.readFile(path.join(dir, REGISTER_FILE), 'utf8')) as Register;
  if (register.format !== REGISTER_FORMAT || register.ca_key_sha256 !== publicKeyHash(cert.publicKey)) throw new Error('the register does not belong to this CA');
  return { dir, key, cert, certPem, register };
}

async function saveRegister(ca: CaHandle) {
  await writeAtomic(path.join(ca.dir, REGISTER_FILE), JSON.stringify(ca.register, null, 2) + '\n');
}

function caName(ca: CaHandle): DistinguishedName {
  const cn = /CN=([^\n]+)/.exec(ca.cert.subject)?.[1] ?? CA_NAME.commonName;
  return { ...CA_NAME, commonName: cn };
}

export interface IssueRequest {
  profile: 'client' | 'server';
  /** Public key of the holder (PEM). When omitted, a key is generated here and written to keyOut. */
  publicKeyPem?: string;
  keyOut?: string;
  days?: number;
  now?: Date;
  /** client */
  deploymentCode?: string;
  deploymentId?: string;
  expectedLocations?: ExpectedLocations;
  /** server */
  dns?: string[];
  ip?: string[];
  /** Tests only: start the validity in the past. */
  notBefore?: Date;
}

export interface Issued {
  serial: string;
  certPem: string;
  notAfter: string;
}

function checkLocations(l: ExpectedLocations) {
  for (const k of ['data_storage', 'processing', 'backup', 'ai_processing'] as const) {
    if (!Array.isArray(l[k]) || !l[k].every((v) => typeof v === 'string' && LOCATION.test(v))) throw new Error(`expected_locations.${k} must be a list of location codes`);
  }
  const extra = Object.keys(l).filter((k) => !['data_storage', 'processing', 'backup', 'ai_processing'].includes(k));
  if (extra.length) throw new Error(`expected_locations has unknown keys ${extra.join(', ')}`);
}

export async function issue(ca: CaHandle, r: IssueRequest): Promise<Issued> {
  const now = r.now ?? new Date();
  const max = r.profile === 'client' ? LIMITS.clientDaysMax : LIMITS.serverDaysMax;
  const days = r.days ?? (r.profile === 'client' ? LIMITS.clientDaysDefault : LIMITS.serverDaysDefault);
  if (!(days > 0) || days > max) throw new Error(`a ${r.profile} certificate is valid for at most ${max} days`);
  const notBefore = r.notBefore ?? new Date(now.getTime() - 60_000);
  const notAfter = new Date(now.getTime() + days * DAY);
  if (notAfter.getTime() > Date.parse(ca.cert.validTo)) throw new Error('the certificate would outlive the CA; rotate the CA first');
  if (now.getTime() < Date.parse(ca.cert.validFrom) || now.getTime() >= Date.parse(ca.cert.validTo)) throw new Error('the CA is not valid now');

  let publicKey: KeyObject;
  let generatedKey: KeyObject | undefined;
  if (r.publicKeyPem) publicKey = parsePublicKey(r.publicKeyPem);
  else {
    if (!r.keyOut) throw new Error('give the holder\'s public key, or a file to write a new key to');
    const k = generateKey();
    publicKey = k.publicKey;
    generatedKey = k.privateKey;
  }
  const pkHash = publicKeyHash(publicKey);
  if (pkHash === ca.register.ca_key_sha256) throw new Error('the CA key cannot be certified as a link key');
  if (ca.register.certificates.some((c) => c.public_key_sha256 === pkHash && c.status === 'active'))
    throw new Error('this public key already has an active certificate; generate a new key for each certificate');

  let subject: DistinguishedName;
  let sans: { dns?: string[]; ip?: string[]; uri?: string[] };
  let code: string | null = null;
  let id: string | null = null;
  if (r.profile === 'client') {
    if (!r.deploymentCode || !DEPLOYMENT_CODE.test(r.deploymentCode)) throw new Error('a client certificate names one deployment by its code (global.deployments.code)');
    if (!r.deploymentId || !UUID.test(r.deploymentId)) throw new Error('a client certificate records the deployment\'s id (global.deployments.id, a UUID)');
    if (r.dns?.length || r.ip?.length) throw new Error('a client certificate carries no host names or addresses');
    const sameCode = ca.register.certificates.filter((c) => c.profile === 'client' && c.deployment_code === r.deploymentCode);
    if (sameCode.some((c) => c.deployment_id !== r.deploymentId)) throw new Error(`deployment ${r.deploymentCode} is registered here with another id`);
    if (ca.register.certificates.some((c) => c.profile === 'client' && c.deployment_id === r.deploymentId && c.deployment_code !== r.deploymentCode))
      throw new Error(`deployment id ${r.deploymentId} is registered here under another code`);
    const active = sameCode.filter((c) => c.status === 'active' && Date.parse(c.not_after) > now.getTime());
    if (active.length >= LIMITS.activePerDeployment) throw new Error(`deployment ${r.deploymentCode} already has ${active.length} active certificates; revoke the old one (superseded) first`);
    if (r.expectedLocations) checkLocations(r.expectedLocations);
    code = r.deploymentCode;
    id = r.deploymentId;
    subject = { commonName: code, organization: 'THYRON', organizationalUnit: 'Hybrid Plane B' };
    sans = { uri: [deploymentUri(code)] };
  } else {
    if (r.deploymentCode || r.deploymentId) throw new Error('a server certificate names no deployment');
    if (!r.dns?.length && !r.ip?.length) throw new Error('a server certificate needs a host name or address');
    subject = { commonName: r.dns?.[0] ?? r.ip![0]!, organization: 'THYRON', organizationalUnit: 'Hybrid link gateway' };
    sans = { dns: r.dns, ip: r.ip };
  }
  const serial = randomSerial();
  const certDer = buildCertificate({ profile: r.profile, serial, subject, issuer: caName(ca), notBefore, notAfter, publicKey, issuerKey: ca.key, sans });
  const cert = new X509Certificate(certDer);
  if (!cert.verify(ca.cert.publicKey)) throw new Error('the new certificate does not verify with the CA key');
  if (generatedKey) await writePrivateKey(r.keyOut!, generatedKey);
  const entry: RegisterEntry = {
    serial: serialHex(serial), profile: r.profile, subject: cert.subject.replace(/\n/g, ', '), sans: (cert.subjectAltName ?? '').split(', ').filter(Boolean),
    deployment_code: code, deployment_id: id, expected_locations: r.expectedLocations ?? null, public_key_sha256: pkHash,
    issued_at: now.toISOString(), not_before: notBefore.toISOString(), not_after: new Date(Date.parse(cert.validTo)).toISOString(),
    status: 'active', revoked_at: null, revocation_reason: null,
  };
  ca.register.certificates.push(entry);
  await saveRegister(ca);
  return { serial: entry.serial, certPem: der.pem('CERTIFICATE', certDer), notAfter: entry.not_after };
}

export async function revoke(ca: CaHandle, serial: string, reason: RevocationReason, now: Date = new Date()): Promise<RegisterEntry> {
  if (!(reason in REVOCATION_REASONS)) throw new Error(`reason must be one of ${Object.keys(REVOCATION_REASONS).join(', ')}`);
  const s = normaliseSerial(serial);
  const e = ca.register.certificates.find((c) => c.serial === s);
  if (!e) throw new Error(`no certificate with serial ${s} was issued by this CA`);
  if (e.status === 'revoked') throw new Error(`certificate ${s} is already revoked`);
  e.status = 'revoked';
  e.revoked_at = now.toISOString();
  e.revocation_reason = reason;
  await saveRegister(ca);
  return e;
}

/** Signs a new CRL (every revoked certificate that has not yet expired) and advances the CRL number. */
export async function makeCrl(ca: CaHandle, opts: { days?: number; now?: Date } = {}): Promise<string> {
  const days = opts.days ?? LIMITS.crlDaysDefault;
  if (!(days > 0) || days > LIMITS.crlDaysMax) throw new Error(`a CRL is valid for at most ${LIMITS.crlDaysMax} days`);
  const now = opts.now ?? new Date();
  ca.register.crl_number += 1;
  const revoked = ca.register.certificates
    .filter((c) => c.status === 'revoked' && Date.parse(c.not_after) > now.getTime() - DAY)
    .map((c) => ({ serial: Buffer.from(c.serial.length % 2 ? `0${c.serial}` : c.serial, 'hex'), revokedAt: new Date(c.revoked_at!), reason: c.revocation_reason ?? 'unspecified' as RevocationReason }));
  const crlDer = buildCrl({ issuer: caName(ca), issuerKey: ca.key, thisUpdate: new Date(now.getTime() - 60_000), nextUpdate: new Date(now.getTime() + days * DAY), crlNumber: ca.register.crl_number, revoked });
  await saveRegister(ca);
  return der.pem('X509 CRL', crlDer);
}

const allowListBody = (a: Omit<AllowList, 'signature'>) => Buffer.from(canonicalJson({ format: a.format, issued_at: a.issued_at, ca_key_sha256: a.ca_key_sha256, entries: a.entries }), 'utf8');

/** The signed allow-list for the gateway: active, unexpired client certificates, each mapped to one deployment. */
export function makeAllowList(ca: CaHandle, now: Date = new Date()): AllowList {
  const entries: AllowListEntry[] = ca.register.certificates
    .filter((c) => c.profile === 'client' && c.status === 'active' && Date.parse(c.not_after) > now.getTime())
    .map((c) => ({ serial: c.serial, deployment_code: c.deployment_code!, deployment_id: c.deployment_id!, not_after: c.not_after, expected_locations: c.expected_locations }))
    .sort((a, b) => a.serial.localeCompare(b.serial));
  const body = { format: ALLOW_LIST_FORMAT as typeof ALLOW_LIST_FORMAT, issued_at: now.toISOString(), ca_key_sha256: ca.register.ca_key_sha256, entries };
  return { ...body, signature: sign('sha256', allowListBody(body), ca.key).toString('base64') };
}

/** Checks an allow-list against the CA certificate. Returns the problems found. */
export function checkAllowList(input: unknown, caCert: X509Certificate): { list?: AllowList; problems: string[] } {
  const p: string[] = [];
  if (!isObject(input)) return { problems: ['the allow-list is not a JSON object'] };
  if (input.format !== ALLOW_LIST_FORMAT) p.push(`the allow-list format must be ${ALLOW_LIST_FORMAT}`);
  if (!isTimestamp(input.issued_at)) p.push('issued_at must be a UTC timestamp');
  if (input.ca_key_sha256 !== publicKeyHash(caCert.publicKey)) p.push('the allow-list was not made by this CA');
  if (!Array.isArray(input.entries)) return { problems: [...p, 'entries must be a list'] };
  const serials = new Set<string>();
  for (const e of input.entries as unknown[]) {
    if (!isObject(e) || typeof e.serial !== 'string' || typeof e.deployment_code !== 'string' || typeof e.deployment_id !== 'string' || !isTimestamp(e.not_after)) { p.push('an allow-list entry is malformed'); continue; }
    if (!DEPLOYMENT_CODE.test(e.deployment_code) || !UUID.test(e.deployment_id)) p.push(`allow-list entry ${e.serial} names no valid deployment`);
    if (serials.has(e.serial)) p.push(`serial ${e.serial} is listed twice`);
    serials.add(e.serial);
  }
  if (p.length) return { problems: p };
  let ok = false;
  try {
    ok = typeof input.signature === 'string' && verify('sha256', allowListBody(input as unknown as AllowList), caCert.publicKey, Buffer.from(input.signature, 'base64'));
  } catch {
    ok = false;
  }
  if (!ok) return { problems: ['the allow-list signature does not verify with the CA certificate'] };
  return { list: input as unknown as AllowList, problems: [] };
}

/** Certificates to rotate: active and ending within the given number of days. */
export function dueForRotation(ca: CaHandle, withinDays: number, now: Date = new Date()): RegisterEntry[] {
  const limit = now.getTime() + withinDays * DAY;
  return ca.register.certificates.filter((c) => c.status === 'active' && Date.parse(c.not_after) > now.getTime() && Date.parse(c.not_after) <= limit);
}
