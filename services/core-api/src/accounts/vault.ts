import { ApiProblem } from '../http/problem';

/**
 * The credential vault (specification 08 §5, ADR-0028). Platform tokens and
 * OAuth verifiers live here, never in the database: the database keeps only
 * `vault://` references. Secrets never leave the server, never reach a log
 * and are never given to an AI prompt.
 */
/** The customer the secret belongs to, where there is one: with a customer-managed key (M22) it is sealed with that customer's key. */
export interface VaultPutOptions { tenantId?: string }

export interface CredentialVault {
  /** Stores a secret at `path` (lower-case letters, digits, `/`, `_`, `-`) and returns its `vault://` reference. */
  put(path: string, secret: Record<string, string>, opts?: VaultPutOptions): Promise<string>;
  /** The secret, or null if it was destroyed or never existed. */
  get(reference: string): Promise<Record<string, string> | null>;
  /** Destroys every version of the secret. Idempotent. */
  destroy(reference: string): Promise<void>;
}

export const CREDENTIAL_VAULT = Symbol('CREDENTIAL_VAULT');

const PATH = /^[a-z0-9][a-z0-9/_-]{0,250}$/;

export function vaultReference(path: string): string {
  if (!PATH.test(path) || path.includes('//')) throw new Error('invalid vault path');
  return `vault://${path}`;
}

export function vaultPath(reference: string): string {
  const m = /^vault:\/\/([a-z0-9][a-z0-9/_-]{0,250})$/.exec(reference);
  if (!m || m[1]!.includes('//')) throw new Error('invalid vault reference');
  return m[1]!;
}

const vaultUnavailable = () => new ApiProblem(503, 'accounts.vault_unavailable', 'The credential vault is not available', 'Try again later.');

/** For tests and local development only: start-up refuses it in production. */
export class MemoryVault implements CredentialVault {
  private readonly store = new Map<string, Record<string, string>>();
  async put(path: string, secret: Record<string, string>, _opts?: VaultPutOptions) {
    const ref = vaultReference(path);
    this.store.set(ref, { ...secret });
    return ref;
  }
  async get(reference: string) {
    vaultPath(reference);
    const v = this.store.get(reference);
    return v ? { ...v } : null;
  }
  async destroy(reference: string) {
    vaultPath(reference);
    this.store.delete(reference);
  }
  /** Test helper: how many secrets are held. */
  size() { return this.store.size; }
  /** Test helper: the secret exactly as stored (sealed where the customer uses its own key). */
  raw(reference: string) { return this.store.get(reference); }
}

/**
 * A HashiCorp-Vault-compatible KV version 2 store over HTTPS. Encryption at
 * rest and key management (envelope encryption, KMS-held keys) are the
 * vault's own; the application authenticates with its own token and holds
 * no key material.
 */
export class KvVault implements CredentialVault {
  constructor(private readonly addr: string, private readonly token: string, private readonly mount: string,
              private readonly fetchImpl: typeof fetch = fetch, private readonly timeoutMs = 5000) {}

  private url(kind: 'data' | 'metadata', path: string) {
    return `${this.addr.replace(/\/$/, '')}/v1/${encodeURIComponent(this.mount)}/${kind}/${path.split('/').map(encodeURIComponent).join('/')}`;
  }

  private async call(method: string, url: string, body?: unknown): Promise<Response> {
    try {
      return await this.fetchImpl(url, {
        method, headers: { 'X-Vault-Token': this.token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(this.timeoutMs), redirect: 'error',
      });
    } catch {
      throw vaultUnavailable();
    }
  }

  async put(path: string, secret: Record<string, string>, _opts?: VaultPutOptions) {
    const ref = vaultReference(path);
    const r = await this.call('POST', this.url('data', path), { data: secret });
    if (!r.ok) throw vaultUnavailable();
    return ref;
  }

  async get(reference: string) {
    const r = await this.call('GET', this.url('data', vaultPath(reference)));
    if (r.status === 404) return null;
    if (!r.ok) throw vaultUnavailable();
    const body = (await r.json()) as { data?: { data?: Record<string, string> | null } };
    return body.data?.data ?? null;
  }

  async destroy(reference: string) {
    const r = await this.call('DELETE', this.url('metadata', vaultPath(reference)));
    if (!r.ok && r.status !== 404) throw vaultUnavailable();
  }
}
