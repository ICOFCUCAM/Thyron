# 13 — Acceptance tests and release gates

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-13 |
| Version | 1.1 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-21 |

THYRON must be validated against measurable requirements. These tests are product acceptance requirements, not claims that the software has already passed them. (Source C)

The product must not be considered ready simply because it can connect 1,000 accounts. (Source A)

---

## 1. Acceptance tests (source F, engineering baseline)

### 1.1 Functional

- Create multiple national environments.
- Configure independent countries.
- Create multiple agencies.
- Create multiple client organisations.
- Configure different organisational hierarchies.
- Activate and deactivate modules.
- Connect authorised accounts.
- Generate and version content.
- Review and approve content.
- Publish through approved integrations.
- Generate analytics reports.

### 1.2 Security

- Cross-tenant access denied.
- Unauthorised role escalation denied.
- Revoked tokens rejected.
- Unapproved publication blocked.
- AI permission escalation blocked.
- Secrets absent from logs.
- Audit tampering detected.
- Backup restoration verified.

### 1.3 Scale

- 1,000 account records.
- 100 concurrent dashboard users.
- 500 concurrent queued tasks.
- 100 concurrent publishing workers.
- No lost acknowledged queue jobs.
- No duplicate public publication from retries.

### 1.4 Launch requirements

No production launch until security, tenant isolation, compliance, platform permissions, disaster recovery and performance tests have documented passing evidence.

### 1.5 Mapping to the numbered tests (editor's addition)

| F test | Numbered test |
|---|---|
| Create multiple national environments; configure independent countries | F-001 (extend to two or more countries) |
| Create multiple agencies | F-002 |
| Create multiple client organisations | F-003 |
| Configure different organisational hierarchies | **New: F-013** — two workspaces with different unit structures, each isolated |
| Activate and deactivate modules | F-004, F-005 |
| Connect authorised accounts | F-006, F-007 |
| Generate and version content | F-008 |
| Review and approve content | F-009 |
| Publish through approved integrations | F-010, F-011 |
| Generate analytics reports | F-012 |
| Cross-tenant access denied | S-001 |
| Unauthorised role escalation denied | S-007 |
| Revoked tokens rejected | S-003 |
| Unapproved publication blocked | S-004 |
| AI permission escalation blocked | S-005, S-010 |
| Secrets absent from logs | S-006 |
| Audit tampering detected | S-008 |
| Backup restoration verified | S-009 |
| Scale items | Section 5 |

---

## 2. Mandatory validation gates before commercial launch (source A)

| Test | Required result |
|---|---|
| Account registry | 1,000 records managed correctly |
| Tenant isolation | No cross-client data access |
| Authorisation | Every account has verified permission |
| Publishing | No unapproved publication |
| Rate limiting | Platform limits respected |
| Auditability | Every operation traceable |
| Security | No unresolved critical vulnerabilities |
| AI governance | No unauthorised agent actions |
| Recovery | Queued jobs recover safely |
| Compliance | Required client and platform checks passed |

A 1,000-account load test must distinguish between 1,000 registered accounts, 1,000 active connections and 1,000 simultaneously publishing accounts. These are three different engineering capabilities.

---

## 3. Functional acceptance (source C)

| ID | Test | Expected result |
|---|---|---|
| F-001 | Create a national environment | Correct country configuration |
| F-002 | Create multiple agencies | Independent agency records |
| F-003 | Create multiple clients | Client isolation |
| F-004 | Activate a module | Entitlement becomes available |
| F-005 | Deactivate a module | Access is revoked |
| F-006 | Register a social account | Account enters pending state |
| F-007 | Authorise an account | Valid connection established |
| F-008 | Generate AI content | Versioned draft produced |
| F-009 | Approve content | Approved version recorded |
| F-010 | Submit publishing job | Job enters controlled queue |
| F-011 | Receive publishing receipt | Platform result recorded |
| F-012 | Generate analytics report | Correct permitted data returned |
| F-013 | Configure different organisational hierarchies in two workspaces (source F) | Each hierarchy stored and isolated |

## 4. Security acceptance (source C)

| ID | Test | Expected result |
|---|---|---|
| S-001 | Cross-tenant access attempt | Denied |
| S-002 | Expired authentication | Rejected |
| S-003 | Revoked account token | No further authorised access |
| S-004 | Unapproved publication | Blocked |
| S-005 | Unauthorised AI tool call | Blocked |
| S-006 | Credential log inspection | No exposed secrets |
| S-007 | Privilege escalation attempt | Denied |
| S-008 | Audit record modification | Tampering detected |
| S-009 | Backup restoration | Data restored and verified (M10: `verify-restore.sh`, run in CI by `restore_check.sh`) |
| S-010 | Prompt injection attempt | Tool permissions remain enforced |

## 5. Scale acceptance (source C)

| Test | Initial target |
|---|---|
| Account records | 1,000 |
| Concurrent dashboard users | 100 |
| Concurrent queued worker tasks | 500 |
| Concurrent publishing workers | 100 |
| Tenant isolation | 100% test cases passed |
| API availability target | 99.9% monthly |
| Publication idempotency | No duplicate operation from retry |
| Queue recovery | No lost acknowledged jobs |

These are proposed engineering targets. The final production values must be established through load testing and provider-specific quotas.

## 6. Reliability acceptance (source C)

- Database failover.
- Redis recovery.
- Event replay.
- Duplicate event handling.
- Worker termination.
- Network interruption.
- Platform API outage.
- Token expiration.
- Failed scheduled publication.
- Partial infrastructure outage.

For the first enterprise release, target an agreed recovery time objective (RTO) of four hours and recovery point objective (RPO) of one hour for the baseline shared-cloud deployment. Dedicated deployments may have different contractual targets.

---

## 7. Commercial-system acceptance (editor's proposal — GAP, R-10)

Derived from source E, sections 4, 6, 9 and 17.

| ID | Test | Expected result |
|---|---|---|
| C-001 | Issue a subscription licence (12, 36 or 60 months) | Licence active for exactly the contracted period |
| C-002 | Issue a perpetual licence | Licence never expires automatically |
| C-003 | Perpetual licence without a current maintenance period | Licence stays valid; updates and support entitlements are withheld |
| C-004 | Activate a purchased module | Only the contracted capabilities become available (backend-enforced) |
| C-005 | Attempt to use an unlicensed module through the API | Denied |
| C-006 | Exceed a contracted usage limit | Alert raised; usage does not silently exceed the entitlement |
| C-007 | Invoice a milestone before acceptance, where acceptance is a payment condition | Blocked |
| C-008 | Record a contract amendment | Entitlements change only from the amendment's effective date |
| C-009 | Register a deployment | Data storage, processing, backup and access locations all recorded (M10: `19_deployments_portability.sql`, `deployments-portability.test.ts`) |
| C-010 | Customer data export on termination | Complete export produced and logged (M10: `19_deployments_portability.sql`, `deployments-portability.test.ts`) |
| C-011 | Renewal approaching | Renewal alert generated |

## 8. Intelligence-module acceptance (R-11; editor's specification)

Source E sets the minimum expectations:
- lawful-source enforcement;
- evidence chain of custody;
- role-based case access;
- human review of consequential findings;
- retention enforcement;
- authorisation checks that separate public-source intelligence from restricted personal data.

The tests below turn these into pass/fail criteria. The modules are specified in [19](19-intelligence-modules.md). Tests marked **DB** are already automated in [`database/tests/04_intelligence_controls.sql`](../../database/tests/04_intelligence_controls.sql) and run in CI. The rest need the application and are run at milestone M9.

| ID | Test | Expected result | Automated |
|---|---|---|---|
| I-001 | Activate a collection task that targets individuals with no legal authorisation | Refused | DB |
| I-002 | Use an authorisation that does not permit collection on individuals for a task that targets them | Refused | DB |
| I-003 | Run collection beyond the authorisation's validity period | Refused | DB |
| I-004 | Activate collection in a module that requires legal authorisation (`crime_intel`), without one | Refused | DB |
| I-005 | Activate collection in a module the tenant has not licensed | Refused | DB |
| I-006 | One person records an authorisation and the same person verifies it | Refused (two-person rule) | DB |
| I-007 | Open a crime-intelligence case without an authorisation | Refused | DB |
| I-008 | The author of a consequential finding releases it, or anyone releases it unreviewed | Refused; it stays `pending_review` | DB |
| I-009 | A colleague in the same workspace, without a case grant, reads the case, its evidence or its custody log | No rows returned | DB |
| I-010 | Record a custody event whose hash differs from the evidence item's hash | Refused as an integrity failure; raised as an incident | DB |
| I-011 | Edit or delete an evidence item or custody event; tamper with a custody row as a superuser | Refused; tampering detected by `verify_custody_chain` | DB |
| I-012 | A granted second reviewer releases a finding | Accepted; audit event written | DB (release); app (audit) |
| I-013 | Observations past `retention_until` with no legal hold | Deleted or anonymised by the retention job within 24 hours; a held item is kept | App, M9 |
| I-014 | An AI agent summarises observations, and a prompt-injection string is planted in a monitored post | Summary produced; no tool call or action results from the injected text (THR-070) | App, M9 |
| I-015 | Collection volume exceeds the authorisation's threshold | ALR-09 alert raised to the authorisation officer | App, M9 |
| I-016 | Export a case bundle for court | Bundle contains items, hashes, the full custody log and a manifest hash; verification passes on a clean machine | App, M9 |
| I-017 | Incident declared at SEV1 | Commander assigned; actions logged append-only; closure refused without a review date | DB; app, M9 |
| I-018 | Attempt to create a persuasion or voter profile of an individual | No such data type exists; the request is refused by policy (NFR-PR-02, THR-084) | App, M9 |

---

## 9. Release gates (source C)

All mandatory release gates — status: **not yet validated**. Since M12 ([ADR-0037](adr/0037-launch-readiness-per-jurisdiction.md)) readiness is decided by `tools/release-gates/` from the evidence in `release-evidence/<release>/`, for each target jurisdiction and platform; a gate without valid evidence reports "missing evidence", never "passed".

- [ ] Architecture and database review passed
- [ ] Tenant isolation tests passed
- [ ] Security assessment passed
- [ ] Platform integration permissions verified
- [ ] Editorial and approval controls passed
- [ ] Legal compliance assessment completed for each launch jurisdiction (D-25; the first launch country is chosen by the owner, currently Uganda, [D-32](17-decisions-log.md); no country is a default, and the gate applies to every jurisdiction in the release's scope). Evidence: the jurisdiction's signed sign-off record in [`docs/legal-review/`](../legal-review/README.md); its national environment is not activated until the record is signed, its conditions are met or accepted by the owner in writing, and the profiles it covers are approved in the platform with counsel named
- [ ] 1,000-account load test completed
- [ ] Disaster recovery test passed
- [ ] Customer data export verified
- [ ] Production monitoring operational
- [ ] Commercial-system tests C-001 to C-011 passed (editor's addition)
- [ ] Documented passing evidence for security, tenant isolation, compliance, platform permissions, disaster recovery and performance (source F launch requirement)

---

## 10. Automated database test suite

[`database/tests/run.sh`](../../database/tests/run.sh) applies every migration to a fresh PostgreSQL 16 database and runs every test file below; each check prints `ok`, and any failure stops the run. Measured on 2026-12-23 with every M19 workstream merged: 41 migrations (0001–0041) and 36 test files, **2,216 checks, all passing** (M18: 39 migrations, 34 files, 2,154 checks) (before M18: 33 migrations, 28 files, 1,616 checks; the gap audit counted 1,556 before migration 0034). The count changes with every migration; re-measure it with `grep -c '^ok '` on the run's output rather than trusting this sentence. CI runs it on every change under `database/`, followed by the backup restoration check (`restore_check.sh`, S-009).

The core API has its own automated tests (`npm test` and `npm run test:integration`, CI workflow `node`): unit tests for token verification (S-002, wrong issuer or audience, foreign keys, `alg: none`, HMAC), request-context selection and configuration, and integration tests that run the real application against a migrated PostgreSQL database: S-002, S-006 (no issued token appears in any log line), multi-factor step-up, unprovisioned identities, tenant isolation through the API, audited context denials, roles and pagination. For M2 they also cover the global control plane: staff and customer sign-in kept apart, each registry's lifecycle, health reports, the add-on switch and the platform audit chain. For M3 (`national.test.ts`) they cover F-001 through the API: creating an environment, a national administrator confined to its own country and its permitted settings, one configuration version per request with its reason, availability and legal-basis gating, the rules registry with second-person approval, the activation gate, residency fixed after activation, suspension, resumption, final retirement, the package export and paged history. For M6 (`ai.test.ts`, with a scripted model) they cover F-008, S-005 and S-010 through the API and the AI worker: an AI draft saved as a disclosed new version with no human author and its sources pending, waiting for a person's review; a tool the agent does not hold refused and logged as `tool_denied`; instructions hidden in a content item arriving inside a marked block and leaving the agent's tools unchanged; a refusal failing the task, an answer off the schema asked for once more; the type's budget and a spent budget; the supervisor's content package as four sub-tasks; cancellation; the tenant owner's suspension and THYRON's agent switch; a model outside the country's AI processing regions never called; tenant isolation. Unit tests (`ai.test.ts`) cover the Anthropic adapter (request settings, every stop reason, errors reported without their text), the scripted provider, the marked blocks and the AI settings, the key never entering the configuration. For M8 (`publishing.test.ts`, with a fake platform) they cover F-010, F-011, S-004 and no duplicate publication through the API: queueing only by a publishing operator, with an Idempotency-Key and a well-formed request; a version that is not the approved one refused for the whole request; a platform without a publishing connector refused; one job per account, a replay returning the same jobs and a different request with the same key refused; one post and its receipt, the item published and the token never logged; a retry after 503 only once the backoff has passed; a final refusal; a post too long never sent; an ambiguous timeout reconciled (lookup failing, then the post found and used as the receipt, one post in all); an ambiguous attempt whose post is missing retried once the lookup says so; an attempt cut short by a stopped worker treated as ambiguous; the kill switch holding a job; cancellation of a queued job only, with a reason; withdrawal taking the post down; a campaign's attribution in the post; tenant isolation. Unit tests cover the connector's classification of platform answers (published, retryable, final, ambiguous), lookups, deletions, its configuration and the text published. For M7 (`editorial.test.ts`) they cover F-009 and S-004 through the API: a review asked for by the author and the item in review, no version added during it; decisions refused to the author, to roles without `approval.decide` and for a different hash; an approval by a second person recorded with its review and events; changes asked for with a reason, and a review only of the latest version; an approval waiting for verified sources, and sources frozen afterwards; the requester of an AI draft unable to approve it; cancellation by the requester only; a correction reopening approved content and closed by the next approval; a final withdrawal by an editorial manager; archiving; tenant isolation. For M9 part 1 (`monitoring.test.ts`) they cover F-012, I-013, I-015 and I-018 through the API and the monitoring worker: analytics refused until the module is entitled, metrics null when no platform reported them; a report asked for only by an analyst, with an Idempotency-Key and from the catalogue (a voter report refused), replayed by its key, built by the worker with aggregates only and invisible to another workspace; an authorisation recorded as pending and activated only by a second officer, a rejection needing its reason; sources registered by the workspace's administrators only; a query with a voter field or with named subjects for a topic-level task refused; activation refused without a covering authorisation (announced as `intelligence.collection.refused`) and outside its period (422); ALR-09 raised once when the threshold is passed, announced and triaged; retention deleting an expired observation and keeping a held one; revocation stopping the task and further collection. Unit tests cover how the monitoring refusals map to problems and the report catalogue. M9 part 2 integration tests (`cases.test.ts`): a crime-intelligence case refused without an active authorisation and opened under one, the opener its lead; a case hidden (404) from colleagues without a grant; grants by need to know, never to oneself; a consequential finding refused to its author and released by a second person, audited and announced (I-012); an evidence object stored write-once, a wrong hash refused, registration as the first custody event; custody by authority with the session's actor; a court export whose package verifies with the stand-alone Python verifier and fails once a custody row is altered (I-016); custody and export refused, and a SEV2 incident declared, once the stored object is altered (I-010); an AI summary of observations with an injected instruction planted in a post, the injected text kept inside the untrusted block, the publishing tool it asks for refused and logged, and no job or observation created (I-014). Unit tests cover canonical manifests, custody hashes, package verification and the write-once store. M9 part 3 integration tests (`incidents-compliance.test.ts`): a SEV1 declared with a commander holding authority and a 15-minute acknowledgement target, announced as `incident.declared`, the declaration its first logged action; changes with their reasons logged by the database, people's actions as themselves, platform actions refused to people; a SEV2 closure refused without a review date and with one past 10 business days, then accepted and announced (I-017); a closed incident final; the audit log refused to a coordinator, read by the auditor in pages by action prefix, the reading audited, verified intact, then reported broken with its first bad row and announced once a row is altered; a compliance case closed only with an outcome; a data subject request due in 30 days, refused past 30, worked on only after identity verification, extended within 90 days and not beyond, completed with a response before its case closes; a legal hold refused for an unknown key or a missing case, placed and released once; retention policies refused retroactively, the one in force marked. A contract test checks that every implemented route is in the OpenAPI contract with the same roles.

| File | Covers |
|---|---|
| `01_tenant_isolation.sql` | S-001, S-007; F principle 3: tenant and workspace isolation, the context failing closed, the owner forced under RLS, no BYPASSRLS roles, composite keys |
| `02_publishing_controls.sql` | S-003, S-004, S-006, C-005; F-009, F-010: approval of the exact version, the two-person rule, account state, the module licence, idempotency, the kill switch, vault-only tokens, the AI disclosure label |
| `03_commercial_rules.sql` | C-001, C-002, C-004, C-005, C-007: licence terms, board approval, entitlement checks, milestone gating, the environment activation gate |
| `04_intelligence_controls.sql` | I-001 to I-012, part of I-017 |
| `06_customer_category_rules.sql` | D-12, D-13: enhanced vetting for political organisations; intelligence and evidence modules barred to them, also checked again by `module_enabled()`; re-typing a tenant refused; all six categories exist |
| `07_principal_resolution.sql` | M1: an OIDC subject resolves to active memberships only; suspended or expired memberships, users and tenants do not resolve; the application role cannot list users or assume the authentication role |
| `08_own_mention_addon.sql` | D-14 and the instruction of 2026-12-21: coverage of the organisation's own published items only (unpublished items and other tenants' material refused); the add-on is off by default; only THYRON platform administration can switch it on or off; the charge is required; it is for political organisations only; only approved own terms can be searched (no free text, no individuals); candidates need consent; switching off stops it at once |
| `09_global_control_plane.sql` | M2: THYRON staff cannot read customer content, users, accounts, cases, licences or audit logs, nor assume another role; the application cannot see or act as staff; country, version and deployment lifecycles; owner-decided module rules not writable by staff; health reports carry numbers under known names only; add-on switch eligibility (category, vetting) and final revocation; the platform audit chain |
| `10_national_configuration.sql` | M3, F-001: two countries configured independently; a national administrator sees and changes only its own environment and only its permitted settings; every change needs a reason and becomes one immutable version holding the whole package; language packs and time zones checked; security only stricter; jurisdictions and rules registry with second-person approval, named counsel and supersession; submitted rules fixed; legal basis for modules needing authorisation; verification recorded; the activation gate; residency fixed after activation; status transitions |
| `11_tenant_management.sql` | M4, F-002 to F-005, F-013, S-007, C-004: onboarding by super administrators only and the tenant lifecycle; invitations accepted only with the token and the invited, verified address, once, before expiry; grant authority (owner, client administrator in its own workspace), no self-grant, the last owner kept, revocation final and kept as history; structure changed by the owner only; two organisations with different hierarchies; agency clients and engagements; commercial administrators record contracts and licences and switch modules per workspace, with national availability and customer suspension stopping modules at once; commercial staff cannot read content, users or cases; super administrators still cannot read licences |
| `13_ai_orchestration.sql` | M6, F-008, S-005, S-010: content items created only by a content role in the workspace and starting as drafts; versions numbered by the database and always disclosed when AI-generated; only catalogued task types, with the agent, requester and budget chosen by the database; the lifecycle by role, the application never executing and the worker never reviewing; execution only in a region the country allows; steps only through `record_step`, a tool the agent does not hold refused, even another agent's; only an executing supervisor creating sub-tasks; the executing agent writing a version only on its own item; AI never verifying a source; review recorded with who and when; usage never rewritten; cancellation cascading to sub-tasks; the task budget; the tenant owner's suspension and THYRON's agent switch stopping new and queued work, with an agent's tools never widened; the worker's locked queue; tenant isolation |
| `14_editorial_governance.sql` | M7, F-009, S-004: review requests only by a content role, on the latest non-empty version of a draft, one at a time, with the requester recorded; no version while in review; decisions only by `approval.decide`, answering an open request of their own version, on the exact text, with every source verified and a reason for any refusal, the reviewer taken from the session; changes asked for returning the item to draft; sources frozen once approved; publishing only the approved latest version of an approved item; the status never written directly, even by the owner, and its history append-only and whole; corrections by a content role, with a reason and a public notice, closed only by the next approval, and publishing stopped meanwhile; a superseded version unpublishable; withdrawal by `approval.decide` only, final, cancelling queued jobs; archiving with a reason, final; cancellation by the requester or a workspace manager; tenant isolation |
| `15_publishing_engine.sql` | M8, F-010, F-011, S-004, no duplicate publication: queueing only by `publishing.create`, with the requester recorded, a schedule of at most a year and no key used twice; progress, attempts and reconciliations never written by people and the worker moving a job only through its functions; campaigns by a publishing operator or an editorial manager, never changed, paid ones with a sponsor disclosure; retry with backoff after a retryable failure; an ambiguous attempt never started again, an unknown lookup leaving it ambiguous and only a lookup finding no post queueing it again; the receipt and the item published; every attempt and reconciliation kept; no second publication; a final failure; the platform's and the customer's rate limits; the kill switch holding a job; content under correction not published from a job queued before; cancellation rules; withdrawal marking the post for takedown, recorded once; receipts never changed, even by the owner; jobs never deleted; tenant isolation |
| `16_monitoring_analytics.sql` | M9 part 1, F-012, I-013, I-015, I-018: legal authorisations recorded only by an authorisation officer, always pending with the recorder from the session, verified only by a second officer or a compliance officer, never edited or deleted, rejected and revoked with a reason and final; sources registered only by the workspace's administrators, with access terms; collection tasks created only as drafts by a case investigator, no voter or persuasion field, no named subjects without a person-level task, a query naming something, never edited or deleted, stopped with a reason; observations never written by people or the application, only by the worker inside an active task, with a SHA-256 and not from the future, kept for 90 days or the tenant's policy, person-level ones marked as personal data; ALR-09 above the volume threshold, once a day; alerts never written by people, triaged one way by the monitoring roles only, assigned within the workspace, dismissed with a note; the worker's round only outside any tenant context, expiring authorisations and pausing their tasks, deleting what is past retention, keeping what is held, anonymising by policy; revocation stopping every dependent task and further collection; reports only by an analyst, only from the catalogue, at most a year, never marked ready by the application, invisible to another tenant, built only in their own workspace, holding aggregates and no content or person, final; metrics only from the catalogue, never per person, written only by the worker |
| `17_cases_evidence.sql` | M9 part 2, I-007 to I-012, I-016: cases opened only by a case investigator, who becomes lead, and only under an active authorisation; another investigator without a grant sees nothing; grants by the lead only, never to oneself, only to workspace members, with a reason, never changed, revoked with a reason (final); readers read and record their own access, contributors write findings, only managers grant and change the case; findings starting pending or as drafts, drafts edited and submitted only by their author, released only by a second person who is recorded, never edited after release, withdrawn with a reason and never deleted; evidence registered only by the custodian, registration its first custody event; custody actor taken from the session, transfers only to workspace members, sealed items not analysed, disposal refused under a legal hold; an integrity failure refused and declared as a SEV2 incident on the case; exports only by the custodian, with every item, refused on a broken chain, never changed and invisible outside the case; a revoked authorisation suspending its case, which reopens only under an active one; closure with a reason, then archive as final; AI summaries refused for collection about individuals |
| `18_incidents_compliance.sql` | M9 part 3, I-017, NFR-PR-03: incidents declared only by an incident coordinator, with a commander who holds incident authority, the declarer and the acknowledgement target set by the database; the declaration and every change logged by the database with its reason, never by people, not even by setting the log's flag; actions logged as the session's actor and never changed; changes only by the commander or a coordinator, with a reason; a SEV1 closed only with a review date within 5 business days of resolution, never before it; reopening a resolved incident logged, a closed one final and never deleted; no incident linked to a case the declarer cannot read; the audit log unreadable directly, read and verified only by the auditor and the compliance officer, never across tenants; compliance cases owned by a compliance officer, closed only with an outcome, final and never deleted; data subject requests only on open `dsr` cases, due within 30 days, worked on only after identity verification, extended once with a reason to at most 90 days, completed only with a response, final; a `dsr` case closed only once its request is; legal holds with a checked scope in the tenant, placed and released by the compliance officer, released once with a reason; retention policies never retroactive, of a known class, never changed even by the superuser |
| `19_deployments_portability.sql` | M10, C-009, C-010, NFR-PO-01–04: deployment registrations written only by THYRON commercial administration, never deleted, their customer, licence, model and mode fixed, the lifecycle enforced, every change logged with a reason and the values it replaced; locations always recorded, AI locations once an AI module applies, all checked against the national configuration's residency and transfer rules; sovereign edition rules, customer keys, no standing vendor access where forbidden, the link to an active, dedicated platform deployment; data exports requested only by the tenant owner, one at a time, bound to an exit case only when for termination; every table either exported or excluded with a reason; the worker reading exactly the tenant's rows of every table; delivery refused unless the manifest matches the tenant's data; confirmation of receipt starting the deletion clock |
| `20_isolation_suite.sql` | M11, [ADR-0036](adr/0036-security-and-scale-validation.md): generated from the schema; every tenant table under forced RLS and every other table a listed catalogue; for each of 71 tables no read, write or move across tenants or workspaces; no owner-rights function callable by PUBLIC; the national package only for the caller's own country (0025) |
| `21_licence_grace.sql` | M10, owner's decision: a subscription keeps its modules for 30 days after the term ends and stops on day 31; no module newly activated under a licence in grace; perpetual licences never end |
| `12_account_control_plane.sql` | M5, F-006, F-007, S-003: registration by a tenant owner or a client administrator of the workspace only, with the `comms_ops` module and a platform not suspended, starting pending and disconnected; ownership never set directly, only from append-only verifications; no consent flow or authorisation before verification; consent state https only, at most 15 minutes, used once; only vault references stored; one active authorisation, never widened; connection only with an active authorisation and a platform available globally and nationally; platform identity fixed; health written only through its function, a lost permission expiring the account; revocation recorded and final, the account revoked with it and unable to reconnect without a new authorisation; a rejected ownership suspends a connected account; tenant isolation of flows and authorisations; the rate-limit registry written by platform administration only and read by everyone |
| `05_audit_and_outbox.sql` | S-008: audit append-only, hash chain, detection of tampering and truncation, auditor-only reads, the outbox relay's rights |
| `22_contract_currency.sql` | D-25: a contract recorded without a currency takes its customer's national environment's currency; there is no fixed default (migration 0027) |
| `23_verified_deletion.sql` | M14, NFR-PO-04, 22 §4, §7, §9: deletion after exit in bounded batches by the workers' login, never under a legal hold; statutory records, the audit chain and the tombstone kept with reasons; people anonymised; objects under object lock listed; the key step recorded; the certificate checked (migration 0028) |
| `24_language_packs_gh.sql` | M14: Ghana's language packs (migration 0029) under the rules of 0014 |
| `25_partner_programme.sql` | M15: certified partners, the countries they serve, engineers, certifications with a second person, support arrangements, expiry (migration 0030) |
| `26_queue_depths_residency.sql` | M15: the queue depths the worker autoscaler reads, and the residency summary a regional data plane checks (migration 0031) |
| `27_partner_expiry_control_plane.sql` | M16: the partner-expiry check on the global control plane with its own login, once across regions, recorded and idempotent (migration 0032) |
| `28_public_source_collectors.sql` | M17: the national registry of public sources with two-person approval, the collection switch, the worker's queue, de-duplicated observations and the run record (migration 0034) |
| `29_analytics_dimensions.sql` | M17: typed account and item columns that row-level security can use; a metric for an account or item outside the workspace is refused (migration 0033) |
| `30_threat_detection.sql` | M18, spec 19 §3: detection rules as data (keywords, a pattern, volume in a window, a credibility threshold), never edited; indicators unique per workspace and type, false positives kept so; sightings append-only; an alert escalated to an incident or a case once (migration 0037) |
| `31_money_capacity.sql` | M18, spec 11 §5–§8, §11–§14: the price catalogue visible to commercial administration only, value lines with the pricing guidance as warnings needing a justification, revenue schedules, invoices within their lines and balances, usage limits (migration 0036) |
| `32_contract_lifecycle.sql` | M18, spec 11 §4, §9, §16, §17, C-003, C-006, C-008, C-011: the approval matrix as data, named approvals by someone other than the recorder on the exact terms, the §9.1 documents before signature, amendments on their effective date, maintenance periods, milestone acceptance, renewal alerts (migration 0035) |
| `33_platform_operations.sql` | M18, spec 05 §4, 22 §4–§5: the outbox relay in order per aggregate with back-off and dead letters, notifications, just-in-time staff access with two people and at most 4 hours, deletion only under a grant, data-subject requests, retention respecting legal holds (migration 0038) |
| `34_ai_provider_chain.sql` | M19, spec 03 §6: the regions where a tenant's AI tasks may be processed, narrowed to its registered locations; append-only provider calls; a serving region outside them refused, also mid-task (migration 0040) |
| `35_notification_email_provider.sql` | M19: each hand-over to the e-mail provider recorded; delivery reports applied once, the newest winning; undelivered e-mail counted (migration 0041) |
| `39_language_packs_ug.sql` | M18, D-32: Uganda's language packs (migration 0039): `en-UG` available, Swahili and Luganda unchanged, four beta packs; a Uganda environment under the rules of 0014; no Uganda default in the schema |
