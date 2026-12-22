# Evidence custody integrity failure

| Field | Value |
|---|---|
| Alert | `ThyronCustodyIntegrityFailure` (THY-MON-09) |
| Severity | SEV2 (major) |
| Routed to | Security on-call (24/7): security lead, then CISO |
| Rule file | [`infra/monitoring/rules/integrity.yaml`](../../infra/monitoring/rules/integrity.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

An evidence item's observed hash did not match its recorded hash, or `intelligence.verify_custody_chain` found a broken custody log; `intelligence.evidence.integrity_failed` was announced and the database raised an integrity incident (I-010, I-011).

## Impact

The evidence item may not be usable in court; the customer's case may be affected. A possible sign of tampering in the evidence store.

## Severity

SEV2 (major). Page. Acknowledge within 15 minutes; respond within 1 hour (specification 23 §4 and §5.1). Declare an incident. Customer updates every 2 hours.

If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3), naming the national environments affected.

## Immediate actions

1. Acknowledge and declare a SEV2 security incident; the security lead and the compliance officer join.
2. Preserve: keep the evidence file and its object-store versions untouched, export the custody log, record who accessed the item (`accessed` custody events).
3. Tell the case's lead investigator through the tenant's incident record; THYRON staff do not read the evidence itself.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Custody log of the item (operational columns):

```sql
SELECT seq, action, actor_id, observed_sha256, occurred_at FROM intelligence.custody_events
 WHERE evidence_id = '$EVIDENCE_ID' ORDER BY seq;
```

Verify the custody chain:

```sql
SELECT intelligence.verify_custody_chain('$EVIDENCE_ID');
```

## Escalation

Security lead and compliance officer at once; legal counsel if a case before a court is affected.

## Recovery

Determine whether the stored object or the record changed. Restore the original from the write-once evidence bucket if it is intact there. The failure stays recorded in the custody log and the incident.

## Post-incident

A post-incident review is required within 5 business days (specification 23 §5.4): timeline, root cause, contributing factors, actions with owners and due dates, blameless. For SEV1, a customer-facing summary within 10 business days.
