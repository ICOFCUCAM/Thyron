# Daily audit-chain verification not run

| Field | Value |
|---|---|
| Alert | `ThyronAuditChainVerificationOverdue` (THY-MON-08) |
| Severity | SEV3 (minor) |
| Routed to | Security on-call (24/7): security lead, then CISO |
| Rule file | [`infra/monitoring/rules/integrity.yaml`](../../infra/monitoring/rules/integrity.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

No complete audit-chain verification has been recorded for 26 hours in the deployment, or none ever (NFR-SE-07 requires a daily job).

## Impact

A break in the audit chain would go unnoticed; ThyronAuditChainBroken cannot fire. No customer impact by itself.

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1). Customer updates daily if customers are affected.

## Immediate actions

1. Check the verification job's last run and its logs.
2. Run a verification by hand if the job cannot be fixed today (query below), and record the result in the ticket.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Last verification (PromQL):

```promql
time() - thyron_audit_chain_last_verified_timestamp_seconds{deployment_id="$DEPLOYMENT"}
```

Verify every chain by hand (as the auditor role):

```sql
SET ROLE thyron_auditor;
SELECT h.chain_id, compliance.verify_audit_chain(h.chain_id) FROM compliance.audit_chain_heads h;
```

## Escalation

Security lead if the job cannot run for a second day.

## Recovery

Restore the daily job; the alert clears with the next complete run.

## Post-incident

No formal review is required. Record the cause and the fix in the ticket; if the alert fired more than twice in a month or was not actionable, raise it at the monthly on-call review (NFR-OB-05: at most 10% non-actionable pages).
