# ADR-0034: Incidents and compliance operations: commanders with authority, a log the database writes, review before closure, and compliance records by the compliance officer (M9 part 3)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (owner decision D-22, 2026-12-22; implemented in M9 part 3) |
| Date | 2026-12-22 |
| Reconciliation item | — |
| Deciders | THYRON owner (D-22), on THYRON engineering's proposal |

## Context

Part 3 of milestone M9 ([ADR-0032](0032-monitoring-and-analytics.md)) builds incident management ([19 §7](../19-intelligence-modules.md)) and the compliance operations: the audit log, compliance cases, data subject requests, legal holds and retention policies ([08 §7](../08-security.md), [22 §4–§5](../22-data-governance.md)). Its acceptance test is I-017; it also delivers NFR-PR-03 (data subject requests on time).

Before part 3, migrations 0006, 0007 and 0008 had these rules:

- incident actions are append-only;
- a SEV1 or SEV2 incident needs a review date before it is closed;
- a data subject request is due within 30 days unless its status is `extended`;
- the audit log is hash-chained, append-only and read only by the `thyron_auditor` database role.

Everything else was open to the application role:

- anyone could declare an incident with anyone as commander, change it in any way, back out of `closed`, and write any action, including `declared` or `closed`, as any actor;
- the application could not read the audit log at all, so the auditor had no way in through the API;
- anyone could open, change or delete compliance cases, holds and retention policies, and back-date a retention policy;
- a request marked `extended` had no limit and no reason, and leaving `extended` broke its own deadline rule;
- a legal hold's scope was free JSON that the retention round and evidence disposal might not recognise.

## Decision

1. **Incidents are declared by authority, with a commander who holds it** (migration 0022, I-017).
   - **Declaring.** It needs `incident.declare` (the incident coordinator) and the `incident` module for the workspace.
     - The database records the declarer, starts the incident `declared` and sets the acknowledgement target from the severity: SEV1 15 minutes, SEV2 1 hour, SEV3 4 hours, SEV4 1 day (19 §7.1).
     - The commander must hold incident authority in the workspace (422 `intelligence.commander_invalid`).
     - An incident is linked only to a case of its workspace that the declarer may read (need to know, ADR-0033).
   - **The integrity-failure incident** of ADR-0033 is still declared by the database, commanded by the case lead.
   - **Who changes it.** Only the commander or a coordinator. Every change gives its reason. The number, workspace, category, case and declaration never change.
   - **The lifecycle.**
     - declared → responding, stabilised or resolved;
     - responding ↔ stabilised;
     - either → resolved;
     - resolved → closed, or back to responding (reopened);
     - closed is final.

     Leaving `declared` records the acknowledgement. Resolving records the time; reopening clears it.
   - **Review before closure.**
     - The post-incident review date is set once the incident is resolved, never before the resolution.
     - For a SEV1 it falls within 5 business days of the resolution, for a SEV2 within 10 (19 §7.1); otherwise 422 `intelligence.review_invalid`.
     - A SEV1 or SEV2 is closed only with one (422 `intelligence.review_required`).
     - The database records who closed the incident and when.
   - **Incidents are never deleted.** The worker does not declare or change incidents.
2. **The database writes the incident log.**
   - **What the database writes.** The declaration and every change to severity, commander, status, title or review date are logged by the database, in the same transaction, with the reason given:
     - `declared`, `severity_changed`, `assigned`;
     - `status_changed`, `resolved`, `reopened`, `closed`;
     - `note` for the title or the review date.
   - **What people log.** They log only `containment`, `communication`, `escalation`, `decision` and `note`, as themselves, while the incident is not closed.
   - **Who logs.** The commander or a coordinator (or anyone holding `incident.respond`).
   - **No forgery.** The platform's entries can be written only from inside the incident's own change. Setting the log's flag from the application does not let it write them.
   - **Append-only.** The log is never changed or deleted.
3. **The audit log is read and verified through functions that check `audit.read`.**
   - `compliance.read_audit_events` returns the caller's tenant's own chain, in sequence order, filtered by time, action (or a prefix ending in `.*`), object, or actor. It is open only to holders of `audit.read` (the auditor and the compliance officer).
   - `compliance.verify_tenant_audit_chain` verifies the chain end to end and against its head.
   - The application role still cannot select audit rows directly.
   - Reading the log is itself audited (`compliance.audit.queried`).
   - A broken chain is reported with its first bad row and announced as `compliance.audit_chain.broken` for THYRON operations (SEV2, NFR-SE-07).
4. **Compliance cases are opened and changed by the compliance officer.**
   - It needs `compliance.case`.
   - The owner is a compliance officer of the tenant (422 `compliance.owner_invalid`), and a due date is in the future.
   - The database records who opened and who closed the case.
   - Type, subject and opening never change. A case is closed with its outcome, and closure is final.
   - A `dsr` case closes only once its request is completed or refused (409 `compliance.dsr_open`).
   - Cases are never deleted.
5. **Data subject requests follow the timeline of 22 §5** (NFR-PR-03).
   - **Logging.** A request is logged by the compliance officer on a new `dsr` case, one request per case.
     - It is received now or in the past.
     - It is due within 30 days, or earlier for a shorter statutory period (422 `compliance.dsr_invalid`).
     - It always starts `received` and unverified.
   - **The lifecycle.**
     - received → verifying → in progress → completed;
     - refusable at any step;
     - verifying or in progress → extended, then back to in progress or to an end.
   - **Identity first.** Work starts only once the subject's identity is verified (409 `compliance.identity_unverified`). The verification is recorded once, with who verified it and when, and is never undone.
   - **Extension.** A request is extended once, with a reason, to a later date at most 90 days after receipt (422 `compliance.extension_invalid`). The due date moves only by that extension. The 30-day rule of migration 0007 now holds in every status, unless the request was extended.
   - **Ending.** A completed request records its response, a refused one its reason (422 `compliance.response_required`). Both are final, and the database records who ended the request.
   - **Overdue.** The API marks a request as overdue when it is past due and still open, and lists the overdue ones.
6. **Legal holds have a checked scope, and are released once, with a reason.**
   - **The scope** names only what the retention round (ADR-0032) and evidence disposal (ADR-0033) read: `observation_ids`, `evidence_ids`, a `collection_task_id`, a `case_id` or a `workspace_id`. Everything it names must exist in the hold's tenant, even what the compliance officer cannot read, such as a case (422 `compliance.hold_scope_invalid`).
   - **Placing and releasing.** Both need `compliance.hold`. The database records the person placing it from the session.
   - **Release** gives its reason and is final (409 `compliance.hold_released`). The database records who released it.
   - **No edits.** A hold is never otherwise changed or deleted.
7. **Retention policies are approved by the compliance officer and never changed.**
   - A policy needs `compliance.retention`, and the approver is the caller.
   - It covers one of the classes of data of 22 §4, and runs for at most 100 years.
   - It takes effect today or later, never retroactively (422 `compliance.retention_invalid`).
   - A policy is never changed, even by the database owner: a later policy supersedes it.
   - The API marks the policy in force for each class. The worker's round applies `observations` today (ADR-0032).
8. **The API.**
   - `IncidentsController` (under `/intelligence`):
     - declare, list (by status and severity) and read incidents, with their acknowledgement and review overdue flags;
     - change an incident;
     - log an action, and read the log.
     - Case investigators are admitted to the change and log routes, because an integrity incident is commanded by the case lead. The database decides who may act.
   - `ComplianceController` (under `/compliance`), at tenant level:
     - query and verify the audit log; list the policy decisions;
     - open, list, read and change compliance cases;
     - log, list (overdue too), read and change data subject requests;
     - place, list and release legal holds;
     - approve and list retention policies.
   - New operations in the contract: `getComplianceCase`, `getDataSubjectRequest`, `updateDataSubjectRequest`, `listLegalHolds`, `approveRetentionPolicy` and `listRetentionPolicies`. The schema `AuditChainVerification` replaces the evidence chain's schema for the audit chain.
   - Problem codes about the request itself map to 422; codes about the record's state (`intelligence.incident_closed`, `compliance.case_closed`, `.dsr_open`, `.dsr_final`, `.hold_released`, `.identity_unverified`) map to 409.
   - Events:
     - `incident.declared`, `incident.severity.changed` and `incident.closed`;
     - `compliance.case.opened` and `.closed`;
     - `compliance.dsr.received`;
     - `compliance.legal_hold.placed` and `.released`;
     - `compliance.audit_chain.broken`.

## Consequences

- **The incident record can be trusted.** A defect in the API cannot:
  - put someone without authority in command;
  - close a serious incident without a review;
  - reopen a closed one;
  - write or alter the platform's entries in the log.
- **The auditor works through the API without a database role of their own.** The functions keep the reading within the tenant's chain and record every query.
- **Deadlines are the database's.** No status, extension or edit lets a data subject request run past 30 days unextended, or 90 days extended.
- **Holds are always effective.** A hold that the retention round or evidence disposal would not recognise is refused when it is placed, not discovered when data is deleted.
- **What is not built yet:**
  - the search across systems by subject identifiers (22 §5 step 3);
  - the erasure and export jobs that fulfil a request (step 5);
  - notifications of acknowledgement and review deadlines;
  - AI situation summaries and timelines from the log (19 §7);
  - the tenant's full data export on exit (C-010);
  - retention rounds for the classes other than `observations`;
  - incident and compliance screens.

## Alternatives considered

- **The API writes the incident log.** Rejected: the log would then be only as trustworthy as the API. In the database, a change and its entry cannot be separated.
- **A session with the `thyron_auditor` role for audit reads.** Rejected for now: it needs a second database login and its own pool. The functions give the same isolation with one login, and audit the reading.
- **Business days with public holidays.** Deferred: holidays depend on the national calendar, which the national configuration (ADR-0026) does not yet hold. Weekends are skipped now. Ignoring holidays can only bring a review deadline earlier than the rule's, never later.

## References

- [`0022_incidents_compliance.sql`](../../../database/migrations/0022_incidents_compliance.sql), [`18_incidents_compliance.sql`](../../../database/tests/18_incidents_compliance.sql)
- [`incidents.controller.ts`](../../../services/core-api/src/intelligence/incidents.controller.ts), [`compliance.controller.ts`](../../../services/core-api/src/compliance/compliance.controller.ts)
- [`incidents-compliance.test.ts` (integration)](../../../services/core-api/test/integration/incidents-compliance.test.ts)
- [19 §7](../19-intelligence-modules.md), [22 §4–§5](../22-data-governance.md), [08 §7](../08-security.md), [ADR-0032](0032-monitoring-and-analytics.md), [ADR-0033](0033-cases-evidence-and-court-export.md)
