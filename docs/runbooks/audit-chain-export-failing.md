# Customer audit-chain exports failing their check

| Field | Value |
|---|---|
| Alert | `ThyronAuditChainExportFailing` (THY-MON-61) |
| Severity | SEV3 (minor); a broken chain also raises ALR-05 (SEV2) |
| Routed to | Security on-call (24/7): security lead, then CTO |
| Rule file | [`infra/monitoring/rules/trust-centre.yaml`](../../infra/monitoring/rules/trust-centre.yaml) |

All times are UTC. The alert's label `deployment_id` says where it fires (the deployment's code in `global.deployments`).
Work only inside that deployment.

## Symptom

A compliance officer or auditor exported a segment of their tenant's audit chain
(`GET /api/v1/compliance/audit-chain/export`, format `thyron.audit-chain/1`, `tools/audit-chain-verifier/FORMAT.md`) and
THYRON's own check of the export before sending it found a problem (`thyron_audit_chain_exports_total{result="broken"}`),
or more than three exports failed with an error in 30 minutes (`result="error"`).

## Impact

`broken`: the tenant's audit records may have been altered, removed or reordered, or the exporter and the hashing in
the database (migration 0007, `compliance.export_audit_segment` in 0058) disagree. The customer's offline verifier will
report the same. `compliance.audit_chain.broken` was announced, so ALR-05 is also firing: follow
[audit-chain-broken.md](audit-chain-broken.md) first. `error`: customers cannot obtain their export (often a range over
50 000 events, which is refused as `400`, or a slow database); no record is affected.

## Severity

SEV3 for errors. A `broken` result is handled as ALR-05, SEV2, within 15 minutes (NFR-SE-07).

## Immediate actions

1. `broken`: preserve evidence; do not re-run exports or "fix" rows. Run `compliance.verify_tenant_audit_chain` for the
   tenant (the audit-chain-broken runbook) to see whether the stored chain itself is broken or only the export.
2. If the stored chain verifies but the export does not, the exporter's text forms (FORMAT.md) drifted from the
   database's hashing: stop exports for the deployment by rolling core-api back, and open a defect.
3. `error`: read the API logs for the request ids; check database load.

## Diagnosis

Database queries below need just-in-time production access, approved and logged (NFR-SE-09). They read hashes and
sequence numbers only.

```sql
SELECT chain_id, last_seq, last_hash FROM compliance.audit_chain_heads WHERE chain_id = '$TENANT';
SELECT * FROM compliance.verify_tenant_audit_chain('$TENANT');
```

```promql
sum by (result) (increase(thyron_audit_chain_exports_total{deployment_id="$DEPLOYMENT"}[1h]))
```

## Escalation

Security lead; for a broken stored chain, the incident commander and the data protection officer, as ALR-05.

## Recovery

The alert clears 30 minutes after the last failing export. A broken chain is never rewritten: the break is documented
and the chain continues; the customer is told what was found.

## Post-incident

Record the cause. If the export format drifted, add the case to the verifier tests (`tools/audit-chain-verifier`) and
to `database/tests/48_trust_centre_governance.sql`.
