import { REPORT_TYPES } from '../../src/analytics/analytics.controller';
import { problemFromDatabase } from '../../src/http/pg-errors';

// Milestone M9 part 1 (ADR-0032): how the monitoring rules reach the caller.
const raised = (code: string, hint: string) => ({ code, hint, routine: 'exec_stmt_raise', message: 'refused' });

describe('monitoring refusals', () => {
  it.each(['intelligence.outside_authorisation', 'intelligence.query_invalid', 'intelligence.period_too_long', 'analytics.period_invalid'])(
    'a rule about the request itself (%s) is 422', (hint) => {
      const p = problemFromDatabase(raised('23514', hint))!;
      expect(p.getStatus()).toBe(422);
      expect(p.code).toBe(hint);
    });

  it.each([['23514', 'intelligence.task_not_active', 409], ['23514', 'intelligence.invalid_transition', 409],
           ['42501', 'intelligence.same_person', 403], ['42501', 'intelligence.authorisation_required', 403]])(
    'a rule about the record\'s state or the caller (%s %s) keeps its status', (code, hint, status) => {
      const p = problemFromDatabase(raised(code, hint))!;
      expect(p.getStatus()).toBe(status);
      expect(p.code).toBe(hint);
    });

  it('names its problem code only for the database\'s own refusals', () => {
    expect(problemFromDatabase({ code: '23514', hint: 'intelligence.query_invalid', routine: 'ExecConstraints' })!.code).toBe('rule.violated');
  });
});

describe('the report catalogue (I-018)', () => {
  it('holds no voter, persuasion or person report', () => {
    expect(REPORT_TYPES).toEqual(['communications_summary', 'publishing_activity', 'monitoring_summary']);
    for (const t of REPORT_TYPES) expect(t).not.toMatch(/voter|persua|person|profile|segment|individual/);
  });
});
