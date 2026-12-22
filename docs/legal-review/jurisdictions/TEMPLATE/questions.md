# Questions for counsel: ‹country name›

[← Jurisdiction folder](README.md) · [← Legal review pack](../../README.md)

> **Template.** Replace ‹placeholders› with the country's instruments and authorities. Keep each question's facts and system references; add country-specific questions under the relevant section. A question is removed only when counsel records that it does not apply, with the reason. Factual briefing, not legal advice. Question IDs: **‹CC›-§.n** (for example `NO-2.1`).

Facts referred to are in the country-neutral part of the pack: inventory [01](../../01-system-and-data-inventory.md), processing activities [02](../../02-processing-activities.md) (PA-1 to PA-11), controls [04](../../04-controls-evidence-index.md) (C-01 to C-56).

---

## 1. Applicable instruments and authorities

- **‹CC›-1.1** Which national and sub-national instruments govern each processing activity PA-1 to PA-11 for each customer category the environment will serve (government, public institution, regulator, enterprise, agency, NGO, international organisation, political organisation — [01 §1](../../01-system-and-data-inventory.md#1-the-system-in-brief))?
- **‹CC›-1.2** Which regulators or oversight bodies would supervise THYRON, and which would supervise each category of customer's use of it?
- **‹CC›-1.3** Do any rules differ by sub-national jurisdiction in a way the environment's single data region and one set of profiles cannot express?

## 2. Privacy and data protection (`data_protection`, `privacy`)

Facts: personal data by class [01 §4](../../01-system-and-data-inventory.md#4-personal-data-by-data-class); retention as built (observations only) [01 §4](../../01-system-and-data-inventory.md#4-personal-data-by-data-class); DSR records and deadlines (C-41), fulfilment not built (C-42); export and deletion [01 §6](../../01-system-and-data-inventory.md#6-data-exports-and-deletion).

- **‹CC›-2.1** Does ‹privacy law› apply to government and public-sector customers, or do they fall under a separate public-sector regime or an exemption? Does THYRON, as their supplier, take on obligations directly?
- **‹CC›-2.2** For each class in 01 §4, are THYRON's assumed roles (processor for customer data; controller for staff, commercial and configuration data) correct under ‹law›?
- **‹CC›-2.3** Is a lawful basis, notice or assessment (for example a data protection impact assessment) required before a customer monitors public posts (PA-4), and before person-level collection (PA-5)? Who must carry it out?
- **‹CC›-2.4** Are the default retention periods ([22 §4](../../../spec/22-data-governance.md)) and the as-built 90-day default for observations compatible with ‹law›? Must retention for other classes be enforced automatically before launch (OD-06)?
- **‹CC›-2.5** Do data subjects have rights against a government customer's monitoring, case and evidence records, and which exemptions (law enforcement, legal-evidential, legal hold) apply? Is manual fulfilment acceptable at launch (OD-09)?
- **‹CC›-2.6** Do the special categories of data that may appear in free-text fields (01 §5) trigger additional duties, given there is no dedicated field?
- **‹CC›-2.7** Is the `ip_address` column in audit events (unused today) personal data needing a documented purpose (OD-16)?

## 3. Government surveillance and monitoring of public communication (`intelligence_law`)

Facts: PA-4 (topic-level monitoring), PA-5 (person-level collection under authorisations, two-person verification, volume alert ALR-09), prohibited uses ([19 §9](../../../spec/19-intelligence-modules.md)); collectors not built.

- **‹CC›-3.1** Do constitutional or human-rights protections of expression, assembly or privacy limit a government customer's monitoring of public posts and media, at topic level and at person level?
- **‹CC›-3.2** Are there statutes or local rules on government acquisition or use of surveillance or social-media-monitoring technology (approval, public reporting, use policies, bans), and does THYRON's monitoring fall within them?
- **‹CC›-3.3** What instruments can serve as the "legal authorisation" recorded in `intelligence.legal_authorisations` (warrant, court order, statutory power, internal approval), and must the record capture anything the schema lacks ([01 §4.9](../../01-system-and-data-inventory.md#49-legal-authorisations-legal_authorisations))?
- **‹CC›-3.4** Is the two-person verification of an authorisation by the customer's own officers a sufficient safeguard, or does ‹law› require independent or judicial oversight that THYRON should record?
- **‹CC›-3.5** May an employer or public body monitor its own staff, or journalists, through these modules, and under what conditions (THR-085)?

## 4. Criminal-justice and law-enforcement data (`intelligence_law`)

Facts: `crime_intel` always needs an authorisation (C-26); cases are need-to-know (C-32); hosting, staff access and AI processing locations [01 §2–3](../../01-system-and-data-inventory.md#2-where-data-is-stored-and-processed).

- **‹CC›-4.1** Would crime-intelligence cases, findings or evidence be criminal-justice or law-enforcement data under ‹law› (for example a law-enforcement data protection regime or a national security policy for criminal-justice information)?
- **‹CC›-4.2** If so, what would that require of hosting, encryption, personnel screening of THYRON and subprocessor staff, access location, audit and AI processing, and can a shared-cloud deployment be used at all?
- **‹CC›-4.3** Which bodies may lawfully buy `crime_intel` (OD-03)?

## 5. Evidence and chain of custody (`evidence`)

Facts: PA-6; SHA-256 at intake, immutable rows, hash-chained custody, court export verifiable on a clean machine (C-34, C-36); packages are not signed, the API's evidence store is a write-once file system rather than object-locked storage (C-35, C-37, OD-08).

- **‹CC›-5.1** How are electronic records and copies authenticated in ‹courts›, and does the court export (manifest, per-file SHA-256, custody log, verification script) assist authentication? Who would need to testify or certify?
- **‹CC›-5.2** Do the unbuilt items (tenant-key signature, nightly verification, object lock in the API path) matter for admissibility or weight?
- **‹CC›-5.3** Are AI-assisted findings (`ai_assisted`, released by a person) disclosable or admissible, and must AI involvement be disclosed to the defence?
- **‹CC›-5.4** What disclosure obligations to the defence would the case file, the authorisation and the audit trail be subject to?

## 6. Public records, freedom of information and records retention (`records`)

Facts: government customers' content, AI tasks, cases and audit are held in THYRON; observations are deleted or anonymised at retention; other classes are not deleted automatically; export in JSON Lines with manifest (C-49).

- **‹CC›-6.1** Are records a government customer creates or holds in THYRON (drafts, AI outputs, approvals, observations, cases, audit) public records subject to ‹FOI law› and to ‹records-retention law›?
- **‹CC›-6.2** Is automatic deletion of observations after 90 days (or the customer's policy) compatible with records-retention schedules, and who must approve a disposal schedule?
- **‹CC›-6.3** Must THYRON support records requests or litigation holds beyond the legal-hold feature (C-43), for example search and export by request?
- **‹CC›-6.4** Could THYRON's own contract, configuration or security documentation be disclosed under FOI requests to the customer, and what confidentiality markings are effective?

## 7. Accessibility (`accessibility`)

Facts: no web interface exists yet; posts are text only; WCAG 2.2 AA is the specification's target (C-55, C-56; OD-17).

- **‹CC›-7.1** Which accessibility standards apply to (a) THYRON's interface used by public-sector staff and (b) content customers publish through THYRON, and from what date?
- **‹CC›-7.2** Does the obligation fall on the customer, THYRON as supplier, or both, and what conformance evidence is expected in procurement?

## 8. Procurement security certification

Facts: security controls [08](../../../spec/08-security.md), C-01 to C-08; deployment modes and regions [01 §2](../../01-system-and-data-inventory.md#2-where-data-is-stored-and-processed); penetration test and load test gates not yet passed ([13 §9](../../../spec/13-acceptance-tests.md)).

- **‹CC›-8.1** Which cloud or security certification or authorisation schemes are required before government or regulated customers may use THYRON in each deployment mode (‹scheme›), and do they require specific hosting regions, staff nationality or clearance?
- **‹CC›-8.2** Are there national restrictions on suppliers or components (country of origin, ownership) that THYRON's corporate structure (OD-02) or subprocessors could trigger?

## 9. Elections and political communications (`election`, `political_advertising`, `campaign_finance`)

Facts: attribution on every post; sponsor disclosure required for paid campaigns (C-18); no machine checks of election rules (C-19, OD-11); political organisations barred from intelligence and evidence modules, enhanced vetting, own-mention add-on (C-10, C-11).

- **‹CC›-9.1** What disclaimer, sponsor, imprint or registration rules apply to political and issue communications published through THYRON, by political organisations and by government bodies?
- **‹CC›-9.2** Are there election-period (purdah, blackout, silence) rules for government communications, and must THYRON enforce them or may the customer?
- **‹CC›-9.3** Does offering services to political organisations, or the own-mention add-on, raise registration, reporting or foreign-involvement questions, given THYRON's corporate jurisdiction (OD-02)?
- **‹CC›-9.4** Is the add-on's candidate consent reference (free text) sufficient (OD-12)?

## 10. Minors

Facts: no age, date-of-birth or minor-status field exists; public posts collected by monitoring may be written by or depict minors ([01 §5](../../01-system-and-data-inventory.md#5-categories-that-do-not-exist-in-the-data-model)).

- **‹CC›-10.1** Do laws protecting children's data apply to monitoring of public posts or to evidence that concerns minors, and what would be required (detection, exclusion, shorter retention)?
- **‹CC›-10.2** Are there rules on evidence or case records concerning minors (sealing, restricted access) that the need-to-know model must reflect?

## 11. Biometrics

Facts: no biometric feature or field exists; face recognition is excluded by specification, not by a database rule; images, audio and video may be held as evidence, observations or media ([01 §5](../../01-system-and-data-inventory.md#5-categories-that-do-not-exist-in-the-data-model)).

- **‹CC›-11.1** Does storing or exporting images, audio or video of people, without biometric processing, fall under ‹biometric law›?
- **‹CC›-11.2** Should the exclusion of face recognition be made a contractual or technical restriction before any media feature is built?

## 12. Breach notification

Facts: THYRON's 24-hour processor notice and 1-hour SEV1/SEV2 customer notice ([23 §5.3](../../../spec/23-operations.md)); evidence integrity failures declared as `data_breach` incidents (C-34).

- **‹CC›-12.1** What notification duties (to regulators, individuals, customers) apply to THYRON and to each customer category, with what deadlines and content?
- **‹CC›-12.2** Do sector rules (critical infrastructure, government, law enforcement) add duties?

## 13. AI rules

Facts: PA-3; AI never decides, publishes or releases; disclosure label; provider and regions (C-20 to C-25); cross-jurisdiction questions X-19 to X-22.

- **‹CC›-13.1** Do ‹AI law or public-sector AI policy› classify any THYRON feature (for example AI summaries in intelligence work, AI-drafted replies to the public) in a regulated or high-risk category, and with what duties for the customer or THYRON?
- **‹CC›-13.2** What disclosure of AI-generated or AI-assisted content is required for publications, replies to the public and internal findings?

## 14. Contract and procurement terms

Facts: cross-jurisdiction contract questions X-23 to X-27; licence grace, cancellation list and renew-by date (C-51, C-52).

- **‹CC›-14.1** Do public-procurement or public-finance rules limit liability caps, indemnities, automatic continuation (the 30-day grace period), termination for misuse, or THYRON's suspension right?
- **‹CC›-14.2** Which mandatory clauses must the contract set include for this country's public bodies?
