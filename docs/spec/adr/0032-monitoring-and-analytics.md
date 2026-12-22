# ADR-0032: Public-information monitoring and analytics: legal authorisations with two people, drafts activated under authority, worker-only collection, retention and a fixed report catalogue (M9 part 1)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (owner decision D-20, 2026-12-22; implemented in M9 part 1) |
| Date | 2026-12-22 |
| Reconciliation item | — |
| Deciders | THYRON owner (D-20), on THYRON engineering's proposal |

## Context

Milestone M9 builds intelligence and analytics ([12](../12-roadmap.md)): public-information monitoring, analytics snapshots, reports and the intelligence modules ([19](../19-intelligence-modules.md)). Its acceptance tests are:

- F-012: an analytics report returns only the data it is permitted to return;
- I-007 to I-018, the application-level intelligence tests marked M9 in [13 §6](../13-acceptance-tests.md).

M9 is delivered in three parts:

| Part | Scope | Tests |
|---|---|---|
| 1 (this ADR) | Analytics and reports; legal authorisations; sources; collection tasks; observations and their retention; alerts | F-012, I-013, I-015, I-018 |
| 2 | Cases and access grants, findings, evidence and custody, the court export, AI summaries of observations | I-007 to I-012, I-014, I-016 |
| 3 | Incidents and the compliance operations | I-017 |

Before M9, migration 0006 had the intelligence tables and one rule on collection tasks: when a task became active, it checked the module's licence and, for individuals or `crime_intel`, an active legal authorisation covering the module and the period. Everything else was open to the application role:

- anyone could record or activate a legal authorisation, and edit its terms afterwards;
- anyone could create a collection task already active, with any query;
- the application could write observations, alerts, metrics and reports directly;
- nothing expired authorisations, ended tasks or applied retention.

Specification 19 §8 asks for a lifecycle with a second person, renewal as a new record and expiry by a scheduled job. NFR-PR-02 and threat THR-084 ask that no persuasion or voter profile of an individual can be produced (I-018).

## Decision

1. **Legal authorisations are recorded by authority, verified by a second person and never edited** (migration 0020).
   - **Recording.** It needs `legal_authorisation.record`, held by the authorisation officer. The database records the recorder from the session and always starts the authorisation as `pending`, whatever the request says. The permitted modules are the intelligence modules only.
   - **Verifying.** `pending` → `active` needs `legal_authorisation.verify` or `compliance.oversight` (the authorisation officer or the compliance officer). It is refused to the recorder, with 403 `intelligence.same_person`, and refused once `valid_until` has passed. The database records the verifier and the time.
   - **Rejecting and revoking.** `pending` or `active` → `revoked` needs a reason. A rejection by the recorder is refused too. Revocation stops every collection task relying on the authorisation at once, the drafts included.
   - **Expiry.** Only the worker's daily round sets `active` → `expired` (decision 6). Its dependent tasks are paused.
   - **No edits.** The terms (reference, basis, authority, purpose, modules, individuals, scope, period, document, volume threshold) never change, even for the database owner: a renewal is a new authorisation (19 §8 rule 3). Authorisations are never deleted.
   - **Volume threshold.** An optional `volume_threshold` gives the number of observations a day above which person-level collection raises alert ALR-09 (decision 4).
2. **Sources are registered by the workspace's administrators with their access terms.**
   - A source needs a client administrator of the workspace or the tenant owner, and states the terms under which it may be read (`access_terms`, at least five characters).
   - Its type and workspace never change. A retired source is final, and sources are never deleted.
3. **Collection tasks are drafts until activated, with a closed query vocabulary.**
   - **Creating.** A task is created as a `draft` by `case.write` (the case investigator). For the own-mention add-on it is created by the workspace's administrators, as before ([D-14](../17-decisions-log.md)). The database records the creator from the session. A task runs for at most a year.
   - **The query vocabulary is closed** (I-018). A query is an object with only `topics`, `keywords`, `languages` and `regions`, plus `subjects` (named people) only when the task targets individuals, and `term_ids` for the add-on. Each is a list of up to 100 short strings, and the query must name something to look for. Any other field, such as a voter segment, a persuasion score or a profile, is refused: 400 at the API, 422 `intelligence.query_invalid` in the database.
   - **Activating.** `draft` or `paused` → `active` needs the same authority as creating. Migration 0006's licence and authorisation checks run on every activation, now with their problem codes: 403 `commercial.module_not_enabled`, 403 `intelligence.authorisation_required` and 422 `intelligence.outside_authorisation`. A refusal is audited and announced as `intelligence.collection.refused` in a transaction of its own.
   - **Stopping.** Stopping needs a reason. A case investigator or a compliance officer may stop a task.
   - **No edits.** A task's purpose, query, period and authorisation never change, and tasks are never deleted. Only the worker pauses tasks, stops them on revocation and ends them when their period is over.
4. **Observations are written only by the worker, inside an active task.**
   - `intelligence.record_observation()` is granted to `thyron_worker` only. It refuses a task that is not active or is outside its period, a module no longer licensed, an authorisation no longer active, a source of another workspace or not active, an observation from the future and a content hash that is not a SHA-256.
   - Content stays in object storage. The row keeps its reference, hash, language, summary and credibility.
   - Observations of a person-level task are always marked as personal data.
   - **Retention.** `retention_until` comes from the tenant's retention policy for `observations` in force today, or 90 days by default.
   - **ALR-09** (I-015). When a person-level task under an authorisation with a volume threshold passes the threshold in a day, the function raises a `high` alert with rule code `ALR-09`, naming the authorisation. It raises at most one such alert per task per day.
5. **Alerts are raised only by the worker and triaged by the monitoring roles.**
   - People cannot insert alerts. `intelligence.raise_alert()` (for the worker's rules and AI agents' proposals) and ALR-09 are the only sources.
   - Triage is open to the analyst, the case investigator and the incident coordinator in the workspace. The database records who triaged and when.
   - An alert goes from open to acknowledged or escalated, then to dismissed or closed, and never back. Dismissing needs a note, and an alert is assigned only to a member of its workspace.
   - An alert's finding (severity, title, module, source) never changes, and alerts are never deleted.
6. **The worker's daily round: expiry, the end of tasks and retention** (I-013).
   - `intelligence.run_maintenance()` runs only in a session of the worker's own login with no tenant context. It works across tenants through policies that apply only in that session.
   - It expires authorisations past `valid_until`, which pauses their tasks, and ends tasks past `ends_at`.
   - It deletes observations past `retention_until`, or anonymises them when the tenant's policy says so or evidence refers to them. An anonymised observation keeps no content, summary, language or personal-data flag.
   - It keeps every observation covered by an unreleased legal hold. A hold's scope names observation ids, a collection task or a workspace.
   - It returns what it did, and the worker announces `intelligence.authorisation.expired` and `intelligence.collection.stopped` for each authorisation expired and each task ended.
   - The worker's cross-tenant queues of migration 0019 now require the same kind of session.
7. **Analytics are aggregates of the workspace's own data, from a fixed catalogue** (F-012).
   - **The catalogue.** There are three report types: `communications_summary`, `publishing_activity` and `monitoring_summary`. There is no voter, persuasion or person report (I-018). A report covers at most 366 days.
   - **Asking.** A report is asked for with `analytics.read` (the analyst) and the `analytics` module, with an `Idempotency-Key`. The database records the requester. Reports are never changed by people and never deleted.
   - **Building.** `analytics.build_report()` runs in the report's own workspace and is granted to the worker only. It builds the report from counts:
     - publications, by platform and by day; jobs by status; takedowns;
     - content items by status; decisions, corrections and withdrawals; AI drafts;
     - observations by module, language and source type; alerts by severity and status; active tasks.

     A report holds no content text, no observation, no subject and no person.
   - **Metrics.** `analytics.record_metric()` is granted to the worker only. It accepts `impressions`, `engagements`, `followers` and `reach`, by account, content item or platform only, never by person.
   - **Reading.** Overview, account and content metrics are null, never zero, when no platform reported them.
8. **The API.**
   - `AnalyticsController`:
     - read the overview;
     - list the account metrics, and read one account's;
     - list the content metrics;
     - list the reports, read one with its data, and ask for one (202).
     - A `custom` period is reported through a report.
   - `IntelligenceController`:
     - record, list and read legal authorisations; verify or reject one; revoke one (new operation `revocation`);
     - register, list and update sources (new operations);
     - create, list and read collection tasks; activate and stop one;
     - list and triage alerts.
   - Problem codes about the request itself (`intelligence.outside_authorisation`, `intelligence.query_invalid`, `intelligence.period_too_long`, `analytics.period_invalid`) map to 422.
   - Events:
     - `intelligence.authorisation.activated`, `.revoked` (proposed) and `.expired`;
     - `intelligence.collection.started`, `.stopped` and `.refused` (proposed);
     - `intelligence.alert.raised`;
     - `analytics.report.ready` and `.failed` (proposed).
9. **The worker** (`MonitoringRunner`) runs on the workers' `thyron_worker` login.
   - It builds requested reports when woken by a request and on a timer (`MONITORING_INTERVAL_MS`, `MONITORING_RUN_ON_REQUEST`).
   - It runs the daily round every `MONITORING_MAINTENANCE_INTERVAL_MS` (default one hour, so expiry and retention land within the 24 hours I-013 allows).
   - It records what collectors find through `ingest()`, announcing ALR-09.

## Consequences

- **Authority is enforced below the API.** A defect in the API cannot activate collection without a verified, covering authorisation. It cannot ask for a profile, write an observation or alert, or keep personal data past retention.
- **No profiles can be asked for.** The vocabulary closes I-018 by construction. Adding a query field or a report type is a migration and a decision, not a configuration change.
- **No collectors yet.** Part 1 builds the path collectors write through, but no collectors. Feeds for news sites, official platform APIs and licensed sources are added per source, each under its access terms.
- **No platform metrics yet.** Metrics retrieval from the platforms waits for each platform's analytics permissions (an M5 prerequisite). Until then, impressions and engagements are null.
- **Expiry warnings are not built yet.** The 30-day and 7-day warnings before expiry (19 §8 rule 4) are not built yet. They follow with notifications.
- **Reports are not stored as files yet.** Reports are kept as data in the database. `storage_ref` and `download_url` stay null until exports are stored.

## Alternatives considered

- **Free-form queries checked by a policy service.** Rejected: a policy that reads free text can be argued with. A closed vocabulary cannot be.
- **Retention by partitioning and dropping old partitions.** Deferred: dropping a partition cannot honour a legal hold on part of it. The row-by-row round can, and a partitioned table can still be swept the same way.
- **Report queries written in the API.** Rejected: building in the database keeps the aggregate-only rule in one place, under the same row-level security as everything else.

## References

- [`0020_monitoring_analytics.sql`](../../../database/migrations/0020_monitoring_analytics.sql), [`16_monitoring_analytics.sql`](../../../database/tests/16_monitoring_analytics.sql)
- [`analytics.controller.ts`](../../../services/core-api/src/analytics/analytics.controller.ts), [`intelligence.controller.ts`](../../../services/core-api/src/intelligence/intelligence.controller.ts), [`monitoring.runner.ts`](../../../services/core-api/src/intelligence/monitoring.runner.ts)
- [`monitoring.test.ts` (integration)](../../../services/core-api/test/integration/monitoring.test.ts), [`monitoring.test.ts` (unit)](../../../services/core-api/test/unit/monitoring.test.ts)
- [19 §2, §5, §8](../19-intelligence-modules.md), [ADR-0031](0031-publishing-engine.md)
