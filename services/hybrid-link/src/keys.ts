import { createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';

/**
 * Key files. Private keys are generated where they are used (the CA host,
 * the gateway, the Plane B agent), written once with mode 0600 and never
 * printed, logged or sent over the link. Only public keys and certificates
 * travel between parties.
 */

export function generateKey(): { privateKey: KeyObject; publicKey: KeyObject } {
  return generateKeyPairSync('ec', { namedCurve: 'P-256' });
}

export const privatePem = (k: KeyObject) => k.export({ type: 'pkcs8', format: 'pem' }).toString();
export const publicPem = (k: KeyObject) => k.export({ type: 'spki', format: 'pem' }).toString();

/** Writes a private key; refuses to overwrite an existing file. */
export async function writePrivateKey(file: string, key: KeyObject): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await fs.writeFile(file, privatePem(key), { mode: 0o600, flag: 'wx' });
}

export async function readPrivateKey(file: string): Promise<KeyObject> {
  const st = await fs.stat(file);
  // Group read is tolerated: Kubernetes adds it for the pod's fsGroup on secret volumes (the manifests set defaultMode 0400).
  if ((st.mode & 0o007) !== 0 && process.platform !== 'win32') {
    throw new Error(`private key ${file} is readable by every user (mode ${(st.mode & 0o777).toString(8)}); set it to 0600 or 0400`);
  }
  const k = createPrivateKey(await fs.readFile(file));
  if (k.asymmetricKeyType !== 'ec') throw new Error(`${file} is not an ECDSA private key`);
  return k;
}

export function parsePublicKey(pemText: string): KeyObject {
  const k = createPublicKey(pemText);
  if (k.asymmetricKeyType !== 'ec' || k.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('the public key must be ECDSA P-256');
  return k;
}

/** Atomic write: a temporary file in the same directory, then rename. */
export async function writeAtomic(file: string, data: string | Buffer, mode = 0o644): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  await fs.writeFile(tmp, data, { mode });
  await fs.rename(tmp, file);
}
