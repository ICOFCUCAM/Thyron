# ADR-0037: Launch readiness per jurisdiction: release gates decided by evidence, monitoring for many countries, a pilot kit for any country, and a legal pack for counsel (M12)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (owner decision D-26, 2026-12-22; implemented in M12) |
| Date | 2026-12-22 |
| Reconciliation item | R-03, R-04 |
| Deciders | THYRON owner (D-26), on THYRON engineering's proposal |

## Context

Milestone M12 ([12](../12-roadmap.md)) is the first commercial deployment. Its first market is the US. The owner has decided that THYRON is a global platform (D-25), so nothing built for M12 may assume one country. The milestone needs four things:
- release gates ([13 §9](../13-acceptance-tests.md));
- production monitoring ([23](../23-operations.md));
- a pilot ([11 §14.4](../11-commercial-architecture.md#144-institutional-pilots));
- a legal assessment.

The work was built in parallel on three branches and merged after review. Every suite passes on the merged code.

## Decision

1. **A release is ready only when evidence says so, for each target jurisdiction** (`tools/release-gates/`, `release-evidence/`).
   - **Gates map to evidence.** Each gate of 13 §9 maps in `gates.json` to automated suites, signed sign-offs and measurements. A release is evaluated for the jurisdictions and platforms it goes to.
   - **Suite results must be current.** A result must be for the exact release candidate, newer than its commit, and pass when its log is read again.
   - **Sign-offs and measurements are records.** Each names who approved it and in which role, a separate preparer where required, its documents with their hashes, and its measured values.
   - **Missing or invalid evidence is "missing evidence", never "passed".** Evidence that is valid but fails counts as "failed".
   - **The readiness report goes into the signed release bundle** (ADR-0035).
   - **Gates that change because THYRON is global:**
     - the legal gate needs one signed assessment per launch jurisdiction;
     - platform permissions are verified per platform and per country;
     - monitoring is signed off per jurisdiction.
   - Today the automated gates pass: isolation, editorial controls, data export and the commercial tests. Every other gate reports missing evidence.
2. **Monitoring is written once and labelled per deployment and country** (`infra/monitoring/`, `docs/runbooks/`).
   - **What it contains:**
     - availability objectives with multi-window burn-rate alerts;
     - latency objectives taken from the NFRs;
     - publishing, queue, lease and outbox alerts;
     - integrity alerts for the audit chain, custody, backups and the restore check;
     - residency alerts that compare observed data and AI locations with the registered ones;
     - licence alerts: grace period, approaching end, grace ending;
     - overdue exports.
   - **Labels.** Every series carries the deployment, region and mode, and the national environment where it concerns one country's work. Times are in UTC.
   - **Every alert has a runbook.** There is also a launch-day checklist and a rollback runbook. Migrations are forward-only.
   - **A checker enforces the structure,** and that no aggregation drops a deployment or country label. Rule syntax is checked in CI with the vendors' tools.
3. **A pilot is provisioned in any country from data, through the platform's own API** (`tools/pilot/`, `docs/pilot/`).
   - **Country files.** A national configuration file describes the country; a pilot file describes the customer. No country, currency, region, language or time zone is written into the tool's code, and a test checks this.
   - **Worked examples.** The US is the first market; Ghana is the second example.
   - **Rules are drafts.** Every legal rule is a draft that needs counsel's review. Approval is never done by the tool: a second super administrator records it.
   - **Safe to repeat.** Running the tool again changes nothing. A dry run only reads. Where a person must act, it stops and says why.
   - **Contracts take the country's currency** (migration 0027). There is no fixed default, and a country with no currency can't contract.
   - **One API route was added:** licence terms (`GET`/`PUT /global/licences/{id}/terms`).
4. **Counsel receives a factual pack, not engineering's legal opinion** (`docs/legal-review/`).
   - **A shared core for every country:** the data inventory, processing activities, cross-border questions, the controls evidence index, and open decisions.
   - **A template per jurisdiction,** with the US as the first instance.
   - **No legal conclusions.** Every fact cites the file it comes from.
   - **Counsel's sign-off** is the evidence record for the legal gate.

## Consequences

- **Launching in a new country is a data and evidence exercise, not a code change:** a national configuration, a legal assessment, platform verifications and a monitoring sign-off.
- **No metric is emitted yet.** The platform emits traces, logs, health probes and deployment heartbeats. `infra/monitoring/METRICS.md` lists 38 metrics still to be emitted, and their exporters, before the monitoring gate can pass.
- **Components some alerts depend on are not built:**
  - the outbox relay, also an open fault in ADR-0036;
  - a dead-letter stream;
  - a daily audit-chain verification job;
  - gateway residency metrics;
  - a backup monitor;
  - the notification receiver.
- **Gaps the legal pack found between the specification and the code** are listed in `docs/legal-review/`. The main ones:
  - retention periods are enforced only for observations;
  - election rules are stored but not evaluated;
  - there is no sanctions or end-use screening.
- **Decisions for the owner:**
  - pilots shorter than the 12-month minimum licence;
  - a second backup location for a country with one cloud region;
  - the renewal-alert lead time (90 days proposed);
  - whether "down-migrations tested for every release" (23 §2) stands, given that migrations are forward-only;
  - the literal ALR-01 alert versus burn-rate alerting;
  - R-03 (pricing), O-15, O-16 and O-10 (the first pilot customer).

## Alternatives considered

- **A checklist ticked by hand.** Rejected: a ticked box is not evidence, and nothing would stop stale or self-approved records.
- **A separate build for each country.** Rejected: one image and one tool serve every country; the country lives in data and runtime configuration.
- **Writing the legal rules as machine checks now.** Rejected: rules are stored as drafts for counsel. Only the data-protection and intelligence-law approvals act as gates in the platform today.

## References

- [`tools/release-gates/README.md`](../../../tools/release-gates/README.md), [`release-evidence/README.md`](../../../release-evidence/README.md), [`.github/workflows/release-gates.yml`](../../../.github/workflows/release-gates.yml)
- [`infra/monitoring/README.md`](../../../infra/monitoring/README.md), [`infra/monitoring/METRICS.md`](../../../infra/monitoring/METRICS.md), [`docs/runbooks/README.md`](../../runbooks/README.md)
- [`tools/pilot/README.md`](../../../tools/pilot/README.md), [`docs/pilot/README.md`](../../pilot/README.md), [`us-pilot.test.ts`](../../../services/core-api/test/integration/us-pilot.test.ts), [`0027_contract_currency_from_country.sql`](../../../database/migrations/0027_contract_currency_from_country.sql)
- [`docs/legal-review/README.md`](../../legal-review/README.md)
- [13 §9](../13-acceptance-tests.md), [23](../23-operations.md), [11 §14.4](../11-commercial-architecture.md#144-institutional-pilots), [ADR-0035](0035-hybrid-infrastructure-and-sovereign-delivery.md), [ADR-0036](0036-security-and-scale-validation.md)
