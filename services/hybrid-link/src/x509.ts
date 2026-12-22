import { createHash, createPublicKey, randomBytes, sign, type KeyObject } from 'node:crypto';
import { isIP } from 'node:net';
import * as der from './der';

/**
 * X.509 v3 certificates and v2 CRLs for the hybrid link's private CA
 * (RFC 5280). Keys are ECDSA P-256 and signatures ECDSA with SHA-256: every
 * TLS stack accepts them, and Node generates the keys locally.
 */

export const OID = {
  ecdsaWithSha256: '1.2.840.10045.4.3.2',
  commonName: '2.5.4.3',
  organization: '2.5.4.10',
  organizationalUnit: '2.5.4.11',
  subjectKeyIdentifier: '2.5.29.14',
  keyUsage: '2.5.29.15',
  subjectAltName: '2.5.29.17',
  basicConstraints: '2.5.29.19',
  crlNumber: '2.5.29.20',
  crlReason: '2.5.29.21',
  authorityKeyIdentifier: '2.5.29.35',
  extKeyUsage: '2.5.29.37',
  serverAuth: '1.3.6.1.5.5.7.3.1',
  clientAuth: '1.3.6.1.5.5.7.3.2',
} as const;

/** RFC 5280 section 5.3.1 reason codes the CA records. */
export const REVOCATION_REASONS = {
  unspecified: 0,
  keyCompromise: 1,
  cACompromise: 2,
  affiliationChanged: 3,
  superseded: 4,
  cessationOfOperation: 5,
} as const;
export type RevocationReason = keyof typeof REVOCATION_REASONS;

export interface DistinguishedName {
  commonName: string;
  organization?: string;
  organizationalUnit?: string;
}

export function encodeName(n: DistinguishedName): Buffer {
  const rdn = (type: string, value: string) => der.set(der.sequence(der.oid(type), der.utf8(value)));
  const parts: Buffer[] = [];
  if (n.organization) parts.push(rdn(OID.organization, n.organization));
  if (n.organizationalUnit) parts.push(rdn(OID.organizationalUnit, n.organizationalUnit));
  parts.push(rdn(OID.commonName, n.commonName));
  return der.sequence(...parts);
}

const algorithm = () => der.sequence(der.oid(OID.ecdsaWithSha256));

function extension(id: string, critical: boolean, value: Buffer): Buffer {
  return critical ? der.sequence(der.oid(id), der.boolean(true), der.octetString(value)) : der.sequence(der.oid(id), der.octetString(value));
}

/** Key identifier: SHA-1 of the subject public key bits (RFC 5280 section 4.2.1.2, method 1). */
export function keyIdentifier(publicKey: KeyObject): Buffer {
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  // P-256 SPKI ends with the 65-byte uncompressed point inside the BIT STRING.
  return createHash('sha1').update(spki.subarray(spki.length - 65)).digest();
}

/** A positive 127-bit random serial, first byte 0x10..0x7f (no sign padding, no leading zero nibble). */
export function randomSerial(): Buffer {
  const b = randomBytes(16);
  b[0] = 0x10 + (b[0]! % 0x70);
  return b;
}

/** Hex as Node reports serials (upper case, no leading zeros). */
export function serialHex(serial: Buffer): string {
  return normaliseSerial(serial.toString('hex'));
}

export function normaliseSerial(s: string): string {
  return s.replace(/:/g, '').toUpperCase().replace(/^0+(?=.)/, '');
}

export interface SubjectAltNames {
  dns?: string[];
  ip?: string[];
  uri?: string[];
}

function encodeSans(s: SubjectAltNames): Buffer {
  const names: Buffer[] = [];
  for (const d of s.dns ?? []) {
    if (!/^(\*\.)?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/.test(d)) throw new Error(`${d} is not a host name`);
    names.push(der.tlv(0x82, Buffer.from(d, 'ascii')));
  }
  for (const ip of s.ip ?? []) {
    const v = isIP(ip);
    if (v === 4) names.push(der.tlv(0x87, Buffer.from(ip.split('.').map(Number))));
    else if (v === 6) names.push(der.tlv(0x87, ipv6Bytes(ip)));
    else throw new Error(`${ip} is not an IP address`);
  }
  for (const u of s.uri ?? []) {
    if (!/^[a-z][a-z0-9+.-]*:[\x21-\x7e]+$/.test(u)) throw new Error(`${u} is not a URI`);
    names.push(der.tlv(0x86, Buffer.from(u, 'ascii')));
  }
  if (names.length === 0) throw new Error('a certificate needs at least one subject alternative name');
  return der.sequence(...names);
}

function ipv6Bytes(ip: string): Buffer {
  const [head, tail] = ip.includes('::') ? ip.split('::') : [ip, undefined];
  const h = head ? head.split(':') : [];
  const t = tail !== undefined && tail !== '' ? tail.split(':') : [];
  const groups = tail === undefined ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  const b = Buffer.alloc(16);
  groups.forEach((g, i) => b.writeUInt16BE(parseInt(g, 16), i * 2));
  return b;
}

export type CertificateProfile = 'ca' | 'server' | 'client';

export interface CertificateRequest {
  profile: CertificateProfile;
  serial: Buffer;
  subject: DistinguishedName;
  issuer: DistinguishedName;
  notBefore: Date;
  notAfter: Date;
  publicKey: KeyObject;
  /** The issuing CA's key: its public half gives the authority key identifier. */
  issuerKey: KeyObject;
  sans?: SubjectAltNames;
}

/** Builds and signs a certificate. Returns DER. */
export function buildCertificate(r: CertificateRequest): Buffer {
  if (r.publicKey.asymmetricKeyType !== 'ec' || r.issuerKey.asymmetricKeyType !== 'ec') throw new Error('the link uses ECDSA P-256 keys only');
  if (r.notAfter <= r.notBefore) throw new Error('a certificate must end after it starts');
  const exts: Buffer[] = [];
  if (r.profile === 'ca') {
    exts.push(extension(OID.basicConstraints, true, der.sequence(der.boolean(true), der.integer(0))));
    exts.push(extension(OID.keyUsage, true, der.namedBits([5, 6]))); // keyCertSign, cRLSign
  } else {
    exts.push(extension(OID.basicConstraints, true, der.sequence()));
    exts.push(extension(OID.keyUsage, true, der.namedBits([0]))); // digitalSignature
    exts.push(extension(OID.extKeyUsage, false, der.sequence(der.oid(r.profile === 'server' ? OID.serverAuth : OID.clientAuth))));
    exts.push(extension(OID.subjectAltName, false, encodeSans(r.sans ?? {})));
  }
  exts.push(extension(OID.subjectKeyIdentifier, false, der.octetString(keyIdentifier(r.publicKey))));
  exts.push(extension(OID.authorityKeyIdentifier, false, der.sequence(der.implicit(0, keyIdentifier(createPublicKey(r.issuerKey))))));
  const spki = r.publicKey.export({ type: 'spki', format: 'der' });
  const tbs = der.sequence(
    der.explicit(0, der.integer(2)),
    der.unsignedInteger(r.serial),
    algorithm(),
    encodeName(r.issuer),
    der.sequence(der.time(r.notBefore), der.time(r.notAfter)),
    encodeName(r.subject),
    spki,
    der.explicit(3, der.sequence(...exts)),
  );
  return der.sequence(tbs, algorithm(), der.bitString(sign('sha256', tbs, r.issuerKey)));
}

export interface RevokedEntry {
  serial: Buffer;
  revokedAt: Date;
  reason: RevocationReason;
}

export interface CrlRequest {
  issuer: DistinguishedName;
  issuerKey: KeyObject;
  thisUpdate: Date;
  nextUpdate: Date;
  crlNumber: number;
  revoked: RevokedEntry[];
}

/** Builds and signs a v2 CRL. Returns DER. */
export function buildCrl(r: CrlRequest): Buffer {
  const parts: Buffer[] = [der.integer(1), algorithm(), encodeName(r.issuer), der.time(r.thisUpdate), der.time(r.nextUpdate)];
  if (r.revoked.length) {
    parts.push(der.sequence(...r.revoked.map((e) => der.sequence(
      der.unsignedInteger(e.serial), der.time(e.revokedAt),
      der.sequence(extension(OID.crlReason, false, der.enumerated(REVOCATION_REASONS[e.reason])))))));
  }
  parts.push(der.explicit(0, der.sequence(
    extension(OID.crlNumber, false, der.integer(r.crlNumber)),
    extension(OID.authorityKeyIdentifier, false, der.sequence(der.implicit(0, keyIdentifier(createPublicKey(r.issuerKey))))),
  )));
  const tbs = der.sequence(...parts);
  return der.sequence(tbs, algorithm(), der.bitString(sign('sha256', tbs, r.issuerKey)));
}

/** URI subject alternative name that names a deployment (global.deployments.code). */
export const deploymentUri = (code: string) => `urn:thyron:deployment:${code}`;
export const DEPLOYMENT_URI = /^urn:thyron:deployment:([a-z0-9][a-z0-9-]{2,62})$/;
/** global.deployments.code (migration 0013 via core-api's DeploymentCreate). */
export const DEPLOYMENT_CODE = /^[a-z0-9][a-z0-9-]{2,62}$/;

/** thisUpdate, nextUpdate and the revoked serials of a CRL (structure only; OpenSSL checks its signature in the handshake). */
export function readCrl(crlDer: Buffer): { thisUpdate: Date; nextUpdate: Date; revokedSerials: string[] } {
  const top = der.readTlv(crlDer, 0);
  const tbs = der.children(crlDer, top)[0]!;
  const f = der.children(crlDer, tbs);
  // version, signature, issuer, thisUpdate, nextUpdate, [revokedCertificates], [0] extensions
  if (f.length < 5 || f[0]!.tag !== 0x02) throw new Error('not a version 2 CRL');
  const revokedSerials: string[] = [];
  const list = f[5];
  if (list && list.tag === 0x30) {
    for (const e of der.children(crlDer, list)) {
      const serial = der.children(crlDer, e)[0]!;
      revokedSerials.push(normaliseSerial(crlDer.subarray(serial.start, serial.end).toString('hex')));
    }
  }
  return { thisUpdate: der.readTime(crlDer, f[3]!), nextUpdate: der.readTime(crlDer, f[4]!), revokedSerials };
}
