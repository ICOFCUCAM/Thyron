import { randomUUID } from 'node:crypto';

/**
 * Federation with the customer's identity provider through THYRON's own
 * customer identity provider (Keycloak, docs/identity/guide-keycloak.md),
 * which brokers it (M21; review item 191). THYRON's API never trusts the
 * customer's tokens directly: people still sign in to THYRON's realm, which
 * redirects them to their organisation's provider under an alias of the
 * tenant and maps a fixed `thyron_tenant` attribute. Applying a provider
 * needs an approved request (migration 0055). The client secret of an OIDC
 * provider is read from the credential vault when applied, never stored in
 * the database or logged.
 */
export interface BrokeredProvider {
  tenantId: string; alias: string; protocol: 'oidc' | 'saml'; displayName: string; settings: Record<string, string | string[] | boolean>;
  clientSecret: string | null; emailDomains: string[];
}
export interface BrokeredUser { alias: string; userName: string; email: string; displayName: string | null; externalId: string | null }

/** A person's live session at the identity provider (M22, security centre). No IP address is passed on. */
export interface BrokerSession { id: string; startedAt: string | null; lastAccessAt: string | null; clients: string[] }
/** A person's sign-in credential at the identity provider; only passkeys (WebAuthn) are listed to the security centre. */
export interface BrokerCredential { id: string; type: string; label: string | null; createdAt: string | null }
/** Keycloak's WebAuthn credential types: as a second factor, and passwordless. */
export const PASSKEY_TYPES = ['webauthn', 'webauthn-passwordless'];

export interface IdentityBroker {
  readonly kind: 'keycloak' | 'simulated';
  applyProvider(p: BrokeredProvider): Promise<void>;
  disableProvider(alias: string): Promise<void>;
  /** Creates (or finds) the person in THYRON's realm, linked to the customer's provider; returns their sign-in subject. */
  provisionUser(u: BrokeredUser): Promise<string>;
  setUserEnabled(subject: string, enabled: boolean): Promise<void>;
  /** The person's live sessions (M22). */
  listSessions(subject: string): Promise<BrokerSession[]>;
  /** Ends one of the person's sessions; false when the person has no such session. */
  endSession(subject: string, sessionId: string): Promise<boolean>;
  /** The person's passkeys (WebAuthn credentials) (M22). */
  listPasskeys(subject: string): Promise<BrokerCredential[]>;
  /** Removes one of the person's passkeys; false when the person has no such passkey. */
  removePasskey(subject: string, credentialId: string): Promise<boolean>;
}

export const IDENTITY_BROKER = Symbol('IDENTITY_BROKER');

/** For tests and development: remembers what it was asked, calls nobody. */
export class SimulatedIdentityBroker implements IdentityBroker {
  readonly kind = 'simulated' as const;
  readonly providers = new Map<string, BrokeredProvider & { enabled: boolean }>();
  readonly users = new Map<string, BrokeredUser & { enabled: boolean }>();
  failNext = false;

  async applyProvider(p: BrokeredProvider) {
    if (this.failNext) { this.failNext = false; throw new Error('simulated broker failure'); }
    this.providers.set(p.alias, { ...p, enabled: true });
  }
  async disableProvider(alias: string) {
    const p = this.providers.get(alias);
    if (p) p.enabled = false;
  }
  async provisionUser(u: BrokeredUser) {
    for (const [s, x] of this.users) if (x.alias === u.alias && x.userName === u.userName) return s;
    const subject = randomUUID();
    this.users.set(subject, { ...u, enabled: true });
    return subject;
  }
  async setUserEnabled(subject: string, enabled: boolean) {
    const u = this.users.get(subject);
    if (u) u.enabled = enabled;
  }
  /** Live sessions and credentials per subject, as a test seeds them. */
  readonly sessions = new Map<string, BrokerSession[]>();
  readonly credentials = new Map<string, BrokerCredential[]>();
  async listSessions(subject: string) {
    if (this.failNext) { this.failNext = false; throw new Error('simulated broker failure'); }
    return [...(this.sessions.get(subject) ?? [])];
  }
  async endSession(subject: string, sessionId: string) {
    const list = this.sessions.get(subject) ?? [];
    const kept = list.filter((x) => x.id !== sessionId);
    this.sessions.set(subject, kept);
    return kept.length !== list.length;
  }
  async listPasskeys(subject: string) {
    return (this.credentials.get(subject) ?? []).filter((c) => PASSKEY_TYPES.includes(c.type));
  }
  async removePasskey(subject: string, credentialId: string) {
    const list = this.credentials.get(subject) ?? [];
    const kept = list.filter((c) => !(c.id === credentialId && PASSKEY_TYPES.includes(c.type)));
    this.credentials.set(subject, kept);
    return kept.length !== list.length;
  }
}

export interface KeycloakSettings { baseUrl: string; realm: string; clientId: string; clientSecret: string }

/** Keycloak's admin REST API, with a service account of the customer realm (client credentials). */
export class KeycloakIdentityBroker implements IdentityBroker {
  readonly kind = 'keycloak' as const;
  private token: { value: string; until: number } | null = null;

  constructor(private readonly s: KeycloakSettings, private readonly fetchImpl: typeof fetch = fetch) {}

  private get admin() { return `${this.s.baseUrl.replace(/\/$/, '')}/admin/realms/${encodeURIComponent(this.s.realm)}`; }

  private async bearer(): Promise<string> {
    if (this.token && this.token.until > Date.now()) return this.token.value;
    const r = await this.fetchImpl(`${this.s.baseUrl.replace(/\/$/, '')}/realms/${encodeURIComponent(this.s.realm)}/protocol/openid-connect/token`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: this.s.clientId, client_secret: this.s.clientSecret }),
    });
    if (!r.ok) throw new Error(`the identity broker refused its service account (HTTP ${r.status})`);
    const j = await r.json() as { access_token: string; expires_in: number };
    this.token = { value: j.access_token, until: Date.now() + Math.max(10, j.expires_in - 30) * 1000 };
    return j.access_token;
  }

  private async call(method: string, path: string, body?: unknown): Promise<Response> {
    const r = await this.fetchImpl(`${this.admin}${path}`, { method, headers: { authorization: `Bearer ${await this.bearer()}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) });
    if (!r.ok && r.status !== 409) throw new Error(`the identity broker answered HTTP ${r.status} to ${method} ${path.split('?')[0]}`);
    return r;
  }

  async applyProvider(p: BrokeredProvider) {
    const s = p.settings;
    let config: Record<string, string>;
    if (p.protocol === 'oidc') {
      const discovery = String(s.discovery_url ?? `${String(s.issuer).replace(/\/$/, '')}/.well-known/openid-configuration`);
      const imported = await (await this.call('POST', '/identity-provider/import-config', { providerId: 'oidc', fromUrl: discovery })).json() as Record<string, string>;
      config = { ...imported, clientId: String(s.client_id), clientSecret: p.clientSecret ?? '', clientAuthMethod: 'client_secret_post', syncMode: 'FORCE',
        defaultScope: Array.isArray(s.scopes) ? s.scopes.join(' ') : 'openid email profile', pkceEnabled: String(s.pkce !== false), pkceMethod: 'S256',
        validateSignature: 'true', useJwksUrl: 'true' };
    } else {
      const fromMetadata = s.metadata_url
        ? await (await this.call('POST', '/identity-provider/import-config', { providerId: 'saml', fromUrl: String(s.metadata_url) })).json() as Record<string, string>
        : {};
      config = { ...fromMetadata, idpEntityId: String(s.entity_id), singleSignOnServiceUrl: String(s.sso_url), validateSignature: 'true', wantAssertionsSigned: 'true',
        nameIDPolicyFormat: String(s.name_id_format ?? 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress'), syncMode: 'FORCE', postBindingResponse: 'true' };
    }
    const rep = { alias: p.alias, displayName: p.displayName, providerId: p.protocol, enabled: true, trustEmail: false, storeToken: false,
      firstBrokerLoginFlowAlias: 'first broker login', config };
    const created = await this.call('POST', '/identity-provider/instances', rep);
    if (created.status === 409) await this.call('PUT', `/identity-provider/instances/${encodeURIComponent(p.alias)}`, rep);
    // Every person who signs in through this provider carries the tenant: a fixed attribute, never one the provider sends.
    await this.call('POST', `/identity-provider/instances/${encodeURIComponent(p.alias)}/mappers`, {
      name: 'thyron-tenant', identityProviderAlias: p.alias, identityProviderMapper: 'hardcoded-attribute-idp-mapper',
      config: { attribute: 'thyron_tenant', 'attribute.value': p.tenantId, syncMode: 'FORCE' } });
  }

  async disableProvider(alias: string) {
    const r = await this.call('GET', `/identity-provider/instances/${encodeURIComponent(alias)}`);
    const rep = await r.json() as Record<string, unknown>;
    await this.call('PUT', `/identity-provider/instances/${encodeURIComponent(alias)}`, { ...rep, enabled: false });
  }

  async provisionUser(u: BrokeredUser) {
    const found = await (await this.call('GET', `/users?exact=true&username=${encodeURIComponent(u.userName)}`)).json() as { id: string }[];
    if (found[0]) return found[0].id;
    const r = await this.call('POST', '/users', { username: u.userName, email: u.email, enabled: true, emailVerified: false,
      ...(u.displayName ? { firstName: u.displayName } : {}),
      federatedIdentities: [{ identityProvider: u.alias, userId: u.externalId ?? u.userName, userName: u.userName }] });
    const loc = r.headers.get('location');
    const id = loc?.split('/').pop();
    if (id) return id;
    const again = await (await this.call('GET', `/users?exact=true&username=${encodeURIComponent(u.userName)}`)).json() as { id: string }[];
    if (!again[0]) throw new Error('the identity broker did not create the user');
    return again[0].id;
  }

  async setUserEnabled(subject: string, enabled: boolean) {
    await this.call('PUT', `/users/${encodeURIComponent(subject)}`, { enabled });
  }

  async listSessions(subject: string): Promise<BrokerSession[]> {
    const rows = await (await this.call('GET', `/users/${encodeURIComponent(subject)}/sessions`)).json() as
      { id: string; start?: number; lastAccess?: number; clients?: Record<string, string> }[];
    const iso = (ms?: number) => (typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : null);
    return rows.map((r) => ({ id: r.id, startedAt: iso(r.start), lastAccessAt: iso(r.lastAccess), clients: Object.values(r.clients ?? {}).slice(0, 20) }));
  }

  async endSession(subject: string, sessionId: string): Promise<boolean> {
    // Only a session of this person: the admin API would end anyone's.
    if (!(await this.listSessions(subject)).some((x) => x.id === sessionId)) return false;
    await this.call('DELETE', `/sessions/${encodeURIComponent(sessionId)}`);
    return true;
  }

  async listPasskeys(subject: string): Promise<BrokerCredential[]> {
    const rows = await (await this.call('GET', `/users/${encodeURIComponent(subject)}/credentials`)).json() as
      { id: string; type: string; userLabel?: string; createdDate?: number }[];
    return rows.filter((r) => PASSKEY_TYPES.includes(r.type)).map((r) => ({ id: r.id, type: r.type, label: r.userLabel ?? null,
      createdAt: typeof r.createdDate === 'number' ? new Date(r.createdDate).toISOString() : null }));
  }

  async removePasskey(subject: string, credentialId: string): Promise<boolean> {
    if (!(await this.listPasskeys(subject)).some((c) => c.id === credentialId)) return false;
    await this.call('DELETE', `/users/${encodeURIComponent(subject)}/credentials/${encodeURIComponent(credentialId)}`);
    return true;
  }
}

/** The broker from the environment: Keycloak when its four variables are set, else none (single sign-on stays off). */
export function brokerFromEnv(env: NodeJS.ProcessEnv): IdentityBroker | null {
  const keys = ['IDENTITY_BROKER_URL', 'IDENTITY_BROKER_REALM', 'IDENTITY_BROKER_CLIENT_ID', 'IDENTITY_BROKER_CLIENT_SECRET'] as const;
  const set = keys.filter((k) => env[k]);
  if (set.length === 0) return null;
  if (set.length !== keys.length) throw new Error(`invalid configuration: ${keys.filter((k) => !env[k]).join(', ')}: needed with ${set.join(', ')}`);
  const url = new URL(env.IDENTITY_BROKER_URL!);
  if (url.protocol !== 'https:' && env.NODE_ENV === 'production') throw new Error('invalid configuration: IDENTITY_BROKER_URL: must use https in production');
  return new KeycloakIdentityBroker({ baseUrl: env.IDENTITY_BROKER_URL!, realm: env.IDENTITY_BROKER_REALM!, clientId: env.IDENTITY_BROKER_CLIENT_ID!,
    clientSecret: env.IDENTITY_BROKER_CLIENT_SECRET! });
}
