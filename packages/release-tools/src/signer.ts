import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createPublicKey, sign, verify, type KeyObject } from 'node:crypto';
import { ed25519PublicKeyFrom } from './keys';

/**
 * Where a signature is made. Production signing keys live in a hardware
 * security module (HSM) or a cloud key service and never leave it: the tools
 * hand it the bytes to sign and receive the signature. A key file
 * (`fileSigner`) is for development and tests only (KEY-CEREMONY.md).
 *
 * Every signer checks each signature it returns against its public key, so a
 * misconfigured device, a wrong key id or a broken command is caught when
 * signing, never by a customer when verifying.
 */
export interface Signer {
  /** The Ed25519 public key whose private half signs. */
  readonly publicKey: KeyObject;
  /** Where the key is held, for reports: "file", "pkcs11:<token>/<id>", "command:<name>". */
  readonly description: string;
  /** True when the private key is held outside this process (HSM, key service). */
  readonly hardwareBacked: boolean;
  sign(data: Buffer): Promise<Buffer>;
}

export class SignerError extends Error {}

function checked(publicKey: KeyObject, data: Buffer, signature: Buffer, description: string): Buffer {
  if (signature.length !== 64) throw new SignerError(`${description} returned ${signature.length} bytes, not a 64-byte Ed25519 signature`);
  let ok = false;
  try { ok = verify(null, data, publicKey, signature); } catch { ok = false; }
  if (!ok) throw new SignerError(`${description} returned a signature that its public key does not verify: wrong key, key id or device`);
  return signature;
}

/** Signs with a private key held in this process. Development and tests only. */
export function fileSigner(privateKey: KeyObject): Signer {
  const publicKey = createPublicKey(privateKey);
  return {
    publicKey, description: 'file', hardwareBacked: false,
    async sign(data) { return checked(publicKey, data, sign(null, data, privateKey), 'the key file'); },
  };
}

export interface CommandSignerOptions {
  /**
   * Program and arguments, run without a shell. The data to sign is written
   * to its standard input, or, when an argument is "{input}", to a private
   * temporary file named there; when an argument is "{output}", the signature
   * is read from that file instead of standard output (for tools that cannot
   * read or write the pipes Node gives them, such as pkcs11-tool).
   */
  command: readonly string[];
  /** The public key of the key the command signs with (PEM, SPKI). */
  /** The signing key's public key: PEM, or the bytes an HSM's tools wrote (DER or the PKCS#11 form). */
  publicKeyPem: string | Buffer;
  /** A short name for reports. */
  name?: string;
  /** Extra environment for the command (for example the name of a PIN variable); the process environment is inherited. */
  env?: Record<string, string>;
  timeoutMs?: number;
  hardwareBacked?: boolean;
}

/**
 * Signs by running a command: an HSM or key-service client that reads the
 * data on standard input and writes the signature on standard output, either
 * as the 64 raw bytes or as base64 text. Its standard error is not shown, as
 * device tools can print PINs or tokens there.
 */
export function commandSigner(o: CommandSignerOptions): Signer {
  if (!o.command.length || !o.command[0]) throw new SignerError('the signing command is empty');
  let publicKey: KeyObject;
  // An HSM's tools may write the key as DER or in its PKCS#11 form (keys.ts).
  try { publicKey = ed25519PublicKeyFrom(o.publicKeyPem); } catch { throw new SignerError('the signer\'s public key must be an Ed25519 public key'); }
  const description = `command:${o.name ?? o.command[0]}`;
  return {
    publicKey, description, hardwareBacked: o.hardwareBacked ?? true,
    async sign(data) {
      const usesFiles = o.command.includes('{input}') || o.command.includes('{output}');
      const tmp = usesFiles ? await fs.mkdtemp(path.join(os.tmpdir(), 'thyron-sign-')) : undefined;
      try {
        const input = tmp ? path.join(tmp, 'input') : '';
        const output = tmp ? path.join(tmp, 'output') : '';
        if (tmp) await fs.writeFile(input, data, { mode: 0o600 });
        const args = o.command.slice(1).map((a) => (a === '{input}' ? input : a === '{output}' ? output : a));
        const stdout = await run(args, o.command.includes('{input}') ? Buffer.alloc(0) : data);
        return checked(publicKey, data, o.command.includes('{output}') ? await fs.readFile(output) : decode(stdout), description);
      } finally {
        if (tmp) await fs.rm(tmp, { recursive: true, force: true });
      }
      function decode(raw: Buffer): Buffer {
        const text = raw.toString('utf8').trim();
        return raw.length === 64 ? raw : /^[A-Za-z0-9+/]+={0,2}$/.test(text) ? Buffer.from(text, 'base64') : raw;
      }
    },
  };

  function run(args: string[], stdin: Buffer): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
        const child = spawn(o.command[0]!, args, { env: { ...process.env, ...o.env }, stdio: ['pipe', 'pipe', 'ignore'] });
        const out: Buffer[] = [];
        const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new SignerError(`${description} did not answer within ${o.timeoutMs ?? 30_000} ms`)); }, o.timeoutMs ?? 30_000);
        child.stdout.on('data', (b: Buffer) => out.push(b));
        child.on('error', (e) => { clearTimeout(timer); reject(new SignerError(`${description} could not be started: ${e.message}`)); });
        child.on('close', (code) => {
          clearTimeout(timer);
          if (code !== 0) return reject(new SignerError(`${description} failed with exit code ${String(code)}`));
          resolve(Buffer.concat(out));
        });
        child.stdin.on('error', () => { /* reported through close */ });
        child.stdin.end(stdin);
    });
  }
}

export interface Pkcs11SignerOptions {
  /** The PKCS#11 library of the HSM (for example the vendor's .so, or SoftHSM's for tests). */
  module: string;
  /** The token's label. */
  tokenLabel: string;
  /** The key's CKA_ID, in hex. */
  keyId: string;
  /** The NAME of the environment variable that holds the user PIN; the PIN itself is never an argument. */
  pinEnv: string;
  /** The signing key's public key: PEM, or the bytes an HSM's tools wrote (DER or the PKCS#11 form). */
  publicKeyPem: string | Buffer;
  /** The pkcs11-tool program (OpenSC); default "pkcs11-tool". */
  tool?: string;
}

/**
 * Signs inside a PKCS#11 HSM with OpenSC's pkcs11-tool (mechanism EDDSA).
 * The PIN is read by the tool from the named environment variable, so it
 * appears neither in arguments nor in process listings.
 */
export function pkcs11Signer(o: Pkcs11SignerOptions): Signer {
  if (!/^[0-9a-fA-F]+$/.test(o.keyId)) throw new SignerError('the PKCS#11 key id must be hex');
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(o.pinEnv)) throw new SignerError('the PIN variable name is not a valid environment variable name');
  if (process.env[o.pinEnv] === undefined) throw new SignerError(`the PIN variable ${o.pinEnv} is not set`);
  const s = commandSigner({
    command: [o.tool ?? 'pkcs11-tool', '--module', o.module, '--token-label', o.tokenLabel, '--login', '--pin', `env:${o.pinEnv}`,
      '--sign', '--mechanism', 'EDDSA', '--id', o.keyId, '--input-file', '{input}', '--output-file', '{output}'],
    publicKeyPem: o.publicKeyPem, name: 'pkcs11', hardwareBacked: true,
  });
  return { ...s, description: `pkcs11:${o.tokenLabel}/${o.keyId}`, sign: s.sign };
}
