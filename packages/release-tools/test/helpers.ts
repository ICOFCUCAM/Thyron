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
