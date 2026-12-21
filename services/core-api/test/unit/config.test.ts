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
});
