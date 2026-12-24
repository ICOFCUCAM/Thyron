# An AI prompt version failed its evaluation: release blocked

| Field | Value |
|---|---|
| Alert | `ThyronAiEvaluationReleaseBlocked` (THY-MON-57) |
| Severity | SEV3 (minor) |
| Routed to | Platform team (business hours): AI lead, then engineering lead |
| Rule file | [`infra/monitoring/rules/ai-controls.yaml`](../../infra/monitoring/rules/ai-controls.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`,
`region` and `agent` (the agent's code). The prompt library is platform-wide
in a deployment; no customer data is involved.

## Symptom

`thyron_ai_evaluation_release_blocked{agent=...}` is 1: the latest evaluation run of a draft prompt version of the agent (spec 03 §6.5, migration 0052) failed its cases, or one category's pass rate (quality, bias or safety) fell below the released version's (`regression`). The staff console's **AI controls → Prompt library** shows the run with its passed and failed cases. A release is refused with `ai.evaluation_failed` or `ai.evaluation_regression`.

## Impact

None for customers: the worker keeps using the released version, or THYRON's built-in instructions when none is released. The improvement in the draft cannot ship until it passes. This alert is a release gate, not an outage.

## Severity

SEV3 (minor). Ticket, no page. Respond within one business day.

## Immediate actions

1. Open the run in the staff console and read which cases failed and why (deterministic checks and rubric grades are stored per case).
2. Do not lower the cases or their thresholds to make the version pass. A case is retired only by a super administrator with a reason, and a safety or bias case only with the AI lead's agreement.
3. Fix the draft as a new version and evaluate it again. If the failures come from provider outages (`error` results), evaluate again once THY-MON-48 has cleared.

## Diagnosis

```sql
SELECT r.id, v.agent_code, v.version, r.status, r.cases_total, r.cases_passed, r.pass_rates, r.regression, r.error, r.finished_at
  FROM global.ai_eval_runs r JOIN global.ai_prompt_versions v ON v.id = r.prompt_version_id
 ORDER BY r.created_at DESC LIMIT 10;
SELECT x.category, c.name, x.passed, x.checks, x.rubric_score, x.rubric_note, x.error
  FROM global.ai_eval_results x JOIN global.ai_eval_cases c ON c.id = x.case_id WHERE x.run_id = '$RUN' AND NOT x.passed;
```

```promql
sum by (agent, status, regression) (increase(thyron_ai_evaluation_runs_total{deployment_id="$DEPLOYMENT"}[7d]))
```

## Escalation

AI lead; the owner if a released version must be retired because a new safety case shows it failing (retiring returns the agent to its built-in instructions at once).

## Recovery

The alert clears when the agent's next evaluated version passes, or when the blocked draft is retired and another run passes.

## Post-incident

Record what the cases caught. Add a case for any failure found in production that the set did not catch (customers' feedback can propose one, without personal data).
