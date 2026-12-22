import { describe, expect, it } from 'vitest';
import { detectAccess } from '../src/app/access.js';
import { fakeApi, roleRoutes } from './support/fake.js';

describe('staff role detection', () => {
  for (const role of ['platform_super_admin', 'platform_operator', 'national_admin', 'commercial_admin'] as const) {
    it(`finds ${role}`, async () => {
      const { api } = fakeApi(roleRoutes(role));
      expect(await detectAccess(api)).toEqual({ status: 'ready', role });
    });
  }

  it('reports a person who is not provisioned staff', async () => {
    const refuse = { status: 403, problem: { code: 'staff.not_provisioned' } };
    const { api } = fakeApi({ 'GET /global/contracts': refuse, 'GET /national/environments': refuse });
    expect((await detectAccess(api)).status).toBe('not_staff');
  });

  it('reports a missing second factor (auth.mfa_required)', async () => {
    const mfa = { status: 401, problem: { code: 'auth.mfa_required' } };
    const { api } = fakeApi({ 'GET /global/contracts': mfa, 'GET /national/environments': mfa });
    expect((await detectAccess(api)).status).toBe('mfa_required');
  });
});
