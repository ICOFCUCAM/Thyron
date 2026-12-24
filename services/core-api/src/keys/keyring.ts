import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import type { CredentialVault, VaultPutOptions } from '../accounts/vault';
import { vaultPath } from '../accounts/vault';
import { ApiProblem } from '../http/problem';
import { KeyRevokedError, KeyServiceUnavailableError, type KeyService } from './key-service';

/**
 * The tenant key ring (M22, migration 0060; specification 08 §8.2):
 * envelope encryption with the customer's own key.
 *
 *   KEK (the customer's key, in the key service)  --wraps-->  data key (per customer, in the database only wrapped)
 *   data key (AES-256-GCM, in memory for a few minutes)  --encrypts-->  evidence objects, media, collected content,
 *                                                                        data export files, credential secrets
 *
 * A sealed value is: "THYK" | format 0x01 | data-key version (uint32, big
 * endian) | IV (12 bytes) | GCM tag (16 bytes) | ciphertext. The additional
 * authenticated data binds it to its customer, its place (an object's hash
 * or a vault path) and the data key version, so a sealed value moved to
 * another customer or place does not open.
 *
 * Revocation: once the key service no longer unwraps the data keys, nothing
 * sealed opens, for THYRON staff as for anyone; unwrapped data keys are kept
 * in memory at most KEY_CACHE_TTL_SECONDS and dropped at once when this
 * process records the revocation.
 */
export const TENANT_KEYRING = Symbol('TENANT_KEYRING');

export interface KeyMaterial {
  status: 'active' | 'revoked';
  key_service: string;
  key_name: string;
  kek_version: number;
  data_keys: { version: number; wrapped_key: string; kek_version: number }[];
}
/** Reads organisation.key_material for one customer (null: the customer does not use its own key). */
export type KeyMaterialSource = (tenantId: string) => Promise<KeyMaterial | null>;

export function poolKeyMaterial(pool: Pool): KeyMaterialSource {
  return async (tenantId) => {
    const c = await pool.connect();
    try {
      await c.query('BEGIN READ ONLY');
      await c.query('SET LOCAL ROLE thyron_app');
      const r = await c.query('SELECT status, key_service, key_name, kek_version, data_keys FROM organisation.key_material($1)', [tenantId]);
      await c.query('COMMIT');
      return (r.rows[0] as KeyMaterial | undefined) ?? null;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  };
}

const MAGIC = Buffer.from('THYK', 'ascii');
const FORMAT = 0x01;
const HEADER = MAGIC.length + 1 + 4 + 12 + 16;

export const tenantKeyRevoked = () => new ApiProblem(423, 'keys.revoked', 'The customer\'s key is revoked',
  'This data is protected by the customer\'s own key, which is revoked. It can be read again only after the customer restores the key.');
export const keyServiceUnavailable = () => new ApiProblem(503, 'keys.service_unavailable', 'The key service is not available', 'Try again later.');
export const keyServiceNotConfigured = () => new ApiProblem(503, 'keys.service_not_configured', 'No key service is configured for this deployment',
  'Customer-managed keys need the deployment to name a key service (KEY_SERVICE).');

export function isSealed(b: Buffer): boolean {
  return b.length > HEADER && b.subarray(0, 4).equals(MAGIC) && b[4] === FORMAT;
}

const aad = (tenantId: string, context: string, version: number) => Buffer.from(`thyron:${tenantId}:${context}:${version}`, 'utf8');

export interface KeyringOptions { cacheTtlMs: number; materialTtlMs?: number; now?: () => number }

export class TenantKeyring {
  private readonly material = new Map<string, { at: number; m: KeyMaterial | null }>();
  private readonly dataKeys = new Map<string, { at: number; key: Buffer }>();
  private readonly now: () => number;

  constructor(private readonly source: KeyMaterialSource, readonly service: KeyService | null, private readonly opts: KeyringOptions) {
    this.now = opts.now ?? Date.now;
  }

  /** Drops what this process holds for a customer (after any key operation). */
  forget(tenantId: string) {
    this.material.delete(tenantId);
    for (const k of [...this.dataKeys.keys()]) if (k.startsWith(`${tenantId}:`)) { this.dataKeys.get(k)!.key.fill(0); this.dataKeys.delete(k); }
  }

  private async materialOf(tenantId: string): Promise<KeyMaterial | null> {
    const c = this.material.get(tenantId);
    if (c && this.now() - c.at < (this.opts.materialTtlMs ?? 30_000)) return c.m;
    const m = await this.source(tenantId);
    this.material.set(tenantId, { at: this.now(), m });
    return m;
  }

  /** 'off' (the customer does not use its own key), 'active' or 'revoked'. */
  async state(tenantId: string): Promise<'off' | 'active' | 'revoked'> {
    return (await this.materialOf(tenantId))?.status ?? 'off';
  }

  private async dataKey(tenantId: string, m: KeyMaterial, version: number): Promise<Buffer> {
    if (m.status !== 'active') throw tenantKeyRevoked();
    const id = `${tenantId}:${version}`;
    const c = this.dataKeys.get(id);
    if (c && this.now() - c.at < this.opts.cacheTtlMs) return c.key;
    if (!this.service || this.service.kind !== m.key_service) throw keyServiceNotConfigured();
    const dk = m.data_keys.find((d) => d.version === version);
    if (!dk) throw tenantKeyRevoked();
    let key: Buffer;
    try {
      key = await this.service.unwrap(m.key_name, dk.wrapped_key);
    } catch (e) {
      if (e instanceof KeyRevokedError) { this.forget(tenantId); throw tenantKeyRevoked(); }
      if (e instanceof KeyServiceUnavailableError) throw keyServiceUnavailable();
      throw e;
    }
    if (key.length !== 32) throw tenantKeyRevoked();
    this.dataKeys.set(id, { at: this.now(), key });
    return key;
  }

  /**
   * Seals `plain` for the customer, bound to `context`. Null when the customer
   * does not use its own key (the caller stores the value as before).
   * Refuses (423) while the key is revoked: nothing new is written unprotected.
   */
  async seal(tenantId: string, plain: Buffer, context: string): Promise<Buffer | null> {
    const m = await this.materialOf(tenantId);
    if (!m) return null;
    const version = Math.max(...m.data_keys.map((d) => d.version));
    const key = await this.dataKey(tenantId, m, version);
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', key, iv);
    c.setAAD(aad(tenantId, context, version));
    const ct = Buffer.concat([c.update(plain), c.final()]);
    const v = Buffer.alloc(4);
    v.writeUInt32BE(version);
    return Buffer.concat([MAGIC, Buffer.from([FORMAT]), v, iv, c.getAuthTag(), ct]);
  }

  /** Opens a sealed value. 423 when the customer's key is revoked or the value does not open. */
  async open(tenantId: string, sealed: Buffer, context: string): Promise<Buffer> {
    if (!isSealed(sealed)) throw new Error('not a sealed value');
    const m = await this.materialOf(tenantId);
    if (!m) throw tenantKeyRevoked();
    const version = sealed.readUInt32BE(5);
    const key = await this.dataKey(tenantId, m, version);
    const d = createDecipheriv('aes-256-gcm', key, sealed.subarray(9, 21));
    d.setAAD(aad(tenantId, context, version));
    d.setAuthTag(sealed.subarray(21, 37));
    try {
      return Buffer.concat([d.update(sealed.subarray(HEADER)), d.final()]);
    } catch {
      throw tenantKeyRevoked();
    }
  }
}

/**
 * How the evidence store keeps an object's bytes (evidence-store.ts):
 * sealed with the customer's key when the customer uses one, as they are
 * otherwise. An object's name stays the SHA-256 of its plain bytes, so
 * references, manifests and court exports are unchanged; every read opens
 * the object and re-hashes the plain bytes.
 */
export interface ObjectCodec {
  encode(tenantId: string, sha256: string, plain: Buffer): Promise<Buffer>;
  decode(tenantId: string, sha256: string, stored: Buffer): Promise<Buffer>;
}

export const plainCodec: ObjectCodec = {
  encode: async (_t, _h, plain) => plain,
  decode: async (_t, _h, stored) => stored,
};

export function keyringCodec(keyring: TenantKeyring): ObjectCodec {
  return {
    async encode(tenantId, hash, plain) {
      return (await keyring.seal(tenantId, plain, `object:${hash}`)) ?? plain;
    },
    async decode(tenantId, hash, stored) {
      // An object stored before the customer used its own key is its plain bytes: its hash says so.
      if (createHash('sha256').update(stored).digest('hex') === hash || !isSealed(stored)) return stored;
      return keyring.open(tenantId, stored, `object:${hash}`);
    },
  };
}

/**
 * The credential vault with the customer's key: a secret stored for a
 * customer that uses its own key is kept sealed inside the vault
 * (`thyron_sealed`), bound to its path. Secrets stored without a customer
 * (OAuth verifiers) and before the customer used its own key are unchanged.
 */
export class ProtectedVault implements CredentialVault {
  constructor(private readonly inner: CredentialVault, private readonly keyring: TenantKeyring) {}

  async put(path: string, secret: Record<string, string>, opts: VaultPutOptions = {}) {
    if (!opts.tenantId) return this.inner.put(path, secret, opts);
    const sealed = await this.keyring.seal(opts.tenantId, Buffer.from(JSON.stringify(secret), 'utf8'), `vault:${path}`);
    if (!sealed) return this.inner.put(path, secret, opts);
    return this.inner.put(path, { thyron_sealed: '1', tenant_id: opts.tenantId, value: sealed.toString('base64') }, opts);
  }

  async get(reference: string) {
    const s = await this.inner.get(reference);
    if (!s || s.thyron_sealed !== '1') return s;
    const plain = await this.keyring.open(s.tenant_id!, Buffer.from(s.value ?? '', 'base64'), `vault:${vaultPath(reference)}`);
    return JSON.parse(plain.toString('utf8')) as Record<string, string>;
  }

  destroy(reference: string) {
    return this.inner.destroy(reference);
  }
}
