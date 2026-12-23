import { createHash } from 'node:crypto';
import { connectorsFromEnv, OAuthConnector, pkcePair } from '../../src/accounts/connectors';
import { KvVault, MemoryVault, vaultPath, vaultReference } from '../../src/accounts/vault';
import { loadConfig } from '../../src/config/config';

// Milestone M5: the credential vault, PKCE and connector configuration.
describe('vault references', () => {
  it('accept only the database\'s reference form', () => {
    expect(vaultReference('accounts/abc/1')).toBe('vault://accounts/abc/1');
    for (const bad of ['../etc', 'Accounts/x', 'a//b', '', 'a b']) expect(() => vaultReference(bad)).toThrow();
    expect(vaultPath('vault://accounts/abc')).toBe('accounts/abc');
    for (const bad of ['vault://../x', 'http://x', 'vault://a//b', 'AQX-token']) expect(() => vaultPath(bad)).toThrow();
  });
  it('the memory vault stores, returns copies and destroys', async () => {
    const v = new MemoryVault();
    const ref = await v.put('accounts/a/1', { access_token: 't' });
    const got = await v.get(ref);
    got!.access_token = 'changed';
    expect((await v.get(ref))!.access_token).toBe('t');
    await v.destroy(ref);
    expect(await v.get(ref)).toBeNull();
  });
  it('the KV vault sends its own token, never the secret in the address, and fails closed', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (init.method === 'GET') return new Response(JSON.stringify({ data: { data: { access_token: 's3cret' } } }), { status: 200 });
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    const v = new KvVault('https://vault.internal/', 'vt', 'thyron', fake);
    const ref = await v.put('accounts/a/1', { access_token: 's3cret' });
    expect(calls[0]!.url).toBe('https://vault.internal/v1/thyron/data/accounts/a/1');
    expect(calls[0]!.url).not.toContain('s3cret');
    expect((calls[0]!.init.headers as Record<string, string>)['X-Vault-Token']).toBe('vt');
    expect((await v.get(ref))!.access_token).toBe('s3cret');
    await v.destroy(ref);
    expect(calls[2]!.url).toBe('https://vault.internal/v1/thyron/metadata/accounts/a/1');
    const down = new KvVault('https://vault.internal', 'vt', 'thyron', (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch);
    await expect(down.put('accounts/a/2', { x: 'y' })).rejects.toMatchObject({ code: 'accounts.vault_unavailable' });
  });
});

describe('PKCE and the consent address', () => {
  it('derives an S256 challenge from a 43-character verifier', () => {
    const { verifier, challenge } = pkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
    expect(pkcePair().verifier).not.toBe(verifier);
  });
  it('puts no secret in the consent address', () => {
    const c = new OAuthConnector('tiktok', { authorizeUrl: 'https://p.test/auth', tokenUrl: 'https://p.test/token', profileIdField: 'id',
      clientId: 'ck', clientSecret: 'cs', defaultScopes: ['video.publish'], clientIdParam: 'client_key' });
    const u = new URL(c.authorisationUrl({ state: 's', codeChallenge: 'ch', redirectUri: 'https://app.test/cb', scopes: ['video.publish'] }));
    expect(Object.fromEntries(u.searchParams)).toEqual({ response_type: 'code', client_key: 'ck', redirect_uri: 'https://app.test/cb', scope: 'video.publish',
      state: 's', code_challenge: 'ch', code_challenge_method: 'S256' });
  });
});

describe('connector configuration', () => {
  const base = { CONNECTOR_LINKEDIN_AUTHORIZE_URL: 'https://p.test/auth', CONNECTOR_LINKEDIN_TOKEN_URL: 'https://p.test/token',
    CONNECTOR_LINKEDIN_CLIENT_ID: 'id', CONNECTOR_LINKEDIN_CLIENT_SECRET: 'super-secret', CONNECTOR_LINKEDIN_SCOPES: 'a b' };
  it('configures a platform only from its complete settings', () => {
    expect(connectorsFromEnv(base, true).configured()).toEqual(['linkedin']);
    expect(connectorsFromEnv(base, true).get('linkedin').defaultScopes).toEqual(['a', 'b']);
    expect(connectorsFromEnv({}, true).configured()).toEqual([]);
  });
  it('names the setting, never the value', () => {
    const { CONNECTOR_LINKEDIN_CLIENT_ID: _, ...missing } = base;
    expect(() => connectorsFromEnv(missing, true)).toThrow('CONNECTOR_LINKEDIN_CLIENT_ID');
    expect(() => connectorsFromEnv({ ...base, CONNECTOR_LINKEDIN_TOKEN_URL: 'http://p.test/token' }, true)).toThrow(/https in production/);
    expect(() => connectorsFromEnv({ ...base, CONNECTOR_LINKEDIN_TOKEN_URL: 'http://p.test/token' }, true)).not.toThrow(/super-secret/);
    expect(() => connectorsFromEnv({ ...base, CONNECTOR_LINKEDIN_PASSWORD: 'x' }, false)).toThrow('unknown connector setting');
  });
  it('an unconfigured platform is a clear refusal', () => {
    expect(() => connectorsFromEnv({}, false).get('x')).toThrow(expect.objectContaining({ code: 'accounts.connector_not_configured' }));
  });
});

describe('vault configuration', () => {
  const env = { NODE_ENV: 'production', DATABASE_URL: 'postgres://h/db', OIDC_ISSUER: 'https://idp.test/', OIDC_AUDIENCE: 'a', OIDC_JWKS_URI: 'https://idp.test/jwks',
    EVIDENCE_STORE: 's3', EVIDENCE_S3_BUCKET: 'evidence-bucket', EVIDENCE_S3_REGION: 'region-1', EVIDENCE_S3_KMS_KEY_ID: 'alias/evidence', EVIDENCE_RETENTION_DAYS: '2555', DATA_EXPORT_RETENTION_DAYS: '30',
    THYRON_PLANE: 'data', THYRON_REGION: 'region-1' };
  it('production needs the KV vault over https', () => {
    expect(() => loadConfig(env)).toThrow('CREDENTIAL_VAULT: must be kv in production');
    expect(() => loadConfig({ ...env, CREDENTIAL_VAULT: 'kv' })).toThrow('VAULT_ADDR');
    expect(() => loadConfig({ ...env, CREDENTIAL_VAULT: 'kv', VAULT_ADDR: 'http://vault', VAULT_TOKEN: 't' })).toThrow('VAULT_ADDR: must use https');
    expect(loadConfig({ ...env, CREDENTIAL_VAULT: 'kv', VAULT_ADDR: 'https://vault', VAULT_TOKEN: 't' }).CREDENTIAL_VAULT).toBe('kv');
  });
  it('callback addresses must use https', () => {
    expect(() => loadConfig({ ...env, NODE_ENV: 'test', OAUTH_REDIRECT_URIS: 'http://app/cb' })).toThrow('OAUTH_REDIRECT_URIS');
    expect(loadConfig({ ...env, NODE_ENV: 'test', OAUTH_REDIRECT_URIS: 'https://a/cb, https://b/cb' }).OAUTH_REDIRECT_URIS).toEqual(['https://a/cb', 'https://b/cb']);
  });
});
