# Control evidence stale

| Field | Value |
|---|---|
| Alert | `ThyronControlEvidenceStale` (THY-MON-63) |
| Severity | SEV3 (minor) |
| Routed to | Compliance, with security on-call informed |
| Rule file | [`infra/monitoring/rules/assurance.yaml`](../../infra/monitoring/rules/assurance.yaml) |

All times are UTC. The alert's labels `deployment_id` and `mechanism` say where it fires and which evidence mechanism
(`global.control_mechanisms`, migration 0061) is behind. Work only inside that deployment.

## Symptom

The latest row of `global.control_evidence` for the mechanism is older than its `max_age_hours`
(`thyron_control_evidence_age_seconds` above `thyron_control_evidence_max_age_seconds`), or the mechanism has no
evidence at all (`thyron_control_evidence_never_collected`). The control evidence runner
(`services/core-api/src/assurance/control-evidence.runner.ts`) collects every `CONTROL_EVIDENCE_INTERVAL_MS` on the
control plane, when `CONTROL_EVIDENCE_DATABASE_URL` is set.

## Impact

The staff console's Control evidence page shows the controls that rely on this mechanism as needing attention, and an
auditor export would show the gap. Customers are not affected and no data is exposed. The evidence is "evidence for"
ISO/IEC 27001 Annex A and SOC 2 controls, never a certification; a gap must be explained, not hidden.

## Severity

SEV3 (minor). Ticket, no page. Respond within one business day. Raise to SEV2 if an audit fieldwork window is open.

## Immediate actions

1. Check the runner is on: the API logs `control evidence` at start on the control plane, and
   `CONTROL_EVIDENCE_DATABASE_URL` is set there (never on a data plane).
2. For artefact mechanisms (backups, restore tests, policy checks, vulnerability scans), check that the release artefacts
   directory (`CONTROL_EVIDENCE_ARTEFACTS_DIR`) holds the latest release's files and `operations/backup-report.json`.
   A missing file is recorded as `missing`, which is truthful: fix the pipeline that should write it, not the evidence.
3. Collect once by hand from the staff console (Control evidence → Collect evidence now, super administrator); the
   action is audited as `global.assurance.evidence_collected`.
4. Never insert or edit `global.control_evidence` by hand: rows are hash-chained and `verify_control_evidence()` would
   report the break.

## Diagnosis

```promql
max by (mechanism) (thyron_control_evidence_age_seconds{deployment_id="$DEPLOYMENT"}) / 3600
max by (mechanism, status) (thyron_control_evidence_status{deployment_id="$DEPLOYMENT"})
```

With just-in-time production access, approved and logged (NFR-SE-09):

```sql
SELECT mechanism, max(collected_at) AS latest, count(*) FROM global.control_evidence GROUP BY 1 ORDER BY 2;
SELECT * FROM global.verify_control_evidence();
```

## Escalation

Compliance lead, then the security lead. If the chain does not verify, treat it as a security incident.

## Recovery

The alert clears once fresh evidence is recorded for the mechanism.

## Post-incident

Record the gap's length in the evidence register so an auditor sees it explained. If an artefact was not produced by
the release pipeline, add a release gate for it.
