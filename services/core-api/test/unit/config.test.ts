import { loadConfig } from '../../src/config/config';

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
});
