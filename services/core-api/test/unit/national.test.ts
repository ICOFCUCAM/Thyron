import { staffDbRole } from '../../src/db/staff-db.service';
import { parsePage, encodeCursor } from '../../src/http/pagination';
import { problemFromDatabase } from '../../src/http/pg-errors';
import { ApiProblem } from '../../src/http/problem';

describe('national configuration engine (M3) helpers', () => {
  it('runs a national administrator as thyron_national_admin and everyone else as thyron_platform_admin', () => {
    expect(staffDbRole({ role: 'national_admin' })).toBe('thyron_national_admin');
    expect(staffDbRole({ role: 'platform_super_admin' })).toBe('thyron_platform_admin');
    expect(staffDbRole({ role: 'platform_operator' })).toBe('thyron_platform_admin');
    expect(staffDbRole(null)).toBe('thyron_platform_admin');
  });

  it('gives a trigger refusal the problem code named in its HINT', () => {
    const p = problemFromDatabase({ code: '23514', routine: 'exec_stmt_raise', message: 'no approved data-protection profile', hint: 'national.no_approved_profile' })!;
    expect(p.code).toBe('national.no_approved_profile');
    expect(p.getStatus()).toBe(409);
    expect(p.detail).toBe('no approved data-protection profile');
    expect(problemFromDatabase({ code: '42501', routine: 'exec_stmt_raise', message: 'x', hint: 'national.second_person_required' })!.code).toBe('national.second_person_required');
  });

  it('ignores a HINT that is not a problem code, or that PostgreSQL itself wrote', () => {
    expect(problemFromDatabase({ code: '23514', routine: 'exec_stmt_raise', message: 'x', hint: 'Use a different value.' })!.code).toBe('rule.violated');
    expect(problemFromDatabase({ code: '23514', routine: 'ExecConstraints', message: 'x', hint: 'national.residency_fixed' })!.code).toBe('rule.violated');
  });

  it('pages by version number and by language tag', () => {
    expect(parsePage({ cursor: encodeCursor('7') }, 'int').after).toBe('7');
    expect(parsePage({ cursor: encodeCursor('en-GB') }, 'lang').after).toBe('en-GB');
    for (const [bad, key] of [['0', 'int'], ['-1', 'int'], ['x', 'int'], ['EN', 'lang'], ["en'--", 'lang']] as const) {
      expect(() => parsePage({ cursor: encodeCursor(bad) }, key)).toThrow(ApiProblem);
    }
  });
});
