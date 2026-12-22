import { describe, expect, it } from 'vitest';
import { endingSoon, graceEnds, licenceStanding } from '../src/lib/licence.js';

describe('licence standing (migration 0024)', () => {
  it('is not started, in term, in grace, then ended', () => {
    expect(licenceStanding('2027-01-01', '2027-12-31', '2026-12-22')).toBe('not_started');
    expect(licenceStanding('2026-01-01', '2026-12-31', '2026-12-22')).toBe('in_term');
    expect(licenceStanding('2026-01-01', null, '2030-01-01')).toBe('in_term');
    expect(licenceStanding('2025-01-01', '2026-12-01', '2026-12-22')).toBe('in_grace');
    expect(licenceStanding('2025-01-01', '2026-11-01', '2026-12-22')).toBe('ended');
  });
  it('grace lasts 30 days after the term end', () => {
    expect(graceEnds('2026-12-01')).toBe('2026-12-31');
  });
  it('flags terms ending within the notice window', () => {
    expect(endingSoon('2027-02-01', '2026-12-22')).toBe(true);
    expect(endingSoon('2028-02-01', '2026-12-22')).toBe(false);
  });
});
