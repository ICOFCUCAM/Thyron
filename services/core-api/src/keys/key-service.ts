import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

/**
 * The key service behind customer-managed keys (M22, migration 0060;
 * specification 08 §8.2). A customer's key-encryption key (KEK) lives in an
 * HSM or KMS the deployment names; THYRON asks it to wrap and unwrap the
 * customer's data keys and never holds the KEK itself. Adapters: Vault
 * Transit (the credential vault's product, so no new vendor), and a
 * simulator for tests and development (refused in production). There is no
 * default: without KEY_SERVICE, customer-managed keys cannot be enabled.
 */
export interface KeyService {
  /** The adapter's code, recorded with the customer's key (organisation.key_protection.key_service). */
  readonly kind: string;
  /** Wraps a data key under the KEK's latest version. */
  wrap(keyName: string, dataKey: Buffer): Promise<{ wrapped: string; kekVersion: number }>;
  /** Unwraps a data key. Throws KeyRevokedError when the key service no longer has the key. */
  unwrap(keyName: string, wrapped: string): Promise<Buffer>;
  /** Creates a new version of the KEK and returns it. */
  rotate(keyName: string): Promise<number>;
  /** Re-wraps a wrapped data key under the KEK's latest version, without THYRON seeing the data key. */
  rewrap(keyName: string, wrapped: string): Promise<{ wrapped: string; kekVersion: number }>;
  /** Makes the KEK unusable (deletes it from the key service). Reversed only by the customer restoring it from their own backup. */
  revoke(keyName: string): Promise<void>;
  /** True when the key service answers (and, with a key name, holds that key). */
  health(keyName?: string): Promise<boolean>;
}

export const KEY_SERVICE = Symbol('KEY_SERVICE');

/** The key service did not answer, or answered with an error: try again later. */
export class KeyServiceUnavailableError extends Error {
  readonly code = 'keys.service_unavailable';
  constructor(message = 'the key service is not available') { super(message); }
}
/** The key service no longer has the customer's key (revoked or deleted), or refuses to use it. */
export class KeyRevokedError extends Error {
  readonly code = 'keys.revoked';
  constructor(message = 'the customer\'s key is revoked') { super(message); }
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{2,127}$/;
function checkName(name: string) {
  if (!NAME.test(name)) throw new Error('invalid key name');
}
const versionOf = (wrapped: string, prefix: string) => {
  const m = new RegExp(`^${prefix}:v(\\d+):`).exec(wrapped);
  if (!m) throw new KeyRevokedError('the wrapped data key is not in the key service\'s format');
  return Number(m[1]);
};

/**
 * HashiCorp Vault's Transit secrets engine (`/v1/<mount>/encrypt|decrypt|
 * rewrap/<key>`, `/keys/<key>/rotate`). The customer's key is created in
 * the customer's Transit mount (or THYRON's, for a sovereign deployment) by
 * the customer, who keeps its backup; THYRON's token may encrypt, decrypt,
 * rewrap, rotate and (for an approved revocation) delete it, nothing else.
 * Revocation deletes the key (the policy must allow `deletion_allowed`); a
 * deleted key is restored only by the customer, from their backup.
 */
export class VaultTransitKeyService implements KeyService {
  readonly kind = 'vault_transit';
  constructor(private readonly addr: string, private readonly token: string, private readonly mount: string,
              private readonly fetchImpl: typeof fetch = fetch, private readonly timeoutMs = 5000) {}

  private url(...parts: string[]) {
    return `${this.addr.replace(/\/$/, '')}/v1/${encodeURIComponent(this.mount)}/${parts.map(encodeURIComponent).join('/')}`;
  }

  private async call(method: string, url: string, body?: unknown): Promise<{ status: number; data: Record<string, unknown> | null }> {
    let r: Response;
    try {
      r = await this.fetchImpl(url, {
        method, headers: { 'X-Vault-Token': this.token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(this.timeoutMs), redirect: 'error',
      });
    } catch {
      throw new KeyServiceUnavailableError();
    }
    const text = await r.text().catch(() => '');
    let parsed: { data?: Record<string, unknown> } | null = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { status: r.status, data: parsed?.data ?? null };
  }

  /** 400 (key not found or not usable for this operation), 403 and 404 mean the key is gone or refused; 5xx and the rest: unavailable. */
  private refuse(status: number): never {
    if (status === 400 || status === 403 || status === 404) throw new KeyRevokedError();
    throw new KeyServiceUnavailableError();
  }

  async wrap(keyName: string, dataKey: Buffer) {
    checkName(keyName);
    const r = await this.call('POST', this.url('encrypt', keyName), { plaintext: dataKey.toString('base64') });
    if (r.status !== 200 || typeof r.data?.ciphertext !== 'string') this.refuse(r.status);
    const wrapped = r.data!.ciphertext as string;
    return { wrapped, kekVersion: versionOf(wrapped, 'vault') };
  }

  async unwrap(keyName: string, wrapped: string) {
    checkName(keyName);
    const r = await this.call('POST', this.url('decrypt', keyName), { ciphertext: wrapped });
    if (r.status !== 200 || typeof r.data?.plaintext !== 'string') this.refuse(r.status);
    return Buffer.from(r.data!.plaintext as string, 'base64');
  }

  async rotate(keyName: string) {
    checkName(keyName);
    const r = await this.call('POST', this.url('keys', keyName, 'rotate'));
    if (r.status !== 200 && r.status !== 204) this.refuse(r.status);
    const info = await this.call('GET', this.url('keys', keyName));
    if (info.status !== 200 || typeof info.data?.latest_version !== 'number') this.refuse(info.status);
    return info.data!.latest_version as number;
  }

  async rewrap(keyName: string, wrapped: string) {
    checkName(keyName);
    const r = await this.call('POST', this.url('rewrap', keyName), { ciphertext: wrapped });
    if (r.status !== 200 || typeof r.data?.ciphertext !== 'string') this.refuse(r.status);
    const out = r.data!.ciphertext as string;
    return { wrapped: out, kekVersion: versionOf(out, 'vault') };
  }

  async revoke(keyName: string) {
    checkName(keyName);
    const cfg = await this.call('POST', this.url('keys', keyName, 'config'), { deletion_allowed: true });
    if (cfg.status === 404) return;
    if (cfg.status !== 200 && cfg.status !== 204) this.refuse(cfg.status);
    const del = await this.call('DELETE', this.url('keys', keyName));
    if (del.status !== 204 && del.status !== 200 && del.status !== 404) this.refuse(del.status);
  }

  async health(keyName?: string) {
    try {
      if (keyName) {
        checkName(keyName);
        return (await this.call('GET', this.url('keys', keyName))).status === 200;
      }
      const r = await this.fetchImpl(`${this.addr.replace(/\/$/, '')}/v1/sys/health`, { signal: AbortSignal.timeout(this.timeoutMs), redirect: 'error' });
      return r.status === 200 || r.status === 429 || r.status === 473;
    } catch {
      return false;
    }
  }
}

/**
 * For tests and development only (start-up refuses it in production): keys
 * held in memory, AES-256-GCM, versions like a real key service, revocation
 * that deletes the key and a restore from a backup the customer kept.
 *
 * A hosted test site may also give it (KEY_SERVICE_SIMULATOR_KEYS,
 * KEY_SERVICE_SIMULATOR_STATE_FILE; both refused in production):
 *  - customer keys that exist from the start, as if the customer had created
 *    them in its own key service, so that a rehearsal can enable one through
 *    the API. For these the simulator also plays the customer's side: a
 *    revocation keeps the customer's own backup, and an approved restore
 *    restores the key from it first (restoreFromCustomerBackup);
 *  - a file (mode 0600) where the keys and those backups are kept, so that a
 *    restart does not make a customer's data unreadable.
 */
export class SimulatorKeyService implements KeyService {
  readonly kind = 'simulator';
  private readonly keys = new Map<string, Buffer[]>();
  private readonly customerBackups = new Map<string, Buffer[]>();
  private readonly preset: ReadonlySet<string>;
  /** Test helper: make the key service unreachable. */
  unreachable = false;

  constructor(opts: { presetKeys?: readonly string[]; stateFile?: string } = {}) {
    this.preset = new Set(opts.presetKeys ?? []);
    this.stateFile = opts.stateFile ?? null;
    if (this.stateFile && existsSync(this.stateFile)) {
      const st = JSON.parse(readFileSync(this.stateFile, 'utf8')) as { keys?: Record<string, string[]>; backups?: Record<string, string[]> };
      for (const [n, v] of Object.entries(st.keys ?? {})) this.keys.set(n, v.map((k) => Buffer.from(k, 'base64')));
      for (const [n, v] of Object.entries(st.backups ?? {})) this.customerBackups.set(n, v.map((k) => Buffer.from(k, 'base64')));
    }
    let added = false;
    for (const n of this.preset) {
      checkName(n);
      if (!this.keys.has(n) && !this.customerBackups.has(n)) { this.keys.set(n, [randomBytes(32)]); added = true; }
    }
    if (added) this.save();
  }
  private readonly stateFile: string | null;

  private save() {
    if (!this.stateFile) return;
    const enc = (m: Map<string, Buffer[]>) => Object.fromEntries([...m].map(([n, v]) => [n, v.map((k) => k.toString('base64'))]));
    const tmp = `${this.stateFile}.tmp`;
    writeFileSync(tmp, JSON.stringify({ keys: enc(this.keys), backups: enc(this.customerBackups) }), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.stateFile);
  }

  private versions(name: string): Buffer[] {
    checkName(name);
    if (this.unreachable) throw new KeyServiceUnavailableError();
    const v = this.keys.get(name);
    if (!v) throw new KeyRevokedError();
    return v;
  }

  /** Creates the customer's key (in a real key service, the customer does this). */
  create(name: string) {
    checkName(name);
    if (!this.keys.has(name)) { this.keys.set(name, [randomBytes(32)]); this.save(); }
  }
  /** The customer's own backup of every version (what they keep to be able to restore). */
  backup(name: string): string {
    return Buffer.from(JSON.stringify(this.versions(name).map((k) => k.toString('base64')))).toString('base64');
  }
  /** The customer restores a revoked key from their backup. */
  restore(name: string, backup: string) {
    checkName(name);
    this.keys.set(name, (JSON.parse(Buffer.from(backup, 'base64').toString()) as string[]).map((k) => Buffer.from(k, 'base64')));
    this.save();
  }
  /**
   * The simulated customer restores one of the preset keys from the backup it
   * kept when the key was revoked. False when there is none (not a preset
   * key, or never revoked): then the key stays as it is.
   */
  restoreFromCustomerBackup(name: string): boolean {
    checkName(name);
    const b = this.customerBackups.get(name);
    if (!b || this.keys.has(name)) return false;
    this.keys.set(name, b);
    this.customerBackups.delete(name);
    this.save();
    return true;
  }

  private enc(key: Buffer, plain: Buffer): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', key, iv);
    const ct = Buffer.concat([c.update(plain), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
  }
  private dec(key: Buffer, b64: string): Buffer {
    const raw = Buffer.from(b64, 'base64');
    const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    try {
      return Buffer.concat([d.update(raw.subarray(28)), d.final()]);
    } catch {
      throw new KeyRevokedError('the key service could not unwrap the data key');
    }
  }

  async wrap(name: string, dataKey: Buffer) {
    const v = this.versions(name);
    return { wrapped: `sim:v${v.length}:${this.enc(v[v.length - 1]!, dataKey)}`, kekVersion: v.length };
  }
  async unwrap(name: string, wrapped: string) {
    const v = this.versions(name);
    const n = versionOf(wrapped, 'sim');
    const key = v[n - 1];
    if (!key) throw new KeyRevokedError();
    return this.dec(key, wrapped.slice(`sim:v${n}:`.length));
  }
  async rotate(name: string) {
    const v = this.versions(name);
    v.push(randomBytes(32));
    this.save();
    return v.length;
  }
  async rewrap(name: string, wrapped: string) {
    return this.wrap(name, await this.unwrap(name, wrapped));
  }
  async revoke(name: string) {
    checkName(name);
    if (this.unreachable) throw new KeyServiceUnavailableError();
    const v = this.keys.get(name);
    if (v && this.preset.has(name)) this.customerBackups.set(name, v);
    this.keys.delete(name);
    this.save();
  }
  async health(name?: string) {
    if (this.unreachable) return false;
    return name ? this.keys.has(name) : true;
  }
}
