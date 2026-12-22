import { addDays } from './load.js';

/** The platform's grace period after a subscription's term (ADR-0035 decision 5; migration 0024, commercial.licence_grace_days()). */
export const LICENCE_GRACE_DAYS = 30;

/**
 * Proposed renewal-alert lead time: a licence "ending" within this many days
 * is shown on the overview. The lead time is an open owner decision
 * (ADR-0037, 90 days proposed); change it here when it is decided.
 */
export const LICENCE_ENDING_NOTICE_DAYS = 90;

export type Standing = 'not_started' | 'in_term' | 'in_grace' | 'ended';

/**
 * A licence's standing on a day, the same rule as the database's
 * commercial.licence_standing(term_start, term_end): before the start, in
 * term until the end date, in grace for 30 days after, then ended. A
 * perpetual licence (no end) stays in term. The API does not return the
 * standing (reported as a gap), so the console works it out from the terms.
 */
export function licenceStanding(termStart: string, termEnd: string | null | undefined, on: string): Standing {
  if (on < termStart) return 'not_started';
  if (!termEnd || on < termEnd) return 'in_term';
  if (on < addDays(termEnd, LICENCE_GRACE_DAYS)) return 'in_grace';
  return 'ended';
}

/** Whether a licence in term ends within the notice period. */
export function endingSoon(termEnd: string | null | undefined, on: string): boolean {
  return !!termEnd && termEnd > on && termEnd <= addDays(on, LICENCE_ENDING_NOTICE_DAYS);
}

/** The last day of grace (exclusive end), for messages. */
export function graceEnds(termEnd: string): string {
  return addDays(termEnd, LICENCE_GRACE_DAYS);
}
