import { ApiProblem } from './problem';

interface PgError { code?: string; routine?: string; message?: string; constraint?: string; hint?: string }

const PROBLEM_CODE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
/** Rule refusals about the request's own content (422), not the state of the record (409). */
const UNPROCESSABLE = new Set(['intelligence.outside_authorisation', 'intelligence.query_invalid', 'intelligence.period_too_long', 'analytics.period_invalid',
  'intelligence.grant_invalid', 'intelligence.evidence_invalid', 'intelligence.custody_invalid', 'intelligence.export_incomplete',
  'ai.input_invalid', 'ai.individuals_excluded',
  'intelligence.commander_invalid', 'intelligence.case_invalid', 'intelligence.action_invalid', 'intelligence.review_required', 'intelligence.review_invalid',
  'compliance.owner_invalid', 'compliance.case_invalid', 'compliance.outcome_required', 'compliance.dsr_invalid', 'compliance.extension_invalid',
  'compliance.response_required', 'compliance.hold_scope_invalid', 'compliance.retention_invalid',
  'commercial.locations_invalid', 'commercial.deployment_model_mismatch', 'commercial.sovereign_mode_invalid', 'commercial.customer_managed_keys_required',
  'commercial.customer_keys_unavailable', 'commercial.standing_access_forbidden', 'commercial.cloud_plane_data_invalid', 'commercial.residency_violation',
  'commercial.transfer_mechanism_required', 'commercial.deployment_mismatch', 'commercial.ai_locations_required', 'commercial.reason_required',
  'compliance.export_scope_invalid', 'compliance.export_format_unsupported', 'compliance.exit_case_invalid',
  'compliance.deletion_too_early', 'compliance.contract_reference_required', 'compliance.key_step_invalid', 'compliance.certificate_invalid',
  'partner.reason_required', 'partner.arrangement_period', 'partner.notice_invalid', 'partner.customer_environment',
  'national.public_source_invalid', 'intelligence.rule_invalid', 'intelligence.escalation_invalid',
  'commercial.currency_mismatch', 'commercial.justification_required', 'commercial.service_period_required', 'commercial.licence_invalid',
  'commercial.base_line_invalid', 'commercial.project_invalid', 'commercial.managed_service_invalid', 'commercial.amendment_invalid', 'commercial.band_invalid',
  'commercial.pilot_contract_required', 'commercial.pilot_invalid', 'billing.invoice_invalid', 'billing.exceeds_value_line', 'billing.exceeds_balance',
  'commercial.acceptance_evidence_required', 'commercial.decision_reference_required', 'commercial.approver_invalid',
  // M22 E
  'sandbox.language_required', 'sandbox.time_zone_required', 'sandbox.organisation_invalid', 'sandbox.dataset_invalid', 'sandbox.label_required',
  'sandbox.reason_required', 'billing.currency_not_configured', 'billing.country_config_invalid', 'billing.country_config_approval', 'academy.lesson_unknown',
  'academy.answers_invalid', 'academy.quiz_incomplete', 'success.metric_unknown', 'success.period_invalid']);

/**
 * Maps database refusals to problems. The database is the last line of
 * enforcement, so its refusals reach the caller as 4xx, not 500. Only the
 * messages our own triggers raise (RAISE in plpgsql) are passed on: they are
 * written for people. Other database text stays in the log. A trigger that
 * names a stable problem code in its HINT (for example
 * `national.no_approved_profile`) gives the problem that code.
 */
export function problemFromDatabase(e: unknown): ApiProblem | null {
  if (typeof e !== 'object' || e === null) return null;
  const err = e as PgError;
  if (!err.code || !/^[0-9A-Z]{5}$/.test(err.code)) return null;
  const ours = err.routine === 'exec_stmt_raise' ? err.message : undefined;
  const code = ours && err.hint && PROBLEM_CODE.test(err.hint) ? err.hint : undefined;
  switch (err.code) {
    case '23514': return new ApiProblem(code && UNPROCESSABLE.has(code) ? 422 : 409, code ?? 'rule.violated', 'A platform rule refused the change', ours ?? `constraint ${err.constraint ?? ''}`.trim());
    case '23505': return new ApiProblem(409, 'request.conflict', 'It already exists', err.constraint ? `duplicate (${err.constraint})` : undefined);
    case '23503': return new ApiProblem(422, 'request.reference_invalid', 'A referenced record does not exist');
    case '23502':
    case '22P02':
    case '22007':
    case '22008': return new ApiProblem(400, 'request.invalid', 'The request is not valid');
    case '42501': return new ApiProblem(403, code ?? 'auth.forbidden', 'Not permitted', ours);
    case 'P0002': return new ApiProblem(404, code ?? 'request.not_found', 'Not found', ours);
    default: return null;
  }
}
