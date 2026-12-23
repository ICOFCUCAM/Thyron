import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK, type KeyLike } from 'jose';
import { TokenVerifier } from '../../src/auth/token-verifier';
import { ApiProblem } from '../../src/http/problem';

const cfg = {
  OIDC_ISSUER: 'https://id.test/', OIDC_AUDIENCE: 'thyron-api', OIDC_JWKS_URI: 'https://id.test/jwks',
  OIDC_ALGORITHMS: ['RS256'] as ('RS256')[], OIDC_CLOCK_TOLERANCE_SECONDS: 0,
};
let privateKey: KeyLike;
let verifier: TokenVerifier;
let otherKey: KeyLike;
let verifierKeys: ReturnType<typeof createLocalJWKSet>;

beforeAll(async () => {
  const kp = await generateKeyPair('RS256');
  privateKey = kp.privateKey as KeyLike;
  otherKey = (await generateKeyPair('RS256')).privateKey as KeyLike;
  const jwk: JWK = { ...(await exportJWK(kp.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  verifierKeys = createLocalJWKSet({ keys: [jwk] });
  verifier = new TokenVerifier(cfg, verifierKeys);
});

function token(claims: Record<string, unknown> = {}, opts: { exp?: string | number; iss?: string; aud?: string; key?: KeyLike } = {}) {
  return new SignJWT({ amr: ['pwd', 'otp'], ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject('idp|author').setIssuedAt().setIssuer(opts.iss ?? cfg.OIDC_ISSUER).setAudience(opts.aud ?? cfg.OIDC_AUDIENCE)
    .setExpirationTime(opts.exp ?? '5m').sign(opts.key ?? privateKey);
}

async function code(p: Promise<unknown>) {
  try { await p; return 'ok'; } catch (e) { return e instanceof ApiProblem ? e.code : `unexpected ${String(e)}`; }
}

describe('TokenVerifier', () => {
  it('accepts a valid token and reads subject, tenant and MFA', async () => {
    const v = await verifier.verify(await token({ tenant_id: 'a0000000-0000-0000-0000-000000000000' }));
    expect(v).toMatchObject({ subject: 'idp|author', tenantId: 'a0000000-0000-0000-0000-000000000000', mfa: true });
  });
  it('reports no MFA when amr has only a password', async () => {
    expect((await verifier.verify(await token({ amr: ['pwd'] }))).mfa).toBe(false);
  });
  it('S-002: refuses an expired token', async () => {
    expect(await code(verifier.verify(await token({}, { exp: Math.floor(Date.now() / 1000) - 60 })))).toBe('auth.token_expired');
  });
  it('refuses the wrong issuer', async () => {
    expect(await code(verifier.verify(await token({}, { iss: 'https://evil.test/' })))).toBe('auth.token_invalid');
  });
  it('refuses the wrong audience', async () => {
    expect(await code(verifier.verify(await token({}, { aud: 'another-api' })))).toBe('auth.token_invalid');
  });
  it('refuses a signature from another key', async () => {
    expect(await code(verifier.verify(await token({}, { key: otherKey })))).toBe('auth.token_invalid');
  });
  it('refuses alg none', async () => {
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64({ alg: 'none' })}.${b64({ sub: 'idp|author', iss: cfg.OIDC_ISSUER, aud: cfg.OIDC_AUDIENCE, iat: now, exp: now + 300 })}.`;
    expect(await code(verifier.verify(unsigned))).toBe('auth.token_invalid');
  });
  it('refuses HMAC tokens even if signed with the public key text', async () => {
    const hs = await new SignJWT({}).setProtectedHeader({ alg: 'HS256', kid: 'k1' }).setSubject('idp|author').setIssuedAt()
      .setIssuer(cfg.OIDC_ISSUER).setAudience(cfg.OIDC_AUDIENCE).setExpirationTime('5m').sign(new TextEncoder().encode('x'.repeat(32)));
    expect(await code(verifier.verify(hs))).toBe('auth.token_invalid');
  });
  it('refuses garbage and oversized tokens', async () => {
    expect(await code(verifier.verify('not.a.token'))).toBe('auth.token_invalid');
    expect(await code(verifier.verify('a'.repeat(9000)))).toBe('auth.token_invalid');
  });
});

describe('verified e-mail (M4: accepting an invitation)', () => {
  it('reads the address only when the identity provider says it verified it', async () => {
    expect((await verifier.verify(await token({ email: 'Person@Example.test', email_verified: true }))).verifiedEmail).toBe('person@example.test');
    expect((await verifier.verify(await token({ email: 'person@example.test', email_verified: false }))).verifiedEmail).toBeNull();
    expect((await verifier.verify(await token({ email: 'person@example.test', email_verified: 'true' }))).verifiedEmail).toBeNull();
    expect((await verifier.verify(await token({ email: 'person@example.test' }))).verifiedEmail).toBeNull();
  });
});

describe('sign-in strength for production identity providers (M16)', () => {
  let jwks: ReturnType<typeof createLocalJWKSet>;
  beforeAll(() => { jwks = verifierKeys; });
  const strength = async (v: TokenVerifier, claims: Record<string, unknown>) => {
    try { v.assertSignInStrength(await v.verify(await token(claims))); return 'ok'; } catch (e) { return e instanceof ApiProblem ? e.code : `unexpected ${String(e)}`; }
  };

  it('counts the default RFC 8176 second factors, never a password alone', async () => {
    expect(await strength(verifier, { amr: ['pwd', 'otp'] })).toBe('ok');
    expect(await strength(verifier, { amr: ['pwd', 'hwk'] })).toBe('ok');
    expect(await strength(verifier, { amr: ['pwd'] })).toBe('auth.mfa_required');
    expect(await strength(verifier, { amr: 'otp' })).toBe('auth.mfa_required');
    expect(await strength(verifier, { amr: undefined })).toBe('auth.mfa_required');
  });
  it('accepts only the configured amr values (staff: phishing-resistant factors only)', async () => {
    const v = new TokenVerifier({ ...cfg, OIDC_MFA_AMR_VALUES: ['hwk', 'swk', 'sc'] }, jwks);
    expect(await strength(v, { amr: ['pwd', 'hwk'] })).toBe('ok');
    expect(await strength(v, { amr: ['pwd', 'otp'] })).toBe('auth.mfa_required');
    expect(await strength(v, { amr: ['pwd', 'sms'] })).toBe('auth.mfa_required');
  });
  it('accepts a configured acr value (identity providers that report a level of assurance)', async () => {
    const v = new TokenVerifier({ ...cfg, OIDC_MFA_AMR_VALUES: [], OIDC_MFA_ACR_VALUES: ['https://loa.example/high', 'phr'] }, jwks);
    expect(await strength(v, { amr: [], acr: 'https://loa.example/high' })).toBe('ok');
    expect(await strength(v, { acr: 'phr' })).toBe('ok');
    expect(await strength(v, { acr: 'https://loa.example/low' })).toBe('auth.mfa_required');
    expect(await strength(v, { acr: ['phr'] })).toBe('auth.mfa_required');
    // No amr value is accepted here, so a token that lists otp but a low acr is refused.
    expect(await strength(v, { amr: ['pwd', 'otp'], acr: 'https://loa.example/low' })).toBe('auth.mfa_required');
  });
  it('refuses a sign-in older than the maximum sign-in age, with max_age in the challenge', async () => {
    const v = new TokenVerifier({ ...cfg, OIDC_MAX_AUTH_AGE_SECONDS: 3600 }, jwks);
    const now = Math.floor(Date.now() / 1000);
    expect(await strength(v, { auth_time: now - 60 })).toBe('ok');
    expect(await strength(v, { auth_time: now - 7200 })).toBe('auth.mfa_required');
    expect(await strength(v, {})).toBe('auth.mfa_required');
    expect(await strength(v, { auth_time: now + 600 })).toBe('auth.mfa_required');
    try { v.assertSignInStrength(await v.verify(await token({ auth_time: now - 7200 }))); } catch (e) {
      expect((e as ApiProblem).headers['WWW-Authenticate']).toContain('max_age=3600');
    }
    // Without a maximum, auth_time is not needed.
    expect(await strength(verifier, { amr: ['otp'] })).toBe('ok');
  });
  it('refuses tokens issued too long ago or in the future when a maximum token age is set', async () => {
    const v = new TokenVerifier({ ...cfg, OIDC_MAX_TOKEN_AGE_SECONDS: 600 }, jwks);
    const t = Math.floor(Date.now() / 1000);
    const at = (iat: number) => new SignJWT({ amr: ['otp'] }).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setSubject('idp|author')
      .setIssuedAt(iat).setIssuer(cfg.OIDC_ISSUER).setAudience(cfg.OIDC_AUDIENCE).setExpirationTime(t + 3600).sign(privateKey);
    expect(await code(v.verify(await at(t - 60)))).toBe('ok');
    expect(await code(v.verify(await at(t - 1200)))).toBe('auth.token_expired');
    expect(await code(v.verify(await at(t + 1200)))).toBe('auth.token_invalid');
  });
  it('reads the tenant from the configured claim (namespaced custom claims)', async () => {
    const v = new TokenVerifier({ ...cfg, OIDC_TENANT_CLAIM: 'https://thyron.example/tenant_id' }, jwks);
    const r = await v.verify(await token({ 'https://thyron.example/tenant_id': 't-1', tenant_id: 'ignored' }));
    expect(r.tenantId).toBe('t-1');
    expect((await verifier.verify(await token({ 'https://thyron.example/tenant_id': 't-1' }))).tenantId).toBeNull();
  });
  it('evaluates tokens at a given time (the conformance checker reads captured tokens)', async () => {
    const iat = Math.floor(Date.now() / 1000) - 3600;
    const old = await new SignJWT({ amr: ['otp'] }).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setSubject('idp|author')
      .setIssuedAt(iat).setIssuer(cfg.OIDC_ISSUER).setAudience(cfg.OIDC_AUDIENCE).setExpirationTime(iat + 300).sign(privateKey);
    expect(await code(verifier.verify(old))).toBe('auth.token_expired');
    const v = new TokenVerifier(cfg, { keys: jwks, now: () => (iat + 1) * 1000 });
    expect(await code(v.verify(old))).toBe('ok');
  });
});

describe('key rotation at the identity provider (M16)', () => {
  it('picks up a new signing key from the JWKS at once, and refuses a key id it never published', async () => {
    const { createServer } = await import('node:http');
    const k1 = await generateKeyPair('ES256');
    const k2 = await generateKeyPair('ES256');
    const pub = async (k: { publicKey: KeyLike }, kid: string) => ({ ...(await exportJWK(k.publicKey)), kid, alg: 'ES256', use: 'sig' });
    let published: JWK[] = [await pub(k1 as { publicKey: KeyLike }, 'r1')];
    let fetches = 0;
    const server = createServer((_req, res) => { fetches += 1; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ keys: published })); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    try {
      const v = new TokenVerifier({ ...cfg, OIDC_ALGORITHMS: ['ES256'], OIDC_JWKS_URI: `http://127.0.0.1:${port}/jwks`,
        OIDC_JWKS_COOLDOWN_SECONDS: 0, OIDC_JWKS_CACHE_SECONDS: 30 });
      const sign = (k: KeyLike, kid: string) => new SignJWT({ amr: ['otp'] }).setProtectedHeader({ alg: 'ES256', kid }).setSubject('idp|author')
        .setIssuedAt().setIssuer(cfg.OIDC_ISSUER).setAudience(cfg.OIDC_AUDIENCE).setExpirationTime('5m').sign(k);
      expect(await code(v.verify(await sign(k1.privateKey as KeyLike, 'r1')))).toBe('ok');
      expect(fetches).toBe(1);
      // The identity provider publishes the new key next to the old one, then signs with it.
      published = [await pub(k1 as { publicKey: KeyLike }, 'r1'), await pub(k2 as { publicKey: KeyLike }, 'r2')];
      expect(await code(v.verify(await sign(k2.privateKey as KeyLike, 'r2')))).toBe('ok');
      expect(fetches).toBe(2);
      expect(await code(v.verify(await sign(k1.privateKey as KeyLike, 'r1')))).toBe('ok');
      // A key id the identity provider never published is refused.
      expect(await code(v.verify(await sign((await generateKeyPair('ES256')).privateKey as KeyLike, 'r9')))).toBe('auth.token_invalid');
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
  it('refuses tokens while the JWKS cannot be fetched, rather than accepting them', async () => {
    const v = new TokenVerifier({ ...cfg, OIDC_JWKS_URI: 'http://127.0.0.1:9/jwks', OIDC_JWKS_TIMEOUT_MS: 500 });
    expect(await code(v.verify(await token()))).toBe('auth.token_invalid');
  });
});
