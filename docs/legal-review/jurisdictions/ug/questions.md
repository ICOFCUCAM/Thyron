# Questions for counsel: Uganda

[← Uganda folder](README.md) · [← Legal review pack](../../README.md)

Prepared by engineering from the [template](../TEMPLATE/questions.md) for Uganda, the first launch country chosen by the owner (D-32, 2026-12-23), with a pilot customer not yet named. Uganda is data like any other country: these questions prepare counsel's review of Uganda's national environment and do not change any other country's.

Each question gives the facts and where they are in the system, and asks; none states what a Ugandan law requires or whether THYRON or a customer complies. Ugandan instruments and authorities are named only to frame a question. Counsel may find that others apply or that a named one does not; where engineering is unsure of a name, a citation, whether the instrument is in force, or the effect of a court decision, the question says "counsel to confirm". Where engineering is unsure whether a topic applies at all, the question says so. Engineering's sources are listed, unverified, in the [folder README §5](README.md#5-sources-engineering-used-to-frame-the-questions-unverified).

Facts referred to: inventory [01](../../01-system-and-data-inventory.md), processing activities [02](../../02-processing-activities.md) (PA-n), controls [04](../../04-controls-evidence-index.md) (C-nn), open decisions [05](../../05-open-decisions.md) (OD-nn), cross-jurisdiction questions [03](../../03-cross-jurisdiction-issues.md) (X-nn). Facts specific to Uganda's national environment are in the [folder README §1](README.md#1-national-environment-facts), taken from [`tools/pilot/countries/ug.json`](../../../../tools/pilot/countries/ug.json).

---

## 1. Applicable instruments and authorities

**Facts.** Customer categories: government, public institution, regulator, enterprise, agency, NGO, international organisation, political organisation ([01 §1](../../01-system-and-data-inventory.md#1-the-system-in-brief)). The first pilot customer is not yet named; its category is therefore unknown. The Uganda environment records the national jurisdiction, four regions and Kampala as a representative subset; one data region for the whole environment.

- **UG-1.1** For each customer category, which Ugandan instruments govern each processing activity PA-1 to PA-11? Engineering expects counsel to consider at least the 1995 Constitution, the Data Protection and Privacy Act, 2019 and the Data Protection and Privacy Regulations, 2021, the Regulation of Interception of Communications Act, 2010, the Computer Misuse Act, 2011 (and the status of its 2022 amendment, UG-3.6), the Electronic Transactions Act, 2011, the Electronic Signatures Act, 2011, the Access to Information Act, 2005, the National Records and Archives Act, 2001, the Uganda Communications Act, 2013 and the National Information Technology Authority, Uganda Act, 2009, and asks which others apply.
- **UG-1.2** Which authorities would supervise THYRON, and which would supervise each customer category's use of it? Engineering is aware of the Personal Data Protection Office (PDPO), the National Information Technology Authority, Uganda (NITA-U), the Uganda Communications Commission (UCC), the Public Procurement and Disposal of Public Assets Authority (PPDA), the Electoral Commission, the Uganda Human Rights Commission, the Uganda Media Council and the national records and archives authority (counsel to confirm the names and which are relevant).
- **UG-1.3** Do any rules differ for the Kampala Capital City Authority, cities or district local governments in a way that one data region and one set of national profiles cannot express? Should the environment record more sub-national jurisdictions than the representative set (`national.jurisdictions`; levels `region`, `district` and `municipality` are available, [`0002`](../../../../database/migrations/0002_global_national.sql))?
- **UG-1.4** Does THYRON, a company whose own jurisdiction is not yet decided (OD-02), need a local entity, local registration, a local representative or a tax registration to contract with Ugandan public bodies or to process personal data of people in Uganda?

## 2. Privacy and data protection (`data_protection`, `privacy`)

**Facts.** Personal data by class: [01 §4](../../01-system-and-data-inventory.md#4-personal-data-by-data-class). Automatic retention exists only for observations (90 days default) (C-31, C-45); retention for every data class is being built in M18. DSR records and deadlines enforced, fulfilment manual (C-41, C-42). AI prompts and outputs stored without a retention round (C-25). Data, processing and AI processing are planned in an in-country location whose provider and region are not yet confirmed; cross-border setting `with_safeguards`; the backup location is undecided. THYRON staff roles have no access to customer content but see the customer list, contracts and licences, from wherever they are (01 §3).

- **UG-2.1 Application to public bodies.** Does the Data Protection and Privacy Act, 2019 apply to government and public-sector customers' processing through THYRON, and which exemptions (for example for national security, the prevention or detection of crime, or public functions; counsel to confirm which exist) could apply to each customer category? Does THYRON, as their supplier, take on obligations directly under the Act?
- **UG-2.2 Roles.** The Act and Regulations speak, as engineering understands, of data collectors, data processors and data controllers (counsel to confirm). For each data class in 01 §4, which role does THYRON hold, and which does each customer hold?
- **UG-2.3 Registration with the PDPO.** Must THYRON, each customer, or both register with the Personal Data Protection Office before processing begins (engineering has read that the Regulations require registration and annual renewal, and that the PDPO ordered an offshore company to register in 2025; counsel to confirm the regulation and its reach to a supplier established outside Uganda)? Must registration name processing locations, recipients or transfers, and does a change of location need a new registration?
- **UG-2.4 Data held outside Uganda; localisation.** The configuration plans hosting inside Uganda, but the provider and region are unconfirmed, and backups or AI processing may need a location abroad. Does the Act (engineering understands section 19 deals with processing outside Uganda; counsel to confirm), the Regulations, NITA-U rules or any government policy require personal data of people in Uganda, or a public body's data generally, to be stored or processed in Uganda? If storage abroad is allowed, under what conditions (adequate protection in the destination country, consent, other), and what must the deployment registration's `transfer_mechanism` record for counsel to regard it as documented (X-01, X-02)?
- **UG-2.5 Backups and support access abroad.** Is a backup copy in another country, or THYRON staff support access from outside Uganda under just-in-time access, a transfer needing its own safeguards (X-03)? Does the answer differ for government, law-enforcement or critical-infrastructure customers?
- **UG-2.6 Which setting fits.** Given the answers to UG-2.4 and UG-2.5, should the environment's `cross_border_transfers` be `prohibited`, `with_safeguards` or `permitted`, and should the data region be in Uganda (it is fixed once the environment is active)?
- **UG-2.7 Basis and assessment.** Is a lawful basis, notice or impact assessment required before a customer monitors public posts (PA-4) and before person-level collection (PA-5)? Who must carry it out, and must it be filed with or shown to the PDPO?
- **UG-2.8 Retention.** Are the default retention periods ([22 §4](../../../spec/22-data-governance.md)) and the 90-day default for observations compatible with the Act's rules on retention (counsel to confirm)? Must retention for every class be enforced automatically before launch (OD-06)?
- **UG-2.9 Data subject rights.** Which rights do data subjects have against a government customer's monitoring, case and evidence records, and which exemptions apply? Does the system's list of request types (`access`, `rectification`, `erasure`, `restriction`, `portability`, `objection`) match the rights the Act grants, and are the system's deadlines (C-41) compatible with its periods? Is manual fulfilment acceptable at launch (OD-09)?
- **UG-2.10 Special categories.** Does the Act treat some personal data as special (engineering understands it lists categories such as religious or political beliefs, health and ethnicity; counsel to confirm), and do such data appearing in free-text fields (01 §5) trigger duties, given there is no dedicated field?
- **UG-2.11 Audit IP addresses.** Is the unused `ip_address` column in audit events personal data needing a documented purpose (OD-16)?
- **UG-2.12 Constitutional privacy.** Does the constitutional right to privacy (counsel to confirm the provision; engineering understands Article 27) bind private suppliers such as THYRON, and does it bear on a government customer's use of the monitoring modules?

## 3. Government surveillance, interception and monitoring of public communication (`intelligence_law`, `privacy`)

**Facts.** PA-4 (topic-level monitoring), PA-5 (person-level collection under recorded authorisations, two-person verification, volume alert ALR-09), prohibited uses ([19 §9](../../../spec/19-intelligence-modules.md)). Collectors for lawful public sources were built in M17 and use only official APIs and public pages within each source's terms. In `ug.json`, media monitoring, public-source intelligence, threat detection and crime intelligence are **unavailable** until counsel has reviewed the privacy and intelligence-law profiles. THYRON does not intercept communications and has no access to non-public communications.

- **UG-3.1 Constitutional protections.** Do the constitutional protections of freedom of speech and expression, of the press and media, and of assembly and association (counsel to confirm the provisions; engineering understands Article 29), limit a government customer's monitoring of public posts and media, at topic level and at person level? Does the answer differ for law-enforcement, intelligence, regulatory and communications uses?
- **UG-3.2 Interception law.** Does the Regulation of Interception of Communications Act, 2010 apply to anything THYRON does or enables, given that THYRON collects only public posts and news through official APIs? Engineering is unsure whether "communications" in that Act could cover collection of public posts, metadata of public accounts, or platform data obtained under a partner feed (counsel to confirm). Do service-provider duties under that Act (for example assistance or retention duties) reach a software supplier like THYRON?
- **UG-3.3 Legal authorisation.** What instruments can serve as the "legal authorisation" recorded in `intelligence.legal_authorisations` for a Ugandan customer (warrant, court order, statutory power, ministerial or internal approval), and must the record capture anything the schema lacks ([01 §4.9](../../01-system-and-data-inventory.md#49-legal-authorisations-legal_authorisations))?
- **UG-3.4 Oversight.** Is two-person verification of an authorisation by the customer's own officers a sufficient safeguard, or does Ugandan law require independent or judicial oversight that THYRON should record?
- **UG-3.5 Staff, journalists and political actors.** May an employer or public body monitor its own staff, journalists, opposition politicians or civil-society actors through these modules, and under what conditions (THR-085; [19 §5](../../../spec/19-intelligence-modules.md))? Do protections for journalists and the media (for example under the Press and Journalist Act; counsel to confirm) bear on cases about named journalists?
- **UG-3.6 Computer misuse and online content.** Engineering has read that the Constitutional Court annulled the Computer Misuse (Amendment) Act, 2022 in March 2026 (counsel to confirm the decision, whether it is under appeal, and what remains in force of the Computer Misuse Act, 2011). Does the Computer Misuse Act, or any other instrument on online content, misinformation or hate speech, oblige or permit a government customer to act on what THYRON's monitoring finds, and should THYRON's workflow record anything about such action (incident actions, alert triage)? Could any THYRON feature (collectors, monitoring of named accounts) itself be an offence under that Act if misused, and would the platform's controls be relevant to that question?
- **UG-3.7 Anti-terrorism and security powers.** Do the Anti-Terrorism Act, 2002 or security-agency statutes (counsel to identify) give authorities powers to require access to data held by THYRON or its customers, and how should THYRON respond to such a request about a customer's data (01 §3; the request would be logged and the customer told unless the law forbids it)?
- **UG-3.8 Non-public sources.** If any source is non-public (`partner_feed`, `citizen_submission`, `internal_report`), are Ugandan rules on interception or stored communications relevant? Engineering is unsure whether they apply to anything THYRON does.

## 4. Criminal-justice and law-enforcement data (`intelligence_law`)

**Facts.** `crime_intel` always needs an authorisation (C-26) and is unavailable in `ug.json` without an approved intelligence-law profile (`national.legal_basis_required`). Cases are need-to-know (C-32). AI summaries exclude named-individual tasks and un-anonymised personal data (C-24). Just-in-time staff access is being built in M18 (C-08).

- **UG-4.1** Would crime-intelligence cases, findings or evidence entered by Ugandan law-enforcement or regulatory bodies (engineering is aware of the Uganda Police Force, the Directorate of Public Prosecutions, the Inspectorate of Government and the Financial Intelligence Authority; counsel to confirm which are relevant) be subject to rules on criminal-justice or security data beyond the Data Protection and Privacy Act?
- **UG-4.2** If so, what would those rules require of hosting (in particular hosting outside Uganda), encryption, personnel screening of THYRON and subprocessor staff, access location, audit and AI processing, and could the shared-cloud mode be used at all?
- **UG-4.3** Which bodies may lawfully buy `crime_intel` in Uganda (OD-03, X-32)?
- **UG-4.4** Are there Ugandan rules on criminal-intelligence records (criminal predicate, review, purge periods) that differ from THYRON's retention defaults? Engineering is unsure whether any exist.

## 5. Evidence, chain of custody and admissibility of electronic evidence (`evidence`)

**Facts.** PA-6; SHA-256 at intake, immutable rows, hash-chained custody, court export verifiable on a clean machine with a standard-library Python script (C-34, C-36; [`verify_case_export.py`](../../../../packages/contracts/tools/verify_case_export.py)); evidence objects recorded with their storage version, retention and legal hold (`0028`); packages are not signed (C-35). `evidence` is unavailable in `ug.json` until counsel has reviewed the evidence profile.

- **UG-5.1 Admissibility.** How are electronic records and copies authenticated and admitted in Ugandan courts? Engineering understands that the Evidence Act and the Electronic Transactions Act, 2011 (engineering has read that it has a provision on the admissibility and evidential weight of data messages; counsel to confirm the section), and possibly the Electronic Signatures Act, 2011 and the Computer Misuse Act, 2011, are relevant, and that the best-evidence rule has been discussed as a difficulty. Does the court export (manifest, per-file SHA-256, custody log, verification script) assist authentication, and who would need to testify or certify, and to what?
- **UG-5.2 Integrity of the system.** Does Ugandan law weigh the reliability of the system that generated or stored an electronic record (for example its integrity controls), and would the audit chain verification (`compliance.verify_tenant_audit_chain`) or the custody chain verification serve as such evidence?
- **UG-5.3 Signatures.** Would a tenant-key signature on export packages (not built, C-35) matter for admissibility or weight, and must it be an electronic signature of a particular kind under the Electronic Signatures Act (counsel to confirm), for example with a licensed certification service provider?
- **UG-5.4 AI-assisted findings.** Are AI-assisted findings (`ai_assisted`, released by a second person) disclosable or admissible, and must AI involvement be disclosed to the defence?
- **UG-5.5 Disclosure.** What disclosure obligations to the defence (counsel to confirm the governing rules) would the case file, the authorisation and the audit trail be subject to, and must THYRON's export cover them on request?
- **UG-5.6 Evidence held abroad.** If evidence or a backup is held outside Uganda, does that affect its use in Ugandan proceedings, or a court's ability to order its production?

## 6. Public records, access to information and records retention (`records`)

**Facts.** Government customers' content, AI tasks, cases and audit are held in THYRON; observations are deleted or anonymised at retention; other classes follow the retention work of M18; export in JSON Lines with manifest (C-49). Draft `records` profiles exist for `UG` and `UG-102` (Kampala).

- **UG-6.1** Are records a Ugandan government customer creates or holds in THYRON (drafts, AI outputs, approvals, publications, observations, cases, audit) public records under the National Records and Archives Act, 2001, and information reachable by requests under the Access to Information Act, 2005 (and the constitutional right of access to information; engineering understands Article 41) (counsel to confirm)?
- **UG-6.2** Is automatic deletion of observations after 90 days (or the customer's policy) compatible with records-retention and disposal rules, and who must approve a disposal schedule (counsel to confirm the archives authority's role)?
- **UG-6.3** Must public records be kept in Uganda, or transferred to the national archives at a point in their life, and does hosting outside Uganda affect that?
- **UG-6.4** Must THYRON support access-to-information requests or litigation holds beyond the legal-hold feature (C-43), for example search and export by request within the Act's time limits?
- **UG-6.5** Could THYRON's own contract, pricing, configuration or security documentation (including this pack) be disclosed under the Access to Information Act when held by a customer, and which exemptions and markings are effective?
- **UG-6.6** Do the Kampala Capital City Authority, cities or district local governments have records obligations of their own (the draft `UG-102` records profile asks this)?

## 7. Accessibility and language (`accessibility`)

**Facts.** The client portal, agency portal and staff console have automated accessibility checks in their browser tests ([ADR-0038](../../../spec/adr/0038-user-applications.md)); engineering found no record of a manual accessibility audit; WCAG 2.2 AA is the specification's target (C-55, C-56; OD-17). The environment's default language is English (Uganda), `en-UG`; Swahili (`sw`) is listed as an additional language but its pack is beta and **no application ships Swahili text today**; beta packs exist for Luganda, Runyankore, Lusoga, Ateso and Acholi with no interface text ([`0039`](../../../../database/migrations/0039_language_packs_uganda.sql)).

- **UG-7.1** Which accessibility standards apply to (a) THYRON's interface used by public-sector staff and (b) content customers publish through THYRON, and from what date? Engineering understands the Persons with Disabilities Act, 2020 may be relevant (counsel to confirm).
- **UG-7.2** Does the obligation fall on the customer, THYRON as supplier, or both, and what conformance evidence is expected in procurement?
- **UG-7.3** English and Swahili are, as engineering understands, Uganda's official languages (counsel to confirm the constitutional text). Are government customers required to publish, or to offer an interface, in Swahili, in any other Ugandan language, or in Ugandan Sign Language, and does that affect which language packs must be complete before launch or before the first pilot?

## 8. Procurement security certification and government cloud policy

**Facts.** Security controls [08](../../../spec/08-security.md), C-01 to C-08; deployment modes and regions [01 §2](../../01-system-and-data-inventory.md#2-where-data-is-stored-and-processed); the independent security assessment (first test by the firm the owner chose, D-32), load test and disaster-recovery gates are not yet passed for any release ([13 §9](../../../spec/13-acceptance-tests.md); `tools/release-gates`).

- **UG-8.1** Are there certification, accreditation, clearance or registration schemes (for example by NITA-U for IT service providers or for government systems; counsel to confirm) that THYRON must hold before government or regulated customers in Uganda may use it in each deployment mode?
- **UG-8.2** Do such schemes, or government policies on cloud and data centres (engineering is aware of a national data centre operated for government; counsel to confirm whether its use or any government cloud policy is mandatory), require hosting in Uganda, in a government data centre, or by staff of a particular nationality or clearance?
- **UG-8.3** Are there restrictions on suppliers or components (country of origin, ownership, encryption) that THYRON's corporate structure (OD-02) or subprocessors could trigger?

## 9. Elections and political communications (`election`, `political_advertising`, `campaign_finance`)

**Facts.** Attribution on every post; sponsor disclosure required for paid campaigns (C-18); no machine checks of election rules (C-19, OD-11). Political organisations are customers (D-12), barred from intelligence and evidence modules with enhanced vetting (D-13, C-10), with an optional own-mention add-on (D-14, D-14a, C-11); the add-on is unavailable in `ug.json`. AI-drafted text carries a disclosure label. Engineering understands the last general election was held in January 2026.

- **UG-9.1** What disclaimer, sponsor, imprint or registration rules apply to political and issue communications published through THYRON by political organisations, candidates and government bodies? Engineering understands the Political Parties and Organisations Act, 2005, the Presidential Elections Act, 2005, the Parliamentary Elections Act, 2005, the Local Governments Act and Electoral Commission guidelines may be relevant (counsel to confirm).
- **UG-9.2** Are there election-period rules for government communications (for example on the use of public resources or official media for campaigning; counsel to confirm), and must THYRON enforce them or may the customer?
- **UG-9.3** Could services supplied to a political organisation by a supplier whose jurisdiction is not yet decided (OD-02), including the own-mention add-on, count as funding, a contribution or foreign support, and which records or limits would apply?
- **UG-9.4** `ug.json` has a draft `campaign_finance` profile. What should it record, if anything, for Uganda?
- **UG-9.5** Is the add-on's candidate consent reference (free text) sufficient (X-30, OD-12), if the add-on is ever offered in Uganda?
- **UG-9.6** Are there rules or guidance (from the Electoral Commission, the UCC or the Uganda Media Council; counsel to confirm) on AI-generated or synthetic content, or on online political content, that apply to AI drafts published by political or government customers?

## 10. Minors

**Facts.** No age, date-of-birth or minor-status field exists; public posts collected by monitoring may be written by or depict minors ([01 §5](../../01-system-and-data-inventory.md#5-categories-that-do-not-exist-in-the-data-model)).

- **UG-10.1** Do laws protecting children's data or children online (engineering understands the Act treats children's data specially, and the Children Act may be relevant; counsel to confirm) apply to monitoring of public posts or to evidence that concerns minors, and what would be required (detection, exclusion, shorter retention)?
- **UG-10.2** Are there rules on evidence or case records concerning minors (sealing, restricted access) that the need-to-know model must reflect?

## 11. Biometrics

**Facts.** No biometric feature or field exists; face recognition is excluded by specification, not by a database rule; images, audio and video may be held as evidence, observations or media.

- **UG-11.1** Does storing or exporting images, audio or video of people, without biometric processing, fall under any Ugandan rule on biometric or special personal data (counsel to confirm)?
- **UG-11.2** Should the exclusion of face recognition be made a contractual or technical restriction before any media feature is offered in Uganda?

## 12. Breach notification

**Facts.** THYRON's 24-hour processor notice and 1-hour SEV1/SEV2 customer notice ([23 §5.3](../../../spec/23-operations.md)); evidence integrity failures declared as `data_breach` incidents (C-34). Alerts are labelled `national_environment="UG"` for this environment and routed to on-call rotas that work in UTC; Uganda's time zone, `Africa/Kampala`, is UTC+3.

- **UG-12.1** What notification duties (to the PDPO, NITA-U or a national computer emergency response team, the UCC, affected individuals, customers) apply to THYRON and to each customer category, with what deadlines and content (counsel to confirm; engineering understands the Act requires notice of data breaches to the PDPO)?
- **UG-12.2** Do sector rules (critical information infrastructure, government, financial institutions, law enforcement) add incident-reporting duties, and to whom?
- **UG-12.3** Are THYRON's own 24-hour and 1-hour commitments compatible with those deadlines (X-33)?

## 13. AI rules

**Facts.** PA-3; AI never decides, publishes, releases a finding or verifies a source; outputs reviewed by people; disclosure label; provider configured by region (C-20 to C-25); the AI processing region for Uganda is the in-country placeholder, and no provider region in Uganda is confirmed ([README §1](README.md#1-national-environment-facts)); X-19 to X-22.

- **UG-13.1** Does Uganda have, or plan, a law, national strategy or public-sector policy on artificial intelligence that classifies any THYRON feature in a regulated or high-risk category, with duties for the customer or THYRON? Engineering does not know which instruments exist or are in force (counsel to confirm).
- **UG-13.2** What disclosure of AI-generated or AI-assisted content is required for publications, replies to the public and internal findings?
- **UG-13.3** May customer content be sent to an AI provider outside Uganda (beyond UG-2.4), and would in-country AI processing (the self-hosted model pack) be expected for government or law-enforcement customers?

## 14. Public procurement and contract terms

**Facts.** Recommended contract set, data ownership, exit and deletion, licence grace (30 days), cancellation lists, renew-by dates, suspension and termination rights for misuse (X-23 to X-27; C-49 to C-52). Contracts for Uganda are recorded in `UGX` ([`0027`](../../../../database/migrations/0027_contract_currency_from_country.sql)); the example pilot contract has no value set and no automatic renewal ([`pilots/ug-example.json`](../../../../tools/pilot/pilots/ug-example.json)); the pilot customer is not yet named.

- **UG-14.1** Do the Public Procurement and Disposal of Public Assets Act, 2003, as amended (engineering understands most recently in 2021; counsel to confirm), its regulations and guidelines, or public-finance rules (counsel to confirm, for example the Public Finance Management Act, 2015) limit liability caps, indemnities, automatic continuation (the 30-day grace period), termination for misuse, or THYRON's suspension right?
- **UG-14.2** Is a pilot with a public body permitted without a competitive procurement (for example as a proof of concept, a donation, or under a direct or restricted method; counsel to confirm), and on what terms ([11 §14.4](../../../spec/11-commercial-architecture.md))? Must a pilot be free, and would a free pilot create a procurement or ethics question for a later award?
- **UG-14.3** Do the developer and API terms of the platforms offered in Uganda (all `unverified` in `ug.json`, Facebook `unavailable`) differ for Ugandan users or government accounts in a way that affects X-12 to X-15? Engineering has not assessed platform terms.
- **UG-14.4** Which mandatory clauses must the contract set include for Ugandan public bodies (governing law, dispute resolution, local content or reservation schemes, tax and withholding, data location)?
- **UG-14.5** Do Ugandan rules on contracts priced or paid in foreign currency, or on cross-border payment for software services, affect a licence priced in `UGX` and paid to a foreign entity?
- **UG-14.6** Do export-control, sanctions or import rules of Uganda itself apply to importing or using THYRON's intelligence modules or cryptography (X-08 to X-11)? Engineering is unsure whether any apply.

## 15. Network and platform restrictions

**Facts.** Independent measurements report that access to Facebook in Uganda has been blocked by order since January 2021, and that access to social platforms was restricted around the January 2026 general election (README §5; not verified by THYRON). `ug.json` marks Facebook `unavailable` and the others `unverified`. Publishing to a platform that is unreachable leaves jobs queued or failed; the platform's emergency stop and per-platform switches exist.

- **UG-15.1** Is it lawful for a customer in Uganda, or for THYRON on its behalf from outside Uganda, to publish to or collect from a platform whose access is blocked in Uganda by a regulator's order, and does the answer differ for government customers?
- **UG-15.2** If a regulator orders a platform or the internet to be restricted (for example during an election), what obligations, if any, would THYRON have as a supplier (suspend features, keep records, notify), and should the platform's behaviour in such a period be written into the contract or the `election` profile?
- **UG-15.3** Could THYRON's monitoring of public sources during such a period, or its delivery of content through routes outside Uganda, raise legal questions for THYRON or the customer?
