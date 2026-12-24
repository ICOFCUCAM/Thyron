# Evidence hash verification failing

| Field | Value |
|---|---|
| Alert | `ThyronEvidenceVerificationFailing` (THY-MON-53) |
| Severity | SEV3 (minor); raise to SEV2 when THY-MON-09 fires with it |
| Routed to | Security on-call (24/7): security lead, then CISO; the compliance officer is notified |
| Rule file | [`infra/monitoring/rules/cases-evidence.yaml`](../../infra/monitoring/rules/cases-evidence.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`) and `region`. Work only
inside the affected deployment; a shared-cloud deployment serves several
countries.

## Symptom

A verification on demand (`POST /intelligence/evidence/{id}/verification`), or a read of an evidence object for the viewer, a redaction or a court bundle, could not confirm the item: `thyron_evidence_verifications_total{outcome!="intact"}` (`chain_broken`, `object_mismatch`, `unreadable`) or `thyron_evidence_integrity_failures_total` increased.

## Impact

The affected evidence cannot be shown, redacted or exported until its integrity is confirmed: the API refuses to serve bytes whose hash differs from the registered one (422 `evidence.integrity_failure`). If the object really changed, the evidence may no longer be usable in court.

## Severity

SEV3 (minor) for an unreadable store or a single broken chain. A hash mismatch also declares the SEV2 integrity incident and pages through THY-MON-09: follow [custody-integrity-failure.md](custody-integrity-failure.md) first.

## Immediate actions

1. Check whether THY-MON-09 fired at the same time. If it did, treat this as that incident.
2. For `unreadable`, check the evidence store (object storage availability, credentials of the API's role, the object-lock bucket's policy). Do not copy, move or rewrite objects to "repair" them.
3. Preserve the API and store access logs for the period.

## Diagnosis

Replace `$DEPLOYMENT` with the alert's label.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read hashes, counts and identifiers only; never
open the evidence itself while diagnosing.

```promql
sum by (outcome) (increase(thyron_evidence_verifications_total{deployment_id="$DEPLOYMENT"}[1h]))
```

```sql
SELECT action, count(*) FROM compliance.audit_events
 WHERE action IN ('intelligence.custody.verified', 'intelligence.evidence.integrity_failed') AND occurred_at > now() - interval '1 hour'
 GROUP BY 1;
```

A broken custody chain is located by `intelligence.verify_custody_chain(evidence_id)`, which returns the first broken sequence number.

## Escalation

Security lead at once for any `object_mismatch` or `chain_broken`. Engineering lead for an unreadable store lasting more than an hour.

## Recovery

An unreadable store recovers when the store does; verify the affected items again. A mismatch or a broken chain is never "fixed" in place: the original record stays, the incident records what happened, and the customer's counsel decides how the evidence is used. The alert clears after 30 minutes without a failed verification.

## Post-incident

A post-incident review is required for any mismatch or broken chain (specification 23 §5.4). For an unreadable store, record the cause and the fix in the ticket.
