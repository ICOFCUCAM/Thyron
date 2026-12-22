# Audit hash-chain verification failed

| Field | Value |
|---|---|
| Alert | `ThyronAuditChainBroken` (ALR-05) |
| Severity | SEV2 (major) |
| Routed to | Security on-call (24/7): security lead, then CISO |
| Rule file | [`infra/monitoring/rules/integrity.yaml`](../../infra/monitoring/rules/integrity.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region`, and, where the
signal belongs to one country, `national_environment` (ISO country code of
the national environment). Work only inside the affected deployment and
national environment; a shared-cloud deployment serves several countries.

## Symptom

A verification of the audit hash chain found a break and `compliance.audit_chain.broken` was announced (specification 23 ALR-05; NFR-SE-07; S-008). The event names `chain_id`, `first_broken_seq` and `verified_at`.

## Impact

Audit records of the named chain may have been altered, deleted or lost from that sequence number on. Auditability is a launch gate; for intelligence tenants it can affect legal proceedings. This is a suspected security incident until shown otherwise.

## Severity

SEV2 (major). Page. Acknowledge within 15 minutes; respond within 1 hour (specification 23 §4 and §5.1). Declare an incident. Customer updates every 2 hours.

If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3), naming the national environments affected.

## Immediate actions

1. Acknowledge within 15 minutes and declare a SEV2 security incident; the security lead joins.
2. **Preserve evidence before anything else** (specification 23 §6 step 5): snapshot the database (a backup that is kept), export the chain's audit rows from `first_broken_seq - 10` onwards and the database logs, and record custody of the exports.
3. Do not repair, rewrite or delete audit rows. The table is append-only by design.
4. Check whether a restore, a migration or a manual change ran around the time of the first broken row.

## Diagnosis

Replace `$DEPLOYMENT`, `$ENV` and the other placeholders with the alert's labels.

Database queries below need just-in-time production access, approved and
logged (NFR-SE-09). They read operational columns and counts only; never
read or copy customer content while diagnosing.

Verify the chain again (as the auditor role):

```sql
SET ROLE thyron_auditor;
SELECT compliance.verify_audit_chain('$CHAIN_ID');
```

Rows around the break (no payloads):

```sql
SELECT seq, occurred_at, actor_type, action, object_type, outcome FROM compliance.audit_events
 WHERE chain_id = '$CHAIN_ID' AND seq BETWEEN $SEQ - 10 AND $SEQ + 10 ORDER BY seq;
```

The announcement:

```sql
SELECT id, tenant_id, occurred_at, payload FROM events.outbox
 WHERE event_type = 'compliance.audit_chain.broken' ORDER BY occurred_at DESC LIMIT 5;
```

## Escalation

Security lead at once; CISO and the compliance officer if tampering is confirmed. The compliance officer assesses customer and regulator notification (specification 23 §5.3).

## Recovery

Find the cause. If a restore lost a tail, document the lost range and the backup it came from. If tampering, follow the security incident runbook (specification 23 §6). The broken range stays visible; new events continue on the chain.

## Post-incident

A post-incident review is required within 5 business days (specification 23 §5.4): timeline, root cause, contributing factors, actions with owners and due dates, blameless. For SEV1, a customer-facing summary within 10 business days.
