# THYRON legal review pack

| Field | Value |
|---|---|
| Purpose | Factual briefing for qualified counsel assessing THYRON before launch in a jurisdiction |
| Prepared by | THYRON engineering |
| Status | Draft for counsel; jurisdiction instances: United States ([jurisdictions/us/](jurisdictions/us/README.md)), Ghana as candidate second launch country ([jurisdictions/gh/](jurisdictions/gh/README.md)), Uganda, the first launch country chosen by the owner (D-32) ([jurisdictions/ug/](jurisdictions/ug/README.md)) |
| Classification | Confidential — internal and counsel |
| Facts as of | 2026-12-22 (repository state at the commit that adds this pack) |
| Release gate served | "Legal compliance assessment completed" for each launch jurisdiction (see §5) |

> **This pack is not legal advice and contains no legal conclusions.** It was prepared by engineering, not by lawyers. It describes what THYRON does with data, as built and as specified, and lists questions that qualified counsel must answer. Nothing in it states, or should be read as stating, that THYRON or any customer's use of THYRON complies with any law. Where the pack names a law, it does so only to frame a question for counsel. Where engineering was unsure whether a topic applies, the pack says so.

---

## 1. Why this pack exists

THYRON is a global platform: one product, with an independently configured **national environment** for each country it is launched in ([02 §1.2](../spec/02-platform-architecture.md), [ADR-0026](../spec/adr/0026-national-configuration-engine.md)). The first launch country is chosen by the owner: currently Uganda ([17 D-32](../spec/17-decisions-log.md)); the United States was the first market planned earlier (D-03, D-06). No country is a default, and each launch country needs its own assessment.

The specification requires qualified counsel to review the legal rules before a national environment is activated, and says that the system must not claim legal compliance because a configuration profile has been selected ([09 §3](../spec/09-governance-compliance.md)). The database already depends on counsel's review in two places ([`0014_national_configuration_engine.sql`](../../database/migrations/0014_national_configuration_engine.sql), [ADR-0026 decisions 4–5](../spec/adr/0026-national-configuration-engine.md)):

- a national environment cannot be activated without an **approved, effective `data_protection` jurisdiction profile** (`national.no_approved_profile`);
- a module that needs legal authorisation (`crime_intel`, and person-level work in the other intelligence modules) cannot be made available without an **approved, effective `intelligence_law` profile** (`national.legal_basis_required`);
- a profile is approved only by a THYRON super administrator who did not write it, who must name the qualified counsel who reviewed it (`national.jurisdiction_profiles.reviewed_by`).

This pack is what engineering gives counsel so that the review behind those approvals can be done efficiently and recorded.

## 2. Structure

The pack has a country-neutral part, which describes the platform once, and one folder per jurisdiction.

| File | Contents | Scope |
|---|---|---|
| [01 — System and data inventory](01-system-and-data-inventory.md) | What THYRON processes, by data class; the tables and columns holding personal data, with migration references; sources, purposes, retention, access, storage and processing locations, subprocessors | All jurisdictions |
| [02 — Processing activities](02-processing-activities.md) | Each processing activity and its controls as built, with ADRs, migrations and tests | All jurisdictions |
| [03 — Cross-jurisdiction issues](03-cross-jurisdiction-issues.md) | Questions that arise whatever the country: international transfers, residency per national environment, sovereign deployments, export controls and sanctions, platform terms, AI rules, contract terms, platform-wide policy choices | All jurisdictions |
| [04 — Controls evidence index](04-controls-evidence-index.md) | Each control mapped to its evidence in the repository, for counsel and auditors | All jurisdictions |
| [05 — Open decisions](05-open-decisions.md) | Decisions the owner must make with counsel, with options and consequences | All jurisdictions |
| [jurisdictions/TEMPLATE/](jurisdictions/TEMPLATE/README.md) | The question set to complete for any country, and its sign-off record | One copy per jurisdiction |
| [templates/](templates/README.md) | The fourteen contract document templates of spec 11 §9.1, for counsel to adapt; each requires legal review and sets no governing law or jurisdiction | All jurisdictions |
| [jurisdictions/us/](jurisdictions/us/README.md) | The United States: the first completed instance of the template | United States |
| [jurisdictions/gh/](jurisdictions/gh/README.md) | Ghana: the candidate second launch country (M14) | Ghana |
| [jurisdictions/ug/](jurisdictions/ug/README.md) | Uganda: the first launch country chosen by the owner (D-32; M18) | Uganda |

## 3. How counsel should use the pack

1. **Read 01 and 02 first.** They describe the system once for every country. Every factual statement cites the file it comes from; a statement without a citation is a defect in the pack and should be reported to engineering.
2. **Read 03.** Its questions apply in every jurisdiction, but some answers will depend on the country (for example, where a transfer goes).
3. **Work through the jurisdiction's folder** (`jurisdictions/<code>/questions.md`). Each question gives the relevant facts and where they are in the system. Counsel may add questions; engineering will answer factual follow-ups in writing and add them to the folder.
4. **Use 04 to test any fact.** It names the migration, test and ADR behind each control. The database test suite runs on every change in CI ([database/README.md](../../database/README.md)); counsel or an auditor can ask engineering to run it in their presence.
5. **Record the outcome** in the jurisdiction's sign-off record (§6). Conditions counsel sets become open items in [05](05-open-decisions.md) or the jurisdiction folder until engineering or the owner closes them.
6. **Profiles in the system.** For each jurisdiction profile type counsel reviews (§4), THYRON records counsel's name on the approved profile. The sign-off record lists those profiles so that the paper record and the system match.

### 3.1 Conventions

- "As built" means implemented in this repository and covered by an automated test named in [04](04-controls-evidence-index.md). "Specified" means written in `docs/spec` but not, or not fully, built. Where the specification and the code differ, the pack says so.
- Legal roles (controller, processor) are the specification's planning assumptions ([22 §3](../spec/22-data-governance.md)); whether they hold in a jurisdiction is a question for counsel.
- British spelling follows the repository. US and other legal instruments keep their own names.

## 4. Scope

**In scope.** The THYRON platform as it exists in this repository: the database (25 migrations), the core API and its workers, the infrastructure code, the release and licence tooling, and the specification set in `docs/spec`. The jurisdiction profile types the system knows are the scope of each jurisdiction's review ([`0002_global_national.sql`](../../database/migrations/0002_global_national.sql), `national.jurisdiction_profiles.profile_type`):

`election`, `political_advertising`, `campaign_finance`, `privacy`, `data_protection`, `platform_rules`, `accessibility`, `records`, `intelligence_law`, `evidence`.

The template adds areas that have no profile type yet (government surveillance and monitoring rules, criminal-justice data, minors, breach notification, AI rules, procurement security certification).

**Out of scope.**

- Any individual customer's own legal position, legal basis or authorisations. THYRON records customers' legal authorisations; it does not assess them.
- THYRON's corporate matters (entity, tax, employment, trademark clearance). The trademark search is tracked in [NAME-CLEARANCE](../NAME-CLEARANCE.md); the legal entity is open item O-10 ([17 §3](../spec/17-decisions-log.md)).
- Features that are not built. The web application has not been started ([00 §4](../spec/00-executive-summary.md)); collectors that fetch from news sites or platform APIs are not built ([ADR-0032 Consequences](../spec/adr/0032-monitoring-and-analytics.md)). Questions about them are included where a decision is needed before they are built.

## 5. The release gate: one assessment per launch jurisdiction

The owner's direction is that THYRON is a global platform and that **each national environment the platform is launched in needs its own signed legal assessment**. The release gate is therefore:

> **Legal compliance assessment completed for each launch jurisdiction.** A national environment is not activated for customers until the assessment for its jurisdiction (and, where relevant, its sub-national jurisdictions) is signed in the jurisdiction's sign-off record, its conditions are either met or accepted in writing by the owner, and the jurisdiction profiles it covers are recorded as approved in the system with counsel named.

The current text of [13 §9](../spec/13-acceptance-tests.md) reads "US legal compliance assessment completed", which reflects the first launch only, and [12 §3](../spec/12-roadmap.md) names M12 "Initial US commercial deployment" with "US legal review". This pack does not edit the specification; the change is recommended to the owner in [05](05-open-decisions.md) (OD-01).

### 5.1 Jurisdiction register

| Jurisdiction | Folder | National environment | Pack status | Sign-off |
|---|---|---|---|---|
| United States (federal, plus each state in which customers are onboarded) | [jurisdictions/us/](jurisdictions/us/README.md) | Not yet activated | Questions written; awaiting counsel | Open |
| Ghana (national, plus each region and assembly in which customers are onboarded) — **candidate** second launch country (M14); launching needs the owner's decision | [jurisdictions/gh/](jurisdictions/gh/README.md) | Not yet created | Questions written; awaiting the owner's choice of launch countries, then counsel | Open |
| Uganda (national, plus Kampala and each district in which customers are onboarded) — first launch country chosen by the owner (D-32); pilot customer not yet named | [jurisdictions/ug/](jurisdictions/ug/README.md) | Not yet created | Questions written; awaiting instruction of Ugandan counsel | Open |

### 5.2 Adding a jurisdiction

1. Copy `jurisdictions/TEMPLATE/` to `jurisdictions/<ISO 3166-1 alpha-2 code, lower case>/` (for example `jurisdictions/no/`).
2. In the copy's README, fill the national environment facts (data region, processing regions, AI processing regions, cross-border transfer setting, languages) from the environment's stored configuration package (`national.configuration_package`, one immutable version per change; [ADR-0026 decision 3](../spec/adr/0026-national-configuration-engine.md)).
3. Replace each template question's placeholders with the country's instruments, keeping the facts and system references. Delete a question only if counsel records that it does not apply, and say why.
4. Add the jurisdiction to the register in §5.1.
5. Do not reuse another jurisdiction's sign-off. Sub-national jurisdictions (states, provinces) that the national environment records in `national.jurisdictions` are covered in the same folder, each named in the sign-off record.

## 6. Sign-off record (one per jurisdiction)

Each jurisdiction folder holds its own completed copy of this record. It is designed to serve as the release-evidence record for the gate in §5. Counsel completes the fields marked ✎; engineering completes the others.

| Field | Entry |
|---|---|
| Jurisdiction (and sub-national jurisdictions covered) | ✎ |
| National environment (name and id in THYRON) | |
| Pack version reviewed (commit id of `docs/legal-review/`) | |
| Reviewer (name, qualification and bar or professional registration) | ✎ |
| Firm or chambers (or in-house department) | ✎ |
| Date of sign-off | ✎ |
| Scope reviewed (questions, profile types and documents covered; anything expressly excluded) | ✎ |
| Outcome (counsel's own wording, for example: cleared; cleared subject to conditions; not cleared) | ✎ |
| Conditions (each numbered, with who must act and by when) | ✎ |
| Jurisdiction profiles approved in THYRON on the basis of this review (profile type, version, effective dates, id) | |
| THYRON approver of those profiles (super administrator, not the profile's author) | |
| Owner's acceptance of conditions not yet met (name, date) | |
| Next review due (date or trigger, for example a change of law or of the system) | ✎ |

A sign-off covers the pack version it names. A later change to the system that alters a fact in 01–04 is listed by engineering in the jurisdiction folder's change log, and counsel decides whether it needs a fresh review.
