/**
 * Why an invoice could not be generated (THY-MON-68), from the database's
 * refusal: the customer's country has no approved invoicing configuration,
 * the currency is not one it allows, or something unexpected failed. A
 * refusal about the request itself (a validation error, an amount over the
 * value line) is the caller's to correct and is not counted.
 */
export type InvoiceFailureReason = 'country_config_missing' | 'currency_not_configured' | 'unexpected';

export function invoiceFailureReason(e: unknown): InvoiceFailureReason | null {
  const err = (e ?? {}) as { hint?: string; code?: string; status?: number };
  if (err.hint === 'billing.country_config_required') return 'country_config_missing';
  if (err.hint === 'billing.currency_not_configured') return 'currency_not_configured';
  if (typeof err.status === 'number') return err.status >= 500 ? 'unexpected' : null;   // an ApiProblem raised before the database
  if (typeof err.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code)) {
    // Database refusals of the request (rules, references, permissions) are 4xx; anything else is unexpected.
    return /^(23|22|42|P0)/.test(err.code) ? null : 'unexpected';
  }
  return 'unexpected';
}
