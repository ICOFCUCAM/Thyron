# 19 — Intelligence and operations modules

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-19 |
| Version | 1.0 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-21 |
| Resolves | Reconciliation R-11 (intelligence capabilities had no technical specification); GAP in [05 §5](05-technical-architecture.md#5-intelligence-capabilities-required-by-source-e-gap-r-11) and [13 §8](13-acceptance-tests.md#8-intelligence-module-acceptance-r-11-editors-specification) |
| Implemented by | [`database/migrations/0006_intelligence.sql`](../../database/migrations/0006_intelligence.sql), row-level security in [`0008_rls_grants.sql`](../../database/migrations/0008_rls_grants.sql) |
| Verified by | [`database/tests/04_intelligence_controls.sql`](../../database/tests/04_intelligence_controls.sql) |

---

## 1. Purpose, scope and provenance

This document specifies the six THYRON intelligence and operations modules that source E sells and that no earlier source described technically:

| Code | Module | Category | Legal authorisation required by default |
|---|---|---|---|
| `psi` | Public Source Intelligence | intelligence | No (yes for any task that targets individuals) |
| `threat_detection` | Digital Threat Detection | intelligence | No (yes for any task that targets individuals) |
| `crime_intel` | Digital Crime Intelligence Support | intelligence | **Yes, always** |
| `media_monitoring` | Media and Information Monitoring | intelligence | No (yes for any task that targets individuals) |
| `evidence` | Digital Evidence Management | operations | Inherits from the case it belongs to |
| `incident` | Incident Management and Coordination | operations | No |

The codes, names and categories are those of the unified module catalogue ([02 §9.4](02-platform-architecture.md#94-unified-module-catalogue-proposal--gap-reconciliation-r-05)) as seeded in `global.service_modules`.

**Provenance.** The binding requirements come from source E ([11 §15](11-commercial-architecture.md#15-compliance-trust-and-responsible-operations), quoted in [09 §4](09-governance-compliance.md#4-compliance-trust-and-responsible-operations-source-e)). They are: lawful public-source monitoring; documented source provenance; defensible evidence preservation; role-based case access; human review of consequential findings; data minimisation; defined retention periods; independent auditability; lawful access authorisation; transparent incident reporting; customer-controlled data governance. E also prohibits covert political influence operations, fabricated identities, artificial public engagement and unlawful mass surveillance. Source F places the work in the Intelligence and Operations Plane ([02 §1.4](02-platform-architecture.md#14-intelligence-and-operations-plane-source-f)) and in the `intelligence` service and schema. The prohibited agent actions come from sources A and F ([03 §4](03-ai-agent-system.md#4-prohibited-agent-actions-sources-a-f)).

Everything else in this document (workflows, states, data objects, scales, metrics and test IDs) is the **editor's proposal**, marked ◆ where it is not already implemented in the migrations. Where a rule is implemented in the database it is marked **[DB]** and cited.

### 1.1 Design rules common to all six modules

| # | Rule | Source | Enforcement |
|---|---|---|---|
| G-1 | Every intelligence record belongs to one tenant and one workspace. It is invisible outside them. | F, C | **[DB]** forced RLS on every table ([06 §5](06-database-schema.md#5-tenant-isolation)) |
| G-2 | A module works only when the tenant (or workspace) holds an active licence entitlement for it. | E §6 | **[DB]** `security.module_enabled()` called by the collection-task trigger |
| G-3 | Collection that targets individuals needs an **active legal authorisation** that covers the module, permits individuals and spans the collection period. | E §15 | **[DB]** CHECK plus `intelligence.check_collection_task()` |
| G-4 | `crime_intel` always needs an authorisation, whatever the target. | E §15 ("enforce applicable legal authorisation requirements") | **[DB]** `requires_legal_authorisation = true`; `cases` CHECK for `crime_intelligence` |
| G-5 | One person records an authorisation; a different person verifies it. | Editor ◆ (two-person rule extended from editorial approval) | **[DB]** CHECK `verified_by <> recorded_by` |
| G-6 | Case material is need-to-know: only the case lead and people with an unexpired, unrevoked grant can see it. Membership of the workspace is not enough. | E §15 ("role-based case access") | **[DB]** restrictive policies `case_need_to_know` |
| G-7 | A consequential finding is released only after review by a second person. | E §15 ("human review of consequential findings") | **[DB]** CHECK on `intelligence.findings` |
| G-8 | Evidence is immutable after intake, and every handling of it is appended to a hash-chained custody log. | E §15 ("defensible evidence preservation") | **[DB]** `forbid_change` trigger; `chain_custody_event()`; `verify_custody_chain()` |
| G-9 | Every observation carries a retention date; retention is enforced automatically. | E §15 ("defined retention periods"); [22](22-data-governance.md) | **[DB]** `observations.retention_until NOT NULL`, set from the tenant's retention policy; the worker's round deletes or anonymises expired observations unless a legal hold covers them (migration 0020, [ADR-0032](adr/0032-monitoring-and-analytics.md); I-013) |
| G-10 | AI may suggest, summarise, cluster and draft. It may not open cases, release findings, verify authorisations, take custody actions or contact anyone. | A, F ([03 §5](03-ai-agent-system.md#5-separation-of-recommendation-and-action-sources-c-f)) | Agent tool allow-lists in `global.ai_agents`; API permission checks ◆ |
| G-11 | Every create, read of restricted material, change and export is written to the audit log. | E §15 ("independent auditability"); F | **[DB]** `compliance.audit_events` hash chain; API middleware ◆ |
| G-12 | No individual-level profiling of voters or of the general public for persuasion. | A, E; NFR-PR-02 | No such entities exist in the data model; abuse detection ([§9](#9-prohibited-uses-and-abuse-prevention)) |

### 1.2 Roles used by these modules

Roles are seeded in `identity.roles` ([08 §4](08-security.md#4-identity-and-access-management-source-c)).

| Role | Scope | Used for |
|---|---|---|
| `analyst` | workspace | Reads monitoring dashboards and aggregate outputs |
| `case_investigator` | workspace | Opens cases (becomes lead), writes findings, requests collection |
| `evidence_custodian` | workspace | Registers evidence, records custody events, seals and exports |
| `incident_coordinator` | workspace | Declares and commands incidents |
| `authorisation_officer` | tenant | Records and verifies legal authorisations |
| `compliance_officer` | tenant | Oversight: reviews authorisations, purposes, volumes; reads audit |
| `auditor` | tenant | Read-only audit access (`thyron_auditor` database role) |
| `client_admin` | workspace | Configures sources and workspace settings; cannot see case material without a grant |

---

### 1.3 Availability by customer category (owner decision D-13)

Political organisations cannot license `psi`, `threat_detection`, `crime_intel`, `media_monitoring` or `evidence`, and must pass enhanced vetting before activation. The database enforces this (migration 0009; `database/tests/06_customer_category_rules.sql`). The `incident` module remains available to them for crisis communications.

**Own-mention monitoring add-on (D-14).** THYRON platform administration can switch on a separate module, `own_mention_monitoring`, for an individual political organisation. It is off by default and is charged in addition to the licence. It can be switched on before or during deployment and switched off at any time; switching it off stops it at once. It is not a reduced form of `media_monitoring`: it can search **only** the organisation's own approved terms:
- its name;
- its official accounts;
- its slogans and campaign names;
- the names of candidates who have given recorded consent;
- **its own published communications** (owner instruction, 2026-12-21): an `own_publication` term names one of the organisation's own published content items (a press release, statement or announcement), so the organisation can monitor how its own communications are covered. The item must belong to the same workspace and be published; unpublished items and other organisations' material are refused (migration 0012).

A second person approves each term. The database refuses:
- free-text queries;
- queries about other individuals;
- unapproved terms.

See migrations 0011 and 0012, `database/tests/08_own_mention_addon.sql`, and the contract operations `setOwnMentionMonitoring` and `addOwnMentionTerm`. Availability for the other customer categories follows each tenant's licence and the national service availability.

## 2. Module: Public Source Intelligence (`psi`)

**Purpose.** Lawful monitoring and analysis of information that is publicly available, so that an institution understands the public information environment that concerns its mandate: issues, narratives, public concerns and emerging risks.

**Users.** Analysts, communications and policy staff, leadership (reports).

**Inputs and sources.** `intelligence.sources` of types `public_web`, `news_media`, `official_platform_api`, `public_social_post`, `licensed_feed`, `partner_feed`. Each source records its `access_terms` (the licence or terms under which it may be used) and an admiralty reliability grade ([§10](#10-source-reliability-and-information-credibility)).

**Workflow.**

1. A workspace administrator registers each source with its access terms; sources whose terms do not permit the intended use are not registered ◆.
2. An analyst creates a `collection_task` with a written `purpose`, a `query_definition` (topics, keywords, languages, regions) and an end date. Topic- and narrative-level tasks have `targets_individuals = false`.
3. On activation the database checks the module licence (G-2) and, if the task targets individuals, the legal authorisation (G-3).
4. Collectors fetch through official APIs or licensed feeds only, and write `observations` with a content hash, language, credibility and retention date. Since M17 the public-information collectors do this for sources linked to an approved entry of the national registry of public sources ([§2.1](#21-public-information-collectors-m17)).
5. The Monitoring agent clusters observations into topics and narratives and proposes `alerts`; analysts acknowledge, escalate or dismiss them.
6. Aggregate results feed `analytics.snapshots` (topic volume, sentiment, reach by region) and scheduled reports.
7. The task ends on its end date; observations are deleted or anonymised at `retention_until`.

**Data objects.** `intelligence.sources`, `intelligence.collection_tasks`, `intelligence.observations`, `intelligence.alerts`, `analytics.snapshots`, `analytics.reports`.

**Controls.** G-1 to G-3, G-9 to G-12. Personal data in observations is flagged (`contains_personal_data`) and minimised: dashboards show aggregates by default, and drilling into an individual item is audited ◆.

**AI assistance and limits.** The Research, Verification and Monitoring agents may summarise, translate, cluster and score observations. Every AI-generated summary is labelled as such and links to the underlying observations. AI may not create collection tasks or widen their scope.

**Outputs.** Topic and narrative dashboards; daily or weekly briefings; alerts; exportable reports with source citations.

**Metrics ◆.** Observation freshness (NFR-PF-12); share of observations with a reliability grade; alert precision (share not dismissed as false positive); time from observation to alert.

### 2.1 Public-information collectors (M17)

Implemented in M17 (migration 0034, `services/core-api/src/intelligence/collectors/`). Operations: [collector operations guide](../intelligence/collector-operations.md).

**National registry of public sources** (`national.public_sources`). Each national environment keeps its own list of the public sources that may be collected. An entry records the publisher, the source and collector types, the endpoint and the hosts the collector may reach for it, the **legal basis**, the **terms-of-use reference** and whether the terms permit automated collection, when they were reviewed, the language, the admiralty reliability and credibility baseline ([§10](#10-source-reliability-and-information-credibility)), the minimum interval between runs, the maximum requests per hour and an optional size limit. No entry exists by default and no source, platform or country is built in: sources are data.

- A national administrator (or a THYRON super administrator) drafts an entry; a THYRON super administrator who is not its author approves it. An entry whose terms do not permit automated collection is never approved (`national.terms_forbid_collection`).
- Once reviewed, an entry is never edited (`national.immutable`), and its limits can only become stricter (`national.limits_relaxed`); a moved source is a new entry. Suspension and withdrawal take a reason; withdrawal is final.
- Suspending or withdrawing an entry turns collection off at once on every workspace source linked to it, in every tenant of the environment.
- Customers see the approved entries of their own environment (`GET /intelligence/public-sources`); staff manage them under `/national/environments/{environmentId}/public-sources`. Every change is audited in the platform chain and announced (`national.public_source.*`).

**Collection switch.** A workspace source (`intelligence.sources`) is registered with collection off. A workspace administrator links it to an approved registry entry of the same type in the tenant's environment and turns collection on (`PUT /intelligence/sources/{sourceId}/collector`, with a reason; audited, `intelligence.source.collection_enabled` / `_disabled`). The link never changes once made. A paused or retired source stops collecting.

**Scheduling.** A source is collected only while it is switched on, its entry approved, its tenant and environment active, and its workspace has an active, in-period collection task (other than own-mention monitoring) of an entitled module. The worker claims due sources (`intelligence.claim_due_sources`) and moves each one's next run on by the entry's interval before fetching, so two workers never collect the same source. A failure doubles the interval (at most 7 days) until a run succeeds.

**Collector types.** Each behind one interface (`Collector`):

| Type | Reads | Rules |
|---|---|---|
| `feed` | RSS 2.0, RSS 1.0 (RDF) and Atom feeds | robots.txt honoured; document types and entities refused; conditional requests (ETag, Last-Modified) |
| `web_page` | One official page per entry: its title, language, publication time and main text | robots.txt honoured; a page whose `robots` meta forbids archiving is not collected; no crawling, no links followed |
| `platform_api` | A platform's public API through an adapter (`PlatformPublicApi`) | Only adapters the deployment configures; none exists for a real platform until its registration is agreed. A simulated adapter serves development and tests |

**Egress.** The collector reaches only hosts on the deployment's allow-list (`COLLECTOR_EGRESS_ALLOWED_HOSTS`, no default) **and** the entry's own hosts, over https on the standard port; every redirect is checked again (at most `COLLECTOR_MAX_REDIRECTS`), names are resolved once and the connection pinned to the checked address, and private, loopback, link-local and other reserved addresses are refused. Responses must be of the type the collector reads, uncompressed and within the size limit (the entry's, capped by `COLLECTOR_MAX_BYTES`); one deadline covers the whole exchange. The collector identifies itself as `thyron-collector/…` and keeps to the entry's hourly request limit. robots.txt is read once a day per origin under RFC 9309: a missing file (4xx) allows all, an unreachable one (5xx, network) refuses the run.

**What is kept.** Each item is normalised into a canonical document (`thyron.collected/1`) and stored in the evidence store (purpose `collected`, write-once, its own retention `COLLECTED_CONTENT_RETENTION_DAYS`). It becomes an observation of every active task it matches (topics, keywords, subjects as whole words; languages), with the entry's credibility, a summary of at most 300 characters with e-mail addresses and phone numbers redacted, and `contains_personal_data` set when it holds an e-mail address, a phone number or comes from a person's account. The same item is recorded once per task (deduplication by content hash). Collected text is data: it is never executed or followed as an instruction (I-014). Person-level tasks remain under §8, and the threshold alert ALR-09 is raised as for any observation.

**Records and alerts.** Each run is kept in `intelligence.collection_runs` (append-only: outcome, reason code, HTTP status, bytes, requests, items seen, new, duplicate, unmatched, alerts) and audited in the tenant's chain (`intelligence.collection.run`); refusals and failures are announced (`intelligence.collector.refused`, `.failed`). Metrics `thyron_collector_*` carry the collector type and national environment only. Alerts THY-MON-34 (collector failing) and THY-MON-35 (collection refused) ([23 §3.2](23-operations.md)).

**Not yet decided** (owner): which sources come first in each environment; which platforms, under which registrations; the production allow-list and retention; whether the registry travels with the national configuration package.

---

## 3. Module: Digital Threat Detection (`threat_detection`)

**Purpose.** Detect digital threats directed at the institution, its staff, its services and the public it serves: disinformation narratives, impersonation of the institution or its officials, coordinated inauthentic behaviour against it, phishing domains and malicious links, and threats of violence against staff or facilities.

**Users.** Security and communications teams, incident coordinators.

**Inputs.** Observations from `psi` or `media_monitoring` tasks; the institution's own official account inventory (to detect impersonation); partner and licensed threat feeds.

**Workflow.**

1. Rules and the Monitoring agent evaluate observations and maintain `threat_indicators` (`indicator_type`, `value`, `confidence` 0–100, first and last seen).
2. An indicator that crosses its tenant-configured threshold raises an `alert` with a severity (`info` to `critical`) and `generated_by` (`rule`, `ai_agent` or `analyst`).
3. An analyst triages the alert: acknowledge, dismiss as false positive (the indicator becomes `false_positive`), or escalate.
4. Escalation opens an `incident` ([§7](#7-module-incident-management-and-coordination-incident)) and, where investigation is needed, a `case`.
5. Responses (platform reporting of impersonation, correction notices, staff protection) are recorded as incident actions; public communications go through the normal approval gate of `comms_ops`.

**Data objects.** `intelligence.threat_indicators`, `intelligence.alerts`, `intelligence.observations`, `intelligence.incidents`.

**Controls.** G-1, G-2, G-10, G-11. Indicators about individuals (for example a person issuing threats) are only kept under a case with a legal authorisation (G-3, G-6). Indicator values are unique per workspace and type, so repeat sightings update one record instead of building a profile.

**AI assistance and limits.** AI scores and explains indicators and drafts triage notes. It cannot dismiss or escalate an alert, and it never takes counter-action on a platform (no reporting, blocking or replying by an agent).

**Outputs.** Threat board, alert queue, indicator export (STIX 2.1 ◆) for partners under the tenant's sharing rules.

**Metrics ◆.** Mean time to acknowledge by severity; false-positive rate; impersonations taken down; indicators shared.

### 3.1 Minimum threat detection (M18)

Implemented in M18 (migration 0037, `services/core-api/src/intelligence/threat.controller.ts`, client portal `/intelligence/threats` and `/intelligence/alerts`).

- **Rules are data** (`intelligence.threat_rules`): a code, the indicator type, whole-word keywords (any case) or one case-insensitive regular expression, an optional credibility threshold, the number of sightings within a window that raises an alert, the confidence and the alert's severity. An analyst or the workspace's administrators draft a rule (an invalid pattern is refused, `intelligence.rule_invalid`), activate it and retire it with a reason; a rule is never edited. None exists by default.
- **Evaluation.** The monitoring worker evaluates the workspace's active rules against every new observation of a topic-level task, in the same transaction (`intelligence.evaluate_threat_rules`); person-level tasks are not evaluated (G-3). A match upserts one indicator per workspace, type and value, records a sighting (`intelligence.indicator_sightings`, append-only; retention removes the observation, not the sighting), and raises an alert (`generated_by` `rule`, the rule's code and severity) when the sightings in the window reach the threshold and no alert for the indicator is open or was raised within the window. A false positive is never sighted again.
- **Triage.** Dismissing an alert as a false positive (`PATCH /intelligence/alerts/:id` with `false_positive`) marks its indicator. Escalation (`POST /intelligence/alerts/:id/escalation`) declares an incident (incident coordinators) and/or opens a case (case investigators) in one transaction, and records both links on the alert once.
- **Indicators.** Analysts and incident coordinators add indicators by hand (origin `analyst`) and change their status or confidence; each status change needs a reason. `GET /intelligence/threat-indicators/stix?tlp=` exports the active observable indicators (domains, URLs, IP addresses) as a STIX 2.1 bundle under the TLP marking chosen; text indicators are not exported; the export is audited. Whether and with whom to share is the customer's decision (open question 3).
- **Observations** are read in aggregate by everyone who oversees collection (`GET /intelligence/observations/summary`, auditors included); the list withholds the summary of an item holding personal data, and reading one item in full is audited (`intelligence.observation.read`).

### 3.2 Live intelligence, search and enrichment (M21)

Implemented in M21 workstream A (migrations 0042–0044; `services/core-api/src/intelligence/live.ts`, `search.controller.ts`, `enrichment.ts`, `enrichment.runner.ts`, `enrichment.controller.ts`, `alerting.controller.ts`; client portal `/search`, `/intelligence/narratives`, `/intelligence/watchlists`, `/intelligence/on-call`, `/intelligence/settings`). Every new table has forced row-level security by tenant and workspace (database tests 36 and 37).

**Live updates.**

- `GET /api/v1/intelligence/stream` is an authenticated server-sent event stream (`text/event-stream`), opened with the bearer token and the workspace header like any other call, so it passes through the same proxy. It works across replicas: a database trigger writes `intelligence.live.changed` to the outbox in the same transaction as the change to an alert, observation, incident (or its log) or case; the outbox relay hands it to one replica, which records it once (`intelligence.live_changes`) and wakes every replica (`NOTIFY thyron_live`, with a poll as fallback).
- Each event carries `seq` (the event id), `kind`, `change` (`created`, `updated`, `action_logged`) and the object's `id`; never content. Before it is sent, each change is checked against the object's own table in the reader's context, exactly as the list endpoints are: tenant, workspace, the reader's roles for that kind, and need-to-know for cases. The screen then reads the record through its ordinary endpoint.
- The stream resumes from `?after=` or `Last-Event-ID`, sends a keep-alive comment every `LIVE_HEARTBEAT_MS` and ends after `LIVE_MAX_SECONDS`; the client reconnects with exponential back-off and jitter (1 s doubling to 30 s), renews the sign-in once on 401, and gives up quietly on 403/404.
- The portal keeps one stream per tab. The alerts list, the dashboard's tiles and an open incident's timeline follow it, settle bursts before reading again, say what changed in a polite live region, and have a pause control (`aria-pressed`): while paused nothing moves; changes are counted and applied on resume.

**Search.**

- `GET /api/v1/search?q=&kinds=&lang=&from=&to=&limit=` searches alerts, observations, incidents, cases, content and sources with PostgreSQL full-text search (`intelligence.search_documents`, kept by triggers). A document is built in the text-search configuration of its record's language, or else of the national environment's language; a query in the reader's chosen language (`lang`) or else the environment's. No language is assumed: where PostgreSQL has no configuration for a language, `simple` is used. Every document also carries its words unstemmed, so a query still matches across languages.
- Only the kinds the caller's roles may list are searched; each hit is read again from its own table under forced row-level security before it is returned. Observations holding personal data, and anonymised ones, are never indexed.
- Saved searches (`/saved-searches`) are a person's own. An analyst or case investigator may give one a severity; each new observation it matches then raises an alert (`SAV-01`) that names the saved search, never its owner.
- The command palette (`packages/ui` `CommandPalette`, the `records` provider of `AppShell`) shows up to eight records from the second character typed, debounced, the stale request cancelled.
- The lists the dashboards use take `from` (inclusive) and `to` (exclusive), as a UTC date or an RFC 3339 time with an offset: alerts by `created_at`, observations and their summary by `observed_at`, incidents by `declared_at`, cases by `opened_at`.

**Enrichment of observations** (the enrichment worker, every `ENRICHMENT_INTERVAL_MS`, in each tenant's own context).

- **Entities.** People, organisations and places, through the AI gateway where the deployment has a provider in a region the country allows and `ENRICHMENT_AI_EXTRACTION` is on, by deterministic rules otherwise or when the AI call fails. An AI proposal is kept only if its value appears in the text. Items with personal data are never sent to AI. A person is always flagged as personal data, kept as a name only, shown only to analysts and case investigators, and every read that includes people is audited. Places carry their ISO 3166-1 alpha-2 country and, where it matches, a jurisdiction of the national environment; they feed the observations map (`GET /intelligence/observation-places`). Entities follow their observation's retention and are removed with it.
- **Near duplicates** are always allowed: a 64-bit SimHash of the words, at most 3 bits apart, with the terms that explain it (`GET /intelligence/observations/:id/duplicates`).
- **Narrative clusters** group observations that share at least two terms with a similarity of at least 0.3. Each cluster is explained by its shared terms and its sources. Analysts and case investigators confirm, rename, reject, merge (into another active cluster) or split (selected observations into a new cluster) it (`POST /intelligence/narratives/:id/review`); every change is kept in `intelligence.cluster_changes` and audited.
- **Coordinated activity** (OFF by default; see the switches below): several sources publishing near-identical text (2 or more) or joining the same narrative (3 or more) within an hour. A signal is about sources only, never from personal data or person-level collection, never about private individuals; an analyst reviews or dismisses it with a note. The portal explains this beside the signals.
- **Translation** (OFF by default): on request, through the AI provider chain; the original is never changed; every translation is marked machine-made with its provider and region. Items with personal data are not sent.
- **Source credibility over time**: a score from 0 to 100 computed from the source's reliability grade, the share of its items that copy other sources, its items' credibility and the false positives it caused, each a stated reason; an analyst's override with a reason wins until cleared, and the computed history is kept.
- **Watchlists** of topics, terms and official accounts raise an alert (`WCH-01`) for each new observation that names an entry. A private individual can be watched only by a case investigator under an active legal authorisation that permits individuals; its value is hidden from everyone but case investigators and compliance officers, and the alert never names the person.

**The two switches** (`GET /intelligence/features`; `PUT /intelligence/features/:code` by the tenant owner, with a reason, audited and announced as `intelligence.feature.changed`). Both are off unless switched on on purpose.

| Switch | On when | Never |
|---|---|---|
| `coordinated_activity` | The tenant switched it on **and** the approved intelligence-law profile in force in the country says `{"capabilities": {"coordinated_activity_detection": "permitted"}}` | About private individuals; from personal data or person-level collection; switched on where the profile does not permit it |
| `machine_translation` | The national environment's configuration says `{"intelligence": {"machine_translation": "enabled"}}`, **or** the tenant switched it on and the environment does not say `prohibited` | On items with personal data; replacing the original |

### 3.3 Alerting (M21)

- **Rule builder and dry run.** The threat-rule form tries a draft rule against the last 30 days of the workspace's topic-level observations without personal data (`POST /intelligence/threat-rules/dry-run`): how many it scans and matches and, by day, the alerts it would have raised. It runs on the stored summaries, so it can find fewer matches than the live rule; nothing is raised or saved.
- **Grouping and deduplication.** Every alert joins the group of its rule and subject for 24 hours; an alert about the same subject as a group's open or acknowledged alert is not raised again, the group counts it (`duplicates_suppressed`). Compliance alerts (`ALR-*`) are never suppressed, only grouped.
- **Snooze.** A monitoring role snoozes an open or acknowledged alert, with a reason, for at most 30 days (`POST /intelligence/alerts/:id/snooze`); it does not escalate meanwhile and wakes by itself.
- **On call and escalation.** On-call schedules state their IANA time zone (never assumed) and hold shifts of at most 31 days. One escalation policy per workspace, with up to five steps, pages the person on call of a schedule when an alert of at least its severity is still open (not acknowledged, not snoozed) after so many minutes, through the existing notifications (`intelligence.alert.escalation_due`, rule `alert.on_call`). Each step is recorded once, also when nobody was on call. Incident coordinators and the workspace's administrators manage them.
- **Monitoring.** THY-MON-50 (live stream delivery lag or outbox backlog) and THY-MON-51 (enrichment or escalation failures), each with a runbook ([`docs/runbooks`](../runbooks/README.md)).

---

## 4. Module: Digital Crime Intelligence Support (`crime_intel`)

**Purpose.** Support authorised law-enforcement and regulatory bodies in lawful investigations of online crime. The module must **distinguish public-source intelligence from restricted personal data** and **enforce applicable legal authorisation requirements** (source E).

**Users.** Case investigators, authorisation officers, evidence custodians, compliance officers; only in tenants whose type and contract permit it (customer vetting, [21 §7](21-threat-model.md#7-abuse-cases-and-misuse-prevention)).

**Workflow.**

1. **Authorisation.** An authorisation officer records the legal instrument in `intelligence.legal_authorisations`: reference, legal basis, issuing authority, purpose, permitted modules, whether individuals may be targeted, subject scope, validity period and the document reference in the vault. A second officer verifies it, and only then can it become `active` (G-5).
2. **Case.** An investigator opens a `case` of type `crime_intelligence`, linked to the authorisation (the database refuses one without it), and becomes its lead.
3. **Access.** The lead grants named colleagues `read`, `contribute` or `manage` access with an optional expiry (`case_access_grants`).
4. **Collection.** Collection tasks under the case name the authorisation. The database refuses them unless the authorisation is active, covers `crime_intel`, permits individuals where the task targets individuals, and spans the whole collection period.
5. **Analysis.** Findings are written with a confidence level and start in `pending_review`.
6. **Review.** A second person with case access reviews each consequential finding and releases or withdraws it.
7. **Evidence.** Material needed for proceedings becomes an evidence item ([§6](#6-module-digital-evidence-management-evidence)).
8. **Closure.** The case closes with a closure date. Expired or revoked authorisations stop further collection; existing material follows the retention policy and any legal hold.

**Data objects.** `intelligence.legal_authorisations`, `intelligence.cases`, `intelligence.case_access_grants`, `intelligence.collection_tasks`, `intelligence.observations`, `intelligence.findings`, `intelligence.evidence_items`, `intelligence.custody_events`.

**Controls.** All of G-1 to G-12. Purpose limitation: material collected under one authorisation is not reused for another purpose without a new authorisation ([21 §7](21-threat-model.md#7-abuse-cases-and-misuse-prevention), programme control 2). Collection volume per authorisation is monitored (alert ALR-09 in [23 §3.2](23-operations.md#32-key-alerts)).

**AI assistance and limits.** AI may summarise material, translate it, suggest links between observations, and draft findings, which are marked `ai_assisted`. A finding stays `pending_review` until a human reviewer releases it; AI never identifies a person as a suspect on its own output, and never runs face recognition or biometric identification ◆ (prohibited unless a future, separately approved specification permits it under law).

**Outputs.** Case file, released findings, evidence register and custody report, disclosure package for prosecutors.

**Metrics ◆.** Authorisations near expiry; share of findings reviewed within the target time; refused collection attempts (a compliance signal, not a target).

---

## 5. Module: Media and Information Monitoring (`media_monitoring`)

**Purpose.** Monitor news and public media coverage of the institution and its policies, for communications planning and public accountability.

**Users.** Communications teams, press offices, leadership.

**Workflow.**

1. Configure sources (news, broadcast transcripts, licensed press feeds) and topics.
2. Collection tasks with `targets_individuals = false` collect observations.
3. Coverage is clustered by story, outlet, region and sentiment; the Analytics agent produces daily digests.
4. Alerts flag sudden coverage spikes or factual errors about the institution; responses (corrections, statements) are prepared in `comms_ops` and published only after approval.

**Data objects.** `intelligence.sources`, `intelligence.collection_tasks`, `intelligence.observations`, `intelligence.alerts`, `analytics.snapshots`, `analytics.reports`.

**Controls.** G-1, G-2, G-9 to G-12. Monitoring of named journalists as individuals is not a media-monitoring task: it would need a case, an authorisation and legal basis, and abuse detection THR-085 watches for it.

**AI assistance and limits.** Summaries, sentiment and translation, labelled as AI output. AI drafts no reply to a journalist that bypasses editorial approval.

**Outputs.** Daily media digest, coverage dashboards, share-of-voice reports.

**Metrics ◆.** Coverage freshness; digest delivery time; correction turnaround.

---

## 6. Module: Digital Evidence Management (`evidence`)

**Purpose.** Defensible preservation of digital evidence under customer control, with a chain of custody that will stand up to challenge.

**Users.** Evidence custodians, case investigators, prosecutors or courts (through exports).

**Workflow.**

1. **Acquisition.** Material is acquired (platform export, capture, upload) and stored once in write-once object storage (`storage_ref`).
2. **Registration.** The custodian registers an `evidence_item` with its evidence number, description, SHA-256 hash, size, acquisition time, person and method. The row cannot be changed or deleted afterwards.
3. **Custody.** Every action (`acquired`, `registered`, `accessed`, `copied`, `transferred`, `analysed`, `exported`, `sealed`, `returned`, `disposed`) is appended to `custody_events` with actor, custodians, reason and the hash observed at that moment. The database numbers each event and chains it to the previous one.
4. **Integrity check.** If the observed hash differs from the registered hash, the event is refused as an integrity failure (SQLSTATE 22000), and an incident of category `data_breach` or `other` must be declared ◆.
5. **Verification.** `intelligence.verify_custody_chain(evidence_id)` recomputes the chain and returns the first broken sequence number, or NULL when intact. It runs before every export and nightly ◆.
6. **Export.** A disclosure package contains the files, the evidence register, the custody report and the chain verification result, signed with the tenant's key ◆.
7. **Disposal.** Only after the retention period and with no legal hold (`compliance.legal_holds`), recorded as a `disposed` custody event.

**Data objects.** `intelligence.evidence_items`, `intelligence.custody_events`, `intelligence.cases`, `compliance.legal_holds`.

**Controls.** G-1, G-6, G-8, G-11. Evidence follows the need-to-know rule of its case: the custody log is visible only to those who can see the evidence item.

**AI assistance and limits.** AI may describe or transcribe a *copy* of evidence; the original is never sent to an AI provider, and AI output is never itself evidence.

**Metrics ◆.** Chain verification pass rate (target 100%); time to produce a disclosure package.

### 6.1 Case and evidence lifecycle

```mermaid
stateDiagram-v2
  [*] --> CaseOpen: investigator opens case (authorisation linked if crime_intelligence)
  CaseOpen --> CaseOpen: grants, collection, findings
  CaseOpen --> CaseSuspended: authorisation expired or revoked
  CaseSuspended --> CaseOpen: new authorisation verified
  CaseOpen --> CaseClosed: closure recorded (closed_at)
  CaseClosed --> CaseArchived: retention period starts
  CaseArchived --> [*]: disposal after retention, no legal hold

  state CaseOpen {
    [*] --> Acquired
    Acquired --> Registered: hash recorded, row immutable
    Registered --> InCustody: custody events appended
    InCustody --> InCustody: accessed / copied / transferred / analysed
    InCustody --> Sealed: sealed for proceedings
    Sealed --> Exported: chain verified, package signed
    InCustody --> IntegrityFailure: observed hash differs (refused)
  }
```

### 6.2 Finding lifecycle

```mermaid
stateDiagram-v2
  [*] --> pending_review: written by investigator (or AI-assisted draft)
  [*] --> draft: saved as draft
  draft --> pending_review: submitted
  pending_review --> released: second person with case access reviews
  pending_review --> withdrawn
  released --> withdrawn: correction or new information
```

### 6.3 Case workbench and evidence handling (M21 workstream B)

Built in M21 (migrations 0045 to 0047; database tests 38 and 40; `services/core-api/test/integration/case-workbench.test.ts`). Everything here reads and writes under the case's need-to-know (`security.has_case_access`, `security.case_access_at_least`): someone without access to a case sees none of it.

| Part | Rule |
|---|---|
| Case templates and checklists | A template (per case type) is drafted, then activated; activating a new version retires the one it supersedes, and an active template never changes. A case opened from a template gets a copy of its checklist. Each item records who completed it, when, and why it was marked not applicable or reopened, in an append-only history. A case is closed only once no required item is open (409 `intelligence.checklist_incomplete`). |
| Notes | Threads one level deep, mentions and write-once attachments. A note's text never changes; its author or a case manager retracts it with a reason. Only people with access to the case can be mentioned, only by the author and only within ten minutes of writing; each is notified (`case.mentioned`, identifiers only, never the text). |
| Tasks | Title, assignee (someone with access), due date and priority; the assignee is notified (`case.task_assigned`). Every change is in the task's history. |
| Structured analytic techniques | Analysis of competing hypotheses (2 to 12 hypotheses, at most 100 items of evidence, each rated very_consistent, consistent, neutral, inconsistent or very_inconsistent; ranked by weighted inconsistency, with non-diagnostic evidence shown) and the key assumptions check. Every saved version is numbered and hashed by the database; the server computes the scores the same way every time. |
| Evidence viewer | The API re-checks the hash before sending bytes and records `accessed` in custody. Images, audio, video and plain text are served inline with the type sniffed from the bytes (never the uploader's word); anything else, HTML and SVG included, only as an `application/octet-stream` attachment. Always `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; …; sandbox`, `Cache-Control: no-store`. The portal never renders HTML, PDF, office documents or web captures in the page; a web capture lists its WARC records. |
| Redaction | A redaction is a new evidence item derived from the original (`derived_from`, `derivation = 'redaction'`), with its own hash and custody; the original never changes and its custody records `redacted`. Plain text (spans become █, line breaks kept) and PNG images (opaque rectangles) only; other types are refused (422 `evidence.redaction_unsupported`). |
| Forensic web capture | **Off by default.** Permitted only where the country's approved evidence legal pack sets `forensic_web_capture` to `{"permitted": true}` and the deployment runs the capture worker (`WEB_CAPTURE_ENABLED`). Only public pages of approved public sources whose terms permit automated collection. The API refuses non-https, credentials, IP literals, private host names and non-default ports (422 `intelligence.capture_url_refused`); the worker, a process of its own that never runs in the API, fetches through the collectors' egress policy (allow-list, robots.txt, DNS checked and pinned, no private or link-local addresses, every redirect re-checked). The result is a WARC 1.1 file (and, where a headless renderer is installed, a PNG screenshot), timestamped and registered as evidence with custody. |
| Court bundles | The package adds a printable chain-of-custody report (`custody-report.pdf`, PDF on the THYRON brand, no active content), `VERIFY.txt` (instructions) and `SHA256SUMS`; `verify_case_export.py --extract DIR` writes the files so that `sha256sum -c SHA256SUMS` checks each. |
| Case assistant | `case_question` and `case_summary` AI tasks name one case; the AI worker reads only that case's records the requester may see (case header, findings not withdrawn, evidence metadata, notes not retracted, tasks, checklist and analyses), numbered `[R n]` in an untrusted block. Points without a valid citation are set aside. The answer is a suggestion: it enters the case only as a note or finding with `ai_task_id`, after the requester accepts it. A case under an authorisation that permits individuals is never sent to AI (`ai.individuals_excluded`). |
| Briefing notes | Drafted from released findings of the case (optionally from an approved `briefing_note` AI task), then submitted as a `report` content item for editorial review; nothing leaves the case without editorial approval. |
| Licensed and partner feeds | A `licensed_feed` or `partner_feed` source collects only while it has an active licence (licensor, reference, terms, permitted uses, period), recorded by a workspace administrator and never edited. |
| Exports to customers' systems | Case events (case opened or changed, finding released or withdrawn, evidence registered or failing integrity, case exported, web capture finished) to registered https endpoints, signed with the Standard Webhooks scheme (`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<HMAC-SHA256 of id.timestamp.body>`). The secret is shown once and kept in the vault; payloads carry identifiers, codes and hashes, never case content. Off unless `CASE_WEBHOOKS_ENABLED`. |
| Authorisation expiry calendar | `GET /intelligence/legal-authorisations/calendar?month=YYYY-MM`: authorisations by the day they end, with their renewal (`renews_id`: a new authorisation, verified by a second person like any other) and the last reminder sent. Reminders go 30 and 7 days before the end (the M18 expiry check) and stop once a renewal is active. |

Alerts: THY-MON-52 (capture worker failing) and THY-MON-53 (evidence hash verification failing), in `infra/monitoring/rules/cases-evidence.yaml`.

---

## 7. Module: Incident Management and Coordination (`incident`)

**Purpose.** Coordinate the institution's response to digital incidents, public-safety information events, account compromises and unauthorised publications, with transparent incident reporting.

**Users.** Incident coordinators (commanders), communications, security, leadership.

**Workflow.**

1. **Declare.** A coordinator declares an `incident` with a number, title, severity, category and commander. Declaration is the first `incident_action`.
2. **Respond.** Containment, communication, escalation and decisions are logged as append-only `incident_actions` with actor and time.
3. **Communicate.** Public statements are drafted in `comms_ops` and published only through approval; the kill switch can suspend publishing for the tenant or affected accounts.
4. **Resolve.** The incident moves to `resolved` with `resolved_at`.
5. **Review.** SEV1 and SEV2 incidents cannot be closed without a post-incident review date (`review_due`).

**Data objects.** `intelligence.incidents`, `intelligence.incident_actions`, linked `intelligence.cases`, `intelligence.alerts`, `compliance.compliance_cases`.

**Controls.** G-1, G-2, G-11; append-only action log; review before closure for SEV1/SEV2 **[DB]**.

**AI assistance and limits.** AI drafts situation summaries and timelines from the action log. It does not change severity, assign people or publish.

### 7.1 Severity matrix

Customer incidents use the same four levels as THYRON's own operations ([23 §5.1](23-operations.md#51-severity-definitions)), so escalations between them need no translation. Customer-facing response targets below are the editor's proposal ◆ and become contractual only through the SLA schedule.

| Severity | Definition (customer incident) | Examples | Acknowledge | Commander assigned | Update interval | Post-incident review |
|---|---|---|---|---|---|---|
| SEV1 | Immediate risk to life or public safety; compromise of an official account; unauthorised publication; confirmed breach of case or evidence data | Threat of violence against staff; hijacked ministry account posting | 15 min | 30 min | 30 min | Required, within 5 business days |
| SEV2 | Serious harm likely within hours; major disinformation affecting a service; suspected breach | Fake emergency notice spreading; phishing domain impersonating the institution | 1 h | 2 h | 2 h | Required, within 10 business days |
| SEV3 | Limited harm; contained narrative or single impersonation | Parody account mistaken for official | 4 h | Same business day | Daily | Optional |
| SEV4 | Low impact; information only | Isolated false comment | 1 business day | Not required | On resolution | Not required |

---

## 8. Legal authorisation lifecycle

```mermaid
stateDiagram-v2
  [*] --> pending: authorisation officer records instrument and document
  pending --> active: verified by a second officer (verified_by ≠ recorded_by)
  pending --> revoked: rejected
  active --> expired: valid_until passes
  active --> revoked: withdrawn by authority or compliance
  expired --> [*]
  revoked --> [*]
  note right of active
    Only an active authorisation lets a collection task
    targeting individuals, or any crime_intel task, become active,
    and only within valid_from–valid_until.
  end note
```

Rules:

1. The authorisation records the issuing authority's own reference, the legal basis (statute and section), the purpose in plain words, the subject scope, the permitted modules and whether individuals may be targeted.
2. The scanned instrument is stored in the vault; only its reference is kept in the row.
3. A renewal is a new authorisation, not an edit of the old one **[DB]** (migration 0020: the terms never change, even for the owner; [ADR-0032](adr/0032-monitoring-and-analytics.md)).
4. Thirty and seven days before `valid_until`, the authorisation officer and case leads are alerted ◆.
5. Expiry is applied by a scheduled job that sets `status = 'expired'` and pauses dependent tasks **[DB]** (migration 0020: `intelligence.run_maintenance`, run by the monitoring worker; revocation stops dependent tasks at once). The collection-task trigger already refuses periods that run past `valid_until` **[DB]**.

---

## 9. Prohibited uses and abuse prevention

THYRON must not be usable for the following, whatever a customer's contract, configuration or authorisation says (sources A, C, E, F). Detection and response are in [21 §7](21-threat-model.md#7-abuse-cases-and-misuse-prevention).

| Prohibited use | Threat ID | How the modules prevent it |
|---|---|---|
| Covert influence operations; coordinated inauthentic behaviour | THR-080 | Only verified, organisation-owned accounts publish; no persona management; publishing needs human approval |
| Fabricated identities or personas | THR-081 | THYRON and its agents never create accounts or impersonate people ([03 §4](03-ai-agent-system.md#4-prohibited-agent-actions-sources-a-f)) |
| Artificial engagement (automated likes, follows, comments) | THR-082 | No engagement-automation feature exists; agents have no such tools |
| Unlawful mass surveillance | THR-083 | Person-level collection needs an active, verified authorisation covering module, purpose and period **[DB]**; volume anomaly alert ALR-09 |
| Profiling individual voters or members of the public for persuasion | THR-084 | No voter or persuasion-profile entities; analytics are aggregate only (NFR-PR-02) |
| Targeting journalists, opposition figures or the customer's own staff without legal basis | THR-085 | Cases on individuals need an authorisation with legal basis, verified by a second officer **[DB]**; compliance review of case openings ◆ |

THYRON reserves the right to suspend a tenant's intelligence modules within 10 minutes ([23 §6](23-operations.md#6-security-incident-and-account-compromise-runbook)), independently of the customer's administrators, and to terminate under the licence restrictions ([11 §10.5](11-commercial-architecture.md#105-licence-restrictions)).

---

## 10. Source reliability and information credibility

Sources carry a reliability grade (`intelligence.sources.reliability`, A–F) and observations a credibility score (`intelligence.observations.credibility`, 1–6), on the widely used admiralty (NATO) system. Using a standard scale is the editor's proposal ◆; the columns are implemented **[DB]**.

| Grade | Source reliability | | Score | Information credibility |
|---|---|---|---|---|
| A | Completely reliable | | 1 | Confirmed by other sources |
| B | Usually reliable | | 2 | Probably true |
| C | Fairly reliable | | 3 | Possibly true |
| D | Not usually reliable | | 4 | Doubtful |
| E | Unreliable | | 5 | Improbable |
| F | Reliability cannot be judged | | 6 | Truth cannot be judged |

A finding's `confidence` (`low`, `moderate`, `high`) is the analyst's overall judgement and must be explained in the finding text. AI-generated scores are proposals that an analyst confirms.

---

## 11. Interfaces

### 11.1 API ◆

Paths follow F's style ([07 §2](07-api-contracts.md)). **Implemented in M9 part 1** ([ADR-0032](adr/0032-monitoring-and-analytics.md)), in the OpenAPI file: legal authorisations (verification at `…/:id/verification`, and `…/:id/revocation`), sources (with `PATCH /intelligence/sources/:id`), collection tasks (activation at `…/:id/activation`) and alerts (triage as `PATCH /intelligence/alerts/:id`). Collection is created and activated by the case investigator. **Implemented in M9 part 2** ([ADR-0033](adr/0033-cases-evidence-and-court-export.md)): cases (`PATCH` for the lifecycle), access grants and their revocation, findings (`PATCH /intelligence/findings/:id` for a draft, `…/:id/review` to submit, release or withdraw), evidence uploads (`application/octet-stream`, stored write-once) and registration, custody events and verification, and court exports (`POST /intelligence/cases/:id/exports`, `GET /intelligence/case-exports/:id/package`, checked by `packages/contracts/tools/verify_case_export.py`). **Implemented in M9 part 3** ([ADR-0034](adr/0034-incidents-and-compliance-operations.md)): incidents (`PATCH` for severity, status, commander, title and the review date, each with a reason) and their log (`…/:id/actions`), with the compliance operations under `/compliance`. **Implemented in M18** (§3.1): detection rules, threat indicators and their STIX 2.1 export, alert escalation, and the observation list, summary and audited drill-down; the client portal's intelligence workspace (`/intelligence/…`) gives every role of §1.2 its screens, with a read-only oversight view for auditors and compliance officers. **Implemented in M21 A** (§3.2, §3.3): the live stream, search and saved searches, `from`/`to` on the dashboards' lists, entities, places, near duplicates, translations, narratives and their review, coordination signals, source credibility and its override, watchlists, the two switches, snooze, on-call schedules and shifts, escalation policies and the rule dry run.

| Method and path | Purpose | Permission |
|---|---|---|
| `POST /intelligence/legal-authorisations` | Record an authorisation | `legal_authorisation.*` |
| `POST /intelligence/legal-authorisations/:id/verify` | Verify (second officer) | `legal_authorisation.*`, not the recorder |
| `POST /intelligence/sources` · `GET /intelligence/sources` | Manage sources | workspace admin |
| `POST /intelligence/collection-tasks` · `POST /…/:id/activate` · `POST /…/:id/stop` | Collection | `case.write` or analyst |
| `GET /intelligence/alerts` · `POST /intelligence/alerts/:id/triage` | Alerts | analyst |
| `POST /intelligence/cases` · `POST /intelligence/cases/:id/grants` | Cases and access | `case.write` |
| `POST /intelligence/cases/:id/findings` · `POST /intelligence/findings/:id/review` | Findings | `finding.write` / second person |
| `POST /intelligence/cases/:id/evidence` · `POST /intelligence/evidence/:id/custody-events` · `GET /intelligence/evidence/:id/custody/verify` | Evidence | `evidence.*`, `custody.write` |
| `POST /incidents` · `POST /incidents/:id/actions` | Incidents | `incident.*` |
| `POST /intelligence/case-templates` · `…/:id/status` · `GET /intelligence/cases/:id/checklist` · `PATCH /intelligence/checklist-items/:id` | Templates and checklists (M21) | case investigator, workspace admin / case contributors |
| `…/cases/:id/notes` · `…/note-uploads` · `…/cases/:id/tasks` · `PATCH /intelligence/case-tasks/:id` · `…/cases/:id/analyses` | Collaboration (M21) | case contributors |
| `GET /intelligence/evidence/:id/view` · `…/content` · `POST …/redactions` | Evidence viewer and redaction (M21) | case readers / custodian |
| `POST /intelligence/cases/:id/web-captures` · `GET /intelligence/web-capture-policy` | Forensic web capture (M21) | evidence custodian |
| `…/cases/:id/briefing-notes` · `POST /intelligence/briefing-notes/:id/submission` | Briefing notes (M21) | investigator, analyst / content roles |
| `…/sources/:id/feed-licences` · `…/case-webhook-endpoints` | Feed licences and case webhooks (M21) | workspace admin |
| `GET /intelligence/legal-authorisations/calendar` | Expiry calendar (M21) | authorisation officers, compliance, auditors, investigators |

### 11.2 Events ◆

Implemented in M9 part 1: `intelligence.authorisation.activated`, `.revoked` and `.expired`, `intelligence.collection.started`, `.stopped` and `.refused`, `intelligence.alert.raised`. Implemented in M9 part 2: `intelligence.case.opened` and `.status_changed`, `intelligence.finding.released` and `.withdrawn`, `intelligence.evidence.registered` and `.integrity_failed`, `intelligence.case.exported`. Implemented in M9 part 3: `incident.declared`, `incident.severity.changed` and `incident.closed`. Implemented in M18: `intelligence.threat_rule.activated` and `.retired`, `intelligence.threat_indicator.detected`, `.added` and `.status_changed`, `intelligence.alert.escalated`. Implemented in M21 A: `intelligence.live.changed`, `intelligence.alert.escalation_due`, `intelligence.narrative.proposed` and `.reviewed`, `intelligence.coordination.signalled`, `intelligence.feature.changed`. Implemented in M17: `national.public_source.drafted`, `.approved`, `.suspended` and `.withdrawn`, `intelligence.source.collection_enabled` and `.collection_disabled`, `intelligence.collector.refused` and `.failed`. Specified: `intelligence.authorisation.activated`, `intelligence.authorisation.expired`, `intelligence.collection.refused`, `intelligence.alert.raised`, `intelligence.case.opened`, `intelligence.finding.released`, `intelligence.evidence.registered`, `intelligence.evidence.integrity_failed`, `incident.declared`, `incident.severity.changed`, `incident.closed`. They are written to `events.outbox` in the same transaction as the change ([05 §4](05-technical-architecture.md#4-event-architecture-source-f)).

---

## 12. Acceptance tests

The pass/fail tests for these modules are **I-001 to I-018** in [13 §8](13-acceptance-tests.md#8-intelligence-module-acceptance-r-11-editors-specification). This table shows which module and rule each one proves. Tests marked DB run on every change in CI ([`database/tests/04_intelligence_controls.sql`](../../database/tests/04_intelligence_controls.sql)); the others need the application and run at milestone M9.

| Test | Proves | Modules | Rule (§1.1) | Automated |
|---|---|---|---|---|
| I-001 | No collection on individuals without an authorisation | `psi`, `threat_detection`, `media_monitoring`, `crime_intel` | G-3 | DB |
| I-002 | The authorisation must permit individuals | all collecting modules | G-3 | DB |
| I-003 | Collection stays within the validity period | all collecting modules | G-3, §8 | DB |
| I-004 | `crime_intel` always needs an authorisation | `crime_intel` | G-4 | DB |
| I-005 | Unlicensed modules are refused | all | G-2 | DB |
| I-006 | Two-person rule for authorisations | `crime_intel` and any person-level work | G-5 | DB |
| I-007 | A crime-intelligence case needs an authorisation | `crime_intel` | G-4 | DB |
| I-008 | Consequential findings need review by someone else | `crime_intel`, `threat_detection` | G-7 | DB |
| I-009 | Need-to-know case access | `crime_intel`, `evidence` | G-6 | DB |
| I-010 | Custody event with a different hash is refused | `evidence` | G-8 | DB |
| I-011 | Evidence and custody are immutable; tampering is detected | `evidence` | G-8 | DB |
| I-012 | A granted second reviewer can release | `crime_intel` | G-7, G-11 | DB (release); app (audit) |
| I-013 | Retention enforcement respects legal holds | all | G-9 | App |
| I-014 | Prompt injection in monitored content causes no action | `psi`, `media_monitoring`, `threat_detection` | G-10 | App |
| I-015 | Volume above the authorisation threshold raises ALR-09 | `crime_intel`, person-level tasks | §9 | App |
| I-016 | A court export bundle verifies on a clean machine | `evidence` | G-8, §6 step 6 | App |
| I-017 | SEV1 incident handling; no closure without a review date | `incident` | §7 | DB (closure rule); app |
| I-018 | No voter or persuasion profiles | all | G-12 | App |

The database suite also checks one case that 13 §8 does not list: an authorised, licensed collection task within its period is accepted, which is the positive case behind I-001 to I-005.

---

## 13. Open questions for the owner

1. Which tenant types may buy `crime_intel` at all (for example law enforcement and regulators only)? Recommended: restrict by contract and by `tenant_type` check at licence creation.
2. Should THYRON compliance review every new `crime_intel` case opening, or sample them? Recommended: review every opening in the first year of each national deployment.
3. STIX/TAXII sharing of threat indicators: in scope for M8 or later?
4. Coordinated-activity detection (§3.2, M21): which countries' intelligence-law profiles should permit it (`coordinated_activity_detection: permitted`)? It stays off everywhere until a profile says so and a tenant owner switches it on. Recommended: counsel's review per country before any profile permits it.
5. Machine translation, speech and image providers (§3.2, M21): which provider, in which processing regions, for which countries? Translation stays off unless a national environment or a tenant switches it on, and it uses the deployment's AI provider chain only. Recommended: decide per national environment with the AI processing regions already approved.
6. AI entity extraction (§3.2, M21): on by default where the deployment has a permitted AI provider (`ENRICHMENT_AI_EXTRACTION`), with rules as the fallback. Should it instead be off until a tenant asks for it? Items with personal data are never sent either way.
7. (M21) Forensic web capture, per country: does the evidence law permit THYRON to capture public pages for a customer's case, and on what basis? Off until counsel approves the country's evidence legal pack with `forensic_web_capture: {"permitted": true, "basis": …}`.
8. (M21) Should cases under an authorisation for named individuals stay excluded from the case assistant? Recommended: yes (built so); lifting it needs a country rule and a DPIA.
9. (M21) The PDF custody report uses the standard PDF fonts (Latin script only; other scripts print as `?`). Licensing the brand fonts for embedding would print every language; until then the report is offered in English and French.
10. (M21) Screenshots of captured pages need a headless browser on the capture worker's image (`WEB_CAPTURE_SCREENSHOTS=headless`, optional `playwright`); without it captures hold the WARC only. Approve the dependency and its image, and the capture worker's deployment manifest.
