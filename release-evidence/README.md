# Release evidence

Evidence that a THYRON release passed its release gates (specification 13 §9).
The release-gate runner (`tools/release-gates/release_gates.py`) reads this
folder and writes the release-readiness report. **A gate is never reported as
passed without evidence here**, and nothing in this folder is committed with
the code: it starts empty, so every gate reports missing evidence until real
evidence is recorded for a release.

## Layout

```
release-evidence/
  <release>/                      e.g. 1.0.0 or 1.0.0-rc.1 (semantic version)
    scope.json                    optional: launch jurisdictions and platforms per jurisdiction
    records/*.json                sign-offs and measurements (format below), one file per record
    documents/...                 the reports the records cite (pen test, legal assessment, DR report, load results)
    security/pentest-findings.json   the external penetration test findings register (thyron.pentest-findings/1;
                                  ids, severities, dates, status only: docs/certification/penetration-testing.md)
    suites/<suite>.json, .log     automated suite results, written by the runner (--run)
    report/release-readiness.json, .md   written by the runner
```

## Which evidence each gate needs

The gates and their evidence are defined in `tools/release-gates/gates.json`:

| Gate | Evidence |
|---|---|
| G-01 Architecture and database review | Sign-off `architecture-review` (architect or engineering lead, prepared by someone else); suite `database` |
| G-02 Tenant isolation | Suites `database` (tests 01 and 20, the generated isolation suite) and `core-api-integration` (`isolation.test.ts`) |
| G-03 Security assessment | Sign-off `security-assessment` (security lead; independent assessor as preparer; report attached; no unresolved critical finding); the findings register `security/pentest-findings.json` (fails while a critical or high finding is open past its SLA; missing evidence without an independent test in the last 365 days, or for a major release without a test of its major version); suites `database`, `core-api-unit`, `core-api-integration` (`security-acceptance.test.ts`), `infra-policies` |
| G-04 Platform integration permissions | Sign-off `platform-permissions` **for every platform offered in every launch jurisdiction** (integration lead or compliance officer) |
| G-05 Editorial and approval controls | Suites `database` (tests 02, 14, 15) and `core-api-integration` (`editorial`, `publishing`) |
| G-06 Legal compliance assessment | Sign-off `legal-compliance-assessment` **for every launch jurisdiction** (legal counsel; assessment attached) |
| G-07 1,000-account load test | Measurement `load-test` (thresholds from 13 §2, §5 and NFR-PF; raw results attached) |
| G-08 Disaster recovery test | Measurement `dr-drill` (measured RTO ≤ 240 min, RPO ≤ 60 min, restore verified; report attached; run and approved by different people); suite `restore-check` |
| G-09 Customer data export | Suites `database` (test 19) and `core-api-integration` (`deployments-portability.test.ts`) |
| G-10 Production monitoring operational | Suite `monitoring-config`; sign-off `monitoring-operational` **for every launch jurisdiction** (alerts loaded, a test page acknowledged, SLO dashboards) |
| G-11 Commercial-system tests C-001 to C-011 | Suites `database` (tests 03, 19, 21), `core-api-integration`, `packages` |
| G-12 Documented passing evidence | Gates G-02, G-03, G-04, G-06, G-07 and G-08 passed |

## Evidence record format

One JSON file per record under `records/`. Templates are in
`tools/release-gates/templates/`.

```json
{
  "format": "thyron.release-evidence/1",
  "evidence": "legal-compliance-assessment",
  "release": "1.0.0",
  "scope": { "jurisdiction": "GH" },
  "outcome": "passed",
  "date": "2027-01-15",
  "reference": "LEGAL-GH-2027-003",
  "approver": { "name": "Full Name", "role": "legal_counsel" },
  "prepared_by": { "name": "Other Name", "role": "compliance_officer" },
  "measurements": {},
  "documents": [ { "path": "documents/legal-gh.pdf", "sha256": "<64 hex characters>" } ],
  "notes": "Conditions or findings accepted, if any."
}
```

| Field | Rule |
|---|---|
| `format` | `thyron.release-evidence/1` |
| `evidence` | An evidence id from `gates.json` (`architecture-review`, `security-assessment`, `platform-permissions`, `legal-compliance-assessment`, `load-test`, `dr-drill`, `monitoring-operational`) |
| `release` | The release this record is for; must equal the folder's release |
| `scope` | `{}` for release-wide evidence; `{"jurisdiction": "GH"}` or `{"jurisdictions": ["US", "GH"]}` for per-jurisdiction evidence; `{"platform": "facebook", "jurisdictions": [...]}` for platform permissions. Jurisdictions are ISO 3166-1 codes, optionally with a subdivision (`US-CA`); platforms are `global.platforms` codes |
| `outcome` | `passed` or `failed`, as signed. A failed record makes the gate fail |
| `date` | ISO date (or date-time, UTC) the approver signed or the test ran; not in the future |
| `reference` | The report, ticket or document number |
| `approver` | `name` and `role` of the person who approved it. The role must be one the evidence allows (`gates.json`, `approver_roles`). **A record without an approver is not evidence** |
| `prepared_by` | Required where the evidence needs two people (`separate_preparer`): the preparer must be a different person from the approver |
| `measurements` | Required values for measurements and some sign-offs (`gates.json`); each is checked against its threshold |
| `documents` | Files under the release folder with their SHA-256; required where `min_documents` is set. A file that is missing or changed makes the record invalid |

Roles: `product_owner`, `engineering_lead`, `architect`, `security_lead`,
`independent_assessor`, `compliance_officer`, `legal_counsel`,
`integration_lead`, `platform_on_call_lead`, `qa_lead`.

### Load-test record

The load-test tool's raw results file goes under `documents/` (with its
SHA-256), and the record copies the measured values the gate checks:
`registered_accounts`, `active_connections`, `concurrent_dashboard_users`,
`concurrent_queued_worker_tasks`, `concurrent_publishing_workers`,
`duplicate_publications`, `lost_acknowledged_jobs`,
`cross_tenant_rows_returned`, `error_rate_pct`, `p95_interactive_read_ms`,
`p95_interactive_write_ms`, `p95_async_submission_ms`,
`p95_ai_queue_latency_s`. The test must run against the release candidate
(dated on or after its commit).

## When evidence counts

- **Present**: a record (or a suite result) exists for the release and, where
  the evidence is per jurisdiction or per platform, for each one in scope.
- **Valid**: every required field is there, the approver's role is allowed,
  the preparer is a second person where required, documents match their hashes.
- **Recent**: on or after the candidate commit's date where `must_postdate_commit`
  is set (code-dependent evidence), and within `max_age_days`. Suite results
  must be for the candidate commit exactly and are re-judged from their log.
- **Passing**: outcome `passed` and every measurement within its threshold.

Evidence that is absent, invalid or stale is reported as **missing evidence**;
evidence that is valid but not passing is reported as **failed**. When several
records cover the same item, the most recent one decides.

## Signing

The report (`report/release-readiness.json` and `.md`) lists the SHA-256 of
every evidence file it relied on. Copy the report and the release folder into
the release bundle directory before `bundle build` (`packages/release-tools`),
so the bundle's signature covers the report and the evidence it names.
