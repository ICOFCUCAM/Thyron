import request from 'supertest';
import { startHarness, T_A, type Harness } from './harness';

// M16: the API configured for a production identity provider (docs/identity/requirements.md).
// Customers: a hardware or software key, or a high level of assurance in acr, counts as the
// second factor (a one-time code does not, here); sign-ins older than an hour are refused;
// the tenant is read from a namespaced claim. Staff: phishing-resistant factors only.
const TENANT_CLAIM = 'https://thyron.example/tenant_id';
const LOA_HIGH = 'https://loa.example/high';
let h: Harness;
beforeAll(async () => {
  h = await startHarness({ staff: true, env: {
    OIDC_MFA_AMR_VALUES: 'hwk,swk', OIDC_MFA_ACR_VALUES: LOA_HIGH, OIDC_MAX_AUTH_AGE_SECONDS: '3600', OIDC_TENANT_CLAIM: TENANT_CLAIM,
    PLATFORM_OIDC_MFA_AMR_VALUES: 'hwk', PLATFORM_OIDC_MFA_ACR_VALUES: '', PLATFORM_OIDC_MAX_AUTH_AGE_SECONDS: '900',
  } });
});
afterAll(async () => { await h?.close(); });

const http = () => request(h.app.getHttpServer());
const as = (t: string) => ({ Authorization: `Bearer ${t}` });
const now = () => Math.floor(Date.now() / 1000);
const me = (t: string) => http().get('/api/v1/identity/me').set(as(t));

describe('customer sign-in strength from the configured amr and acr values', () => {
  it('accepts a configured factor with a recent sign-in', async () => {
    await me(await h.token('idp|owner-a', { auth_time: now() - 60 }, { amr: ['pwd', 'hwk'] })).expect(200);
    await me(await h.token('idp|owner-a', { auth_time: now() - 60, acr: LOA_HIGH }, { amr: [] })).expect(200);
  });
  it('refuses a factor this deployment does not count, and a password alone (RFC 9470)', async () => {
    for (const amr of [['pwd', 'otp'], ['pwd']]) {
      const r = await me(await h.token('idp|owner-a', { auth_time: now() - 60 }, { amr })).expect(401);
      expect(r.body.code).toBe('auth.mfa_required');
      expect(r.headers['www-authenticate']).toContain('insufficient_user_authentication');
    }
    const low = await me(await h.token('idp|owner-a', { auth_time: now() - 60, acr: 'https://loa.example/low' }, { amr: ['pwd'] })).expect(401);
    expect(low.body.code).toBe('auth.mfa_required');
  });
  it('asks for a new sign-in when the sign-in is too old or its time is missing (max_age)', async () => {
    for (const extra of [{ auth_time: now() - 7200 }, { auth_time: undefined }]) {
      const r = await me(await h.token('idp|owner-a', extra, { amr: ['pwd', 'hwk'] })).expect(401);
      expect(r.body.code).toBe('auth.mfa_required');
      expect(r.headers['www-authenticate']).toContain('max_age=3600');
    }
  });
  it('reads the tenant from the configured claim', async () => {
    const fresh = { auth_time: now() - 60 };
    expect((await me(await h.token('idp|multi', fresh, { amr: ['hwk'] })).expect(400)).body.code).toBe('identity.tenant_required');
    expect((await me(await h.token('idp|multi', { ...fresh, tenant_id: T_A }, { amr: ['hwk'] })).expect(400)).body.code).toBe('identity.tenant_required');
    await me(await h.token('idp|multi', { ...fresh, [TENANT_CLAIM]: T_A }, { amr: ['hwk'] })).expect(200);
  });
});

describe('staff sign-in strength is set separately', () => {
  const deployments = (t: string) => http().get('/api/v1/global/deployments').set(as(t));
  it('accepts a hardware key, refuses a one-time code or a software key', async () => {
    await deployments(await h.staffToken('staff|admin', { amr: ['pwd', 'hwk'], claims: { auth_time: now() - 60 } })).expect(200);
    for (const amr of [['pwd', 'otp'], ['pwd', 'swk']]) {
      expect((await deployments(await h.staffToken('staff|admin', { amr, claims: { auth_time: now() - 60 } })).expect(401)).body.code).toBe('auth.mfa_required');
    }
  });
  it('applies the staff maximum sign-in age, and the customer acr value does not count for staff', async () => {
    const r = await deployments(await h.staffToken('staff|admin', { amr: ['pwd', 'hwk'], claims: { auth_time: now() - 1800 } })).expect(401);
    expect(r.headers['www-authenticate']).toContain('max_age=900');
    await deployments(await h.staffToken('staff|admin', { amr: ['pwd'], claims: { auth_time: now() - 60, acr: LOA_HIGH } })).expect(401);
  });
  it('service accounts (no person signs in) are not asked for a second factor', async () => {
    expect((await deployments(await h.staffToken('staff|reporter', { amr: null })).expect(403)).body.code).toBe('auth.role_required');
  });
});
