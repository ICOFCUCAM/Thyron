import { invitationTokenHash, newInvitationToken } from '../../src/organisation/customer-actions';
import { staffDbRole } from '../../src/db/staff-db.service';

describe('invitation tokens (M4)', () => {
  it('are 256-bit, URL-safe, unique, and stored only as their SHA-256', () => {
    const a = newInvitationToken();
    const b = newInvitationToken();
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.token).not.toBe(b.token);
    expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(invitationTokenHash(a.token)).toBe(a.sha256);
    expect(a.sha256).not.toContain(a.token);
  });
});

describe('staff database roles', () => {
  it('commercial administrators take thyron_commercial_admin; others as before', () => {
    expect(staffDbRole({ role: 'commercial_admin' })).toBe('thyron_commercial_admin');
    expect(staffDbRole({ role: 'national_admin' })).toBe('thyron_national_admin');
    expect(staffDbRole({ role: 'platform_super_admin' })).toBe('thyron_platform_admin');
    expect(staffDbRole(null)).toBe('thyron_platform_admin');
  });
});
