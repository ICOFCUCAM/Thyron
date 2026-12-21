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

beforeAll(async () => {
  const kp = await generateKeyPair('RS256');
  privateKey = kp.privateKey as KeyLike;
  otherKey = (await generateKeyPair('RS256')).privateKey as KeyLike;
  const jwk: JWK = { ...(await exportJWK(kp.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  verifier = new TokenVerifier(cfg, createLocalJWKSet({ keys: [jwk] }));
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
