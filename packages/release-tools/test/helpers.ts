import { createPrivateKey, type KeyObject } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { generateSigningKey, TRUSTED_KEYS_FORMAT, type Purpose, type TrustedKey, type TrustedKeys } from '../src';

/** A key made at run time; no key material is kept in the repository. */
export interface TestKey { id: string; pub: string; priv: KeyObject; privPem: string }

export function newKey(): TestKey {
  const k = generateSigningKey();
  return { id: k.keyId, pub: k.publicKeyPem, priv: createPrivateKey(k.privateKeyPem), privPem: k.privateKeyPem };
}

export function trust(keys: { key: TestKey; purposes?: Purpose[]; from?: string; until?: string | null; revoked?: boolean }[]): TrustedKeys {
  return {
    format: TRUSTED_KEYS_FORMAT,
    keys: keys.map(({ key, purposes, from, until, revoked }): TrustedKey => ({
      key_id: key.id, public_key: key.pub, purposes: purposes ?? ['release', 'licence'],
      valid_from: from ?? '2020-01-01T00:00:00Z', valid_until: until === undefined ? null : until,
      ...(revoked !== undefined ? { revoked } : {}),
    })),
  };
}

export async function tempDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'thyron-release-test-'));
}

/** A minimal ustar archive (what an OCI image layout archive is). */
export function tar(entries: { name: string; data: string; type?: string }[]): Buffer {
  const blocks: Buffer[] = [];
  for (const e of entries) {
    const data = Buffer.from(e.data);
    const h = Buffer.alloc(512);
    h.write(e.name.slice(0, 100), 0);
    h.write('0000644\0', 100);
    h.write('0000000\0', 108);
    h.write('0000000\0', 116);
    h.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
    h.write('00000000000\0', 136);
    h.write('        ', 148);
    h.write(e.type ?? '0', 156);
    h.write('ustar\0', 257);
    h.write('00', 263);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

export const ociArchive = (digest: string) => tar([
  { name: 'oci-layout', data: '{"imageLayoutVersion":"1.0.0"}' },
  { name: 'blobs/sha256/' + digest.slice(7), data: '{}' },
  { name: 'index.json', data: JSON.stringify({ schemaVersion: 2, manifests: [{ mediaType: 'application/vnd.oci.image.index.v1+json', digest, size: 2 }] }) },
]);
