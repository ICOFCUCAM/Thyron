import { staffVerifierConfig } from '../../src/auth/token-verifier';
import { loadConfig, platformEnabled } from '../../src/config/config';

const base = {
  DATABASE_URL: 'postgres://svc:pa55word@db:5432/thyron', OIDC_ISSUER: 'https://id.test/', OIDC_AUDIENCE: 'thyron-api',
  OIDC_JWKS_URI: 'https://id.test/jwks',
};

describe('loadConfig', () => {
  it('applies safe defaults', () => {
    expect(loadConfig(base)).toMatchObject({ PORT: 8080, REQUIRE_MFA: true, OIDC_ALGORITHMS: ['RS256', 'ES256'] });
  });
  it('refuses unsafe algorithms', () => {
    expect(() => loadConfig({ ...base, OIDC_ALGORITHMS: 'HS256' })).toThrow(/OIDC_ALGORITHMS/);
    expect(() => loadConfig({ ...base, OIDC_ALGORITHMS: 'none' })).toThrow(/OIDC_ALGORITHMS/);
  });
  it('requires https and MFA in production', () => {
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', OIDC_ISSUER: 'http://id.test/' })).toThrow(/OIDC_ISSUER/);
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', REQUIRE_MFA: 'false' })).toThrow(/REQUIRE_MFA/);
  });
  it('names fields but never prints values', () => {
    try { loadConfig({ ...base, OIDC_AUDIENCE: '' }); } catch (e) {
      expect(String(e)).toMatch(/OIDC_AUDIENCE/);
      expect(String(e)).not.toContain('pa55word');
    }
    expect.assertions(2);
  });
  it('enables the global control plane only with all four settings', () => {
    const staff = { PLATFORM_OIDC_ISSUER: 'https://staff-id.test/', PLATFORM_OIDC_AUDIENCE: 'thyron-global-admin',
      PLATFORM_OIDC_JWKS_URI: 'https://staff-id.test/jwks', PLATFORM_DATABASE_URL: 'postgres://staff:x@db/thyron' };
    expect(platformEnabled(loadConfig(base))).toBe(false);
    expect(platformEnabled(loadConfig({ ...base, ...staff }))).toBe(true);
    expect(() => loadConfig({ ...base, PLATFORM_OIDC_ISSUER: staff.PLATFORM_OIDC_ISSUER })).toThrow(/PLATFORM_DATABASE_URL/);
  });
  it('refuses staff and customers sharing one identity provider', () => {
    expect(() => loadConfig({ ...base, PLATFORM_OIDC_ISSUER: base.OIDC_ISSUER, PLATFORM_OIDC_AUDIENCE: 'a',
      PLATFORM_OIDC_JWKS_URI: 'https://id.test/jwks', PLATFORM_DATABASE_URL: 'postgres://s:x@db/t' })).toThrow(/different identity provider/);
  });
  it('production identity providers: amr and acr mapping, ages, tenant claim and key caching (M16)', () => {
    const c = loadConfig(base);
    expect(c).toMatchObject({ OIDC_MFA_ACR_VALUES: [], OIDC_TENANT_CLAIM: 'tenant_id', OIDC_JWKS_CACHE_SECONDS: 600, OIDC_JWKS_COOLDOWN_SECONDS: 30 });
    expect(c.OIDC_MFA_AMR_VALUES).toEqual(expect.arrayContaining(['otp', 'hwk', 'swk', 'sc', 'mfa']));
    expect(c.OIDC_MAX_AUTH_AGE_SECONDS).toBeUndefined();
    const set = loadConfig({ ...base, OIDC_MFA_AMR_VALUES: 'hwk, swk', OIDC_MFA_ACR_VALUES: 'https://loa.example/high,phr',
      OIDC_MAX_AUTH_AGE_SECONDS: '43200', OIDC_TENANT_CLAIM: 'https://thyron.example/tenant_id' });
    expect(set).toMatchObject({ OIDC_MFA_AMR_VALUES: ['hwk', 'swk'], OIDC_MFA_ACR_VALUES: ['https://loa.example/high', 'phr'],
      OIDC_MAX_AUTH_AGE_SECONDS: 43200, OIDC_TENANT_CLAIM: 'https://thyron.example/tenant_id' });
    expect(loadConfig({ ...base, OIDC_MFA_AMR_VALUES: '', OIDC_MFA_ACR_VALUES: 'phr' }).OIDC_MFA_AMR_VALUES).toEqual([]);
  });
  it('never lets a password or another single-factor method count as multi-factor', () => {
    for (const m of ['pwd', 'otp,pwd', 'pin', 'kba', 'user']) expect(() => loadConfig({ ...base, OIDC_MFA_AMR_VALUES: m })).toThrow(/OIDC_MFA_AMR_VALUES/);
    expect(() => loadConfig({ ...base, PLATFORM_OIDC_MFA_AMR_VALUES: 'hwk,pwd' })).toThrow(/PLATFORM_OIDC_MFA_AMR_VALUES/);
    expect(() => loadConfig({ ...base, OIDC_MFA_AMR_VALUES: '' })).toThrow(/no amr or acr value/);
    expect(() => loadConfig({ ...base, OIDC_MFA_ACR_VALUES: 'has space' })).toThrow(/OIDC_MFA_ACR_VALUES/);
    expect(() => loadConfig({ ...base, OIDC_TENANT_CLAIM: 'bad claim' })).toThrow(/OIDC_TENANT_CLAIM/);
    expect(() => loadConfig({ ...base, OIDC_MAX_AUTH_AGE_SECONDS: '10' })).toThrow(/OIDC_MAX_AUTH_AGE_SECONDS/);
  });
  it('gives staff their own sign-in strength, and the customer values when unset', () => {
    const staff = { PLATFORM_OIDC_ISSUER: 'https://staff-id.test/', PLATFORM_OIDC_AUDIENCE: 'thyron-global-admin',
      PLATFORM_OIDC_JWKS_URI: 'https://staff-id.test/jwks', PLATFORM_DATABASE_URL: 'postgres://staff:x@db/thyron' };
    const sv = staffVerifierConfig(loadConfig({ ...base, ...staff, PLATFORM_OIDC_MFA_AMR_VALUES: 'hwk', PLATFORM_OIDC_MAX_AUTH_AGE_SECONDS: '3600' }));
    expect(sv).toMatchObject({ OIDC_ISSUER: staff.PLATFORM_OIDC_ISSUER, OIDC_AUDIENCE: 'thyron-global-admin', OIDC_MFA_AMR_VALUES: ['hwk'], OIDC_MAX_AUTH_AGE_SECONDS: 3600 });
    const inherited = staffVerifierConfig(loadConfig({ ...base, ...staff, OIDC_MFA_ACR_VALUES: 'phr' }));
    expect(inherited.OIDC_MFA_ACR_VALUES).toEqual(['phr']);
    expect(() => loadConfig({ ...base, ...staff, PLATFORM_OIDC_MFA_AMR_VALUES: '', PLATFORM_OIDC_MFA_ACR_VALUES: '' })).toThrow(/for staff/);
  });
});
