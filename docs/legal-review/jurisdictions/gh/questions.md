# Questions for counsel: Ghana

[← Ghana folder](README.md) · [← Legal review pack](../../README.md)

Prepared by engineering from the [template](../TEMPLATE/questions.md) for Ghana, the candidate second launch country (M14). **Launching in Ghana needs the owner's decision**, which has not been made ([12 §2.1](../../../spec/12-roadmap.md), M14 "decide first"); these questions prepare that review.

Each question gives the facts and where they are in the system, and asks; none states what a Ghanaian law requires or whether THYRON or a customer complies. Ghanaian instruments and authorities are named only to frame a question. Counsel may find that others apply or that a named one does not; where engineering is unsure of a name, a citation or whether the instrument is in force, the question says "counsel to confirm". Where engineering is unsure whether a topic applies at all, the question says so.

Facts referred to: inventory [01](../../01-system-and-data-inventory.md), processing activities [02](../../02-processing-activities.md) (PA-n), controls [04](../../04-controls-evidence-index.md) (C-nn), open decisions [05](../../05-open-decisions.md) (OD-nn), cross-jurisdiction questions [03](../../03-cross-jurisdiction-issues.md) (X-nn). Facts specific to Ghana's national environment are in the [folder README §1](README.md#1-national-environment-facts), taken from [`tools/pilot/countries/gh.json`](../../../../tools/pilot/countries/gh.json).

---

## 1. Applicable instruments and authorities

**Facts.** Customer categories: government, public institution, regulator, enterprise, agency, NGO, international organisation, political organisation ([01 §1](../../01-system-and-data-inventory.md#1-the-system-in-brief)). The Ghana environment records the national jurisdiction and four regions as a representative subset (`GH`, `GH-AA`, `GH-AH`, `GH-NP`, `GH-WP`); one data region for the whole environment; regional draft rules only for records in Greater Accra.

- **GH-1.1** For each customer category, which Ghanaian instruments govern each processing activity PA-1 to PA-11? Engineering expects counsel to consider at least the 1992 Constitution, the Data Protection Act, 2012 (Act 843), the Cybersecurity Act, 2020 (Act 1038), the Electronic Transactions Act, 2008 (Act 772), the Right to Information Act, 2019 (Act 989) and the Public Records and Archives Administration Act, 1997 (Act 535), and asks which others apply.
- **GH-1.2** Which authorities would supervise THYRON, and which would supervise each customer category's use of it? Engineering is aware of the Data Protection Commission, the Cyber Security Authority, the Right to Information Commission, the Public Records and Archives Administration Department, the Electoral Commission, the National Communications Authority, the National Media Commission and the Commission on Human Rights and Administrative Justice; counsel to confirm which are relevant and whether any other body (for example the National Information Technology Agency) has a role in government use of cloud or communications software.
- **GH-1.3** Do any rules differ by region, or for metropolitan, municipal and district assemblies, in a way that one data region and one set of national profiles cannot express? Should the environment record every region rather than the four in the example (`national.jurisdictions`, level `region` and `district` available, [`0002`](../../../../database/migrations/0002_global_national.sql))?
- **GH-1.4** Does THYRON, a company whose own jurisdiction is not yet decided (OD-02), need a local entity, local registration or a local representative to contract with Ghanaian public bodies or to process personal data of people in Ghana?

## 2. Privacy and data protection (`data_protection`, `privacy`)

**Facts.** Personal data by class: [01 §4](../../01-system-and-data-inventory.md#4-personal-data-by-data-class). Automatic retention exists only for observations (90 days default) (C-31, C-45). DSR records and deadlines enforced, fulfilment manual (C-41, C-42). AI prompts and outputs stored without a retention round (C-25). `ip_address` column in audit events unused (OD-16). Data, processing and AI processing in `af-south-1`, which is outside Ghana; cross-border setting `with_safeguards`; the backup location is undecided ([docs/pilot/backup-locations.md](../../../pilot/backup-locations.md)). THYRON staff roles have no access to customer content but see the customer list, contracts and licences, from wherever they are (01 §3).

- **GH-2.1 Application to public bodies.** Does the Data Protection Act, 2012 (Act 843) apply to government and public-sector customers' processing through THYRON, or are they under a separate regime or an exemption (for example for national security, crime or public functions; counsel to confirm which exemptions exist)? Does THYRON, as their supplier, take on obligations directly under Act 843?
- **GH-2.2 Roles.** For each data class in 01 §4, are THYRON's assumed roles (processor for customer data; controller for staff, commercial and configuration data) consistent with the concepts Act 843 uses (counsel to confirm the Act's terms, for example "data controller" and "data processor")?
- **GH-2.3 Registration.** Must THYRON, each customer, or both register with the Data Protection Commission before processing begins, and does registration have to name the processing locations, recipients or transfers? (The draft `data_protection` profile in `gh.json` already lists this as an open question.)
- **GH-2.4 Data held outside Ghana.** The data region (`af-south-1`) is outside Ghana. Under Act 843 or any other Ghanaian instrument, may personal data of people in Ghana be stored, processed and backed up outside Ghana; does the answer differ for government, law-enforcement or critical-infrastructure customers; and if safeguards are required, what must the deployment registration's `transfer_mechanism` record for counsel to regard it as documented (X-01, X-02)? Is a second backup copy in another country (option B of [backup-locations.md](../../../pilot/backup-locations.md)) a further transfer needing its own mechanism?
- **GH-2.5 Basis and assessment.** Is a lawful basis, notice or impact assessment required before a customer monitors public posts (PA-4), and before person-level collection (PA-5)? Who must carry it out, and must it be filed with or shown to the Data Protection Commission?
- **GH-2.6 Retention.** Are the default retention periods ([22 §4](../../../spec/22-data-governance.md)) and the as-built 90-day default for observations compatible with Act 843's rules on retention (counsel to confirm)? Must retention for other classes be enforced automatically before launch (OD-06)?
- **GH-2.7 Data subject rights.** Which rights do data subjects have against a government customer's monitoring, case and evidence records, and which exemptions apply? Does the system's list of request types (`access`, `rectification`, `erasure`, `restriction`, `portability`, `objection`) match the rights Act 843 grants, and are the system's deadlines (C-41) compatible with the Act's periods? Is manual fulfilment acceptable at launch (OD-09)?
- **GH-2.8 Special categories.** Do the special categories that may appear in free-text fields (01 §5) — for example political opinion, religion or ethnic origin in monitoring of public debate — trigger additional duties under Act 843, given there is no dedicated field?
- **GH-2.9 Audit IP addresses.** Is the unused `ip_address` column in audit events personal data needing a documented purpose under Act 843 (OD-16)?
- **GH-2.10 Constitutional privacy.** Does the constitutional protection of privacy (counsel to confirm the provision, engineering understands Article 18) bind private suppliers such as THYRON, or only the state, and does it bear on a government customer's use of the monitoring modules?

## 3. Government surveillance and monitoring of public communication (`intelligence_law`)

**Facts.** PA-4 (topic-level monitoring), PA-5 (person-level collection under recorded authorisations, two-person verification, volume alert ALR-09), prohibited uses ([19 §9](../../../spec/19-intelligence-modules.md)); collectors not built. In `gh.json`, media monitoring, public-source intelligence, threat detection and crime intelligence are **unavailable** until counsel has reviewed the privacy and intelligence-law profiles. Responses to threats may include platform reporting of impersonation, performed by people ([19 §3](../../../spec/19-intelligence-modules.md)).

- **GH-3.1 Constitutional protections.** Do the constitutional protections of freedom of speech and expression, of the media, and of assembly and association (counsel to confirm the provisions; engineering understands Articles 21 and 162 to be relevant) limit a government customer's monitoring of public posts and media, at topic level and at person level? Does the answer differ for law-enforcement, intelligence, regulatory and communications uses?
- **GH-3.2 Surveillance and interception law.** Which instruments govern government surveillance, interception and monitoring of communications in Ghana (counsel to identify; engineering is unsure whether, for example, the Security and Intelligence Agencies Act, 2020 (Act 1030), the Electronic Communications Act, 2008 (Act 775) or Act 1038 contain relevant provisions — counsel to confirm), and does monitoring of *public* posts and news fall within any of them?
- **GH-3.3 Legal authorisation.** What instruments can serve as the "legal authorisation" recorded in `intelligence.legal_authorisations` for a Ghanaian customer (warrant, court order, statutory power, ministerial or internal approval), and must the record capture anything the schema lacks ([01 §4.9](../../01-system-and-data-inventory.md#49-legal-authorisations-legal_authorisations))?
- **GH-3.4 Oversight.** Is two-person verification of an authorisation by the customer's own officers a sufficient safeguard, or does Ghanaian law require independent or judicial oversight that THYRON should record?
- **GH-3.5 Staff and journalists.** May an employer or public body monitor its own staff, or journalists, through these modules, and under what conditions (THR-085)? Do protections for journalists or the media (for example the role of the National Media Commission; counsel to confirm) bear on cases about named journalists ([19 §5](../../../spec/19-intelligence-modules.md))?
- **GH-3.6 Cyber offences and content.** Does Act 1038, or any other instrument on cyber offences, misinformation or online content (counsel to confirm which exist and are in force), oblige or permit a government customer to act on what THYRON's monitoring finds, and should THYRON's workflow record anything about such action (incident actions, alert triage)?
- **GH-3.7 Non-public sources.** If any source is non-public (`partner_feed`, `citizen_submission`, `internal_report`), are Ghanaian rules on interception or stored communications relevant? Engineering is unsure whether they apply to anything THYRON does, since collectors are not built and connectors use only official APIs.

## 4. Criminal-justice and law-enforcement data (`intelligence_law`)

**Facts.** `crime_intel` always needs an authorisation (C-26) and is unavailable in `gh.json` without an approved intelligence-law profile (`national.legal_basis_required`). Cases are need-to-know (C-32). Data would be hosted in `af-south-1`, outside Ghana, on a shared cloud; AI summaries exclude named-individual tasks and un-anonymised personal data (C-24); no just-in-time access workflow (C-08).

- **GH-4.1** Would crime-intelligence cases, findings or evidence entered by Ghanaian law-enforcement or regulatory bodies (engineering is aware of the Ghana Police Service, the Economic and Organised Crime Office and the Office of the Special Prosecutor; counsel to confirm which bodies are relevant) be subject to rules on criminal-justice or security data beyond Act 843?
- **GH-4.2** If so, what would those rules require of hosting (in particular hosting outside Ghana), encryption, personnel screening of THYRON and subprocessor staff, access location, audit and AI processing, and could the shared-cloud mode in `af-south-1` be used at all?
- **GH-4.3** Which bodies may lawfully buy `crime_intel` in Ghana (OD-03, X-32)?
- **GH-4.4** Are there Ghanaian rules on criminal-intelligence records (criminal predicate, review, purge periods) that differ from THYRON's retention defaults? Engineering is unsure whether any exist.

## 5. Evidence and chain of custody (`evidence`)

**Facts.** PA-6; SHA-256 at intake, immutable rows, hash-chained custody, court export verifiable on a clean machine with a standard-library Python script (C-34, C-36; [`verify_case_export.py`](../../../../packages/contracts/tools/verify_case_export.py)). Packages are not signed; the API's evidence store is a write-once file system rather than object-locked storage (C-35, C-37, OD-08; evidence on object-locked storage is in M14's scope, [12 §2.1](../../../spec/12-roadmap.md)). `evidence` is unavailable in `gh.json` until counsel has reviewed the evidence profile.

- **GH-5.1 Authentication.** How are electronic records and copies authenticated and admitted in Ghanaian courts? Engineering understands that the Evidence Act, 1975 (NRCD 323) and the Electronic Transactions Act, 2008 (Act 772) may be relevant (counsel to confirm). Does the court export (manifest, per-file SHA-256, custody log, verification script) assist authentication, and who would need to testify or certify, and to what?
- **GH-5.2 Unbuilt items.** Do the unbuilt items (tenant-key signature, nightly verification, object lock in the API path) matter for admissibility or weight in Ghana, and should any be built before `evidence` is offered there (OD-08)?
- **GH-5.3 AI-assisted findings.** Are AI-assisted findings (`ai_assisted`, released by a second person) disclosable or admissible, and must AI involvement be disclosed to the defence?
- **GH-5.4 Disclosure.** What disclosure obligations to the defence (counsel to confirm the governing rules, for example the Criminal and Other Offences (Procedure) Act, 1960 (Act 30) and the case law on disclosure) would the case file, the authorisation and the audit trail be subject to, and must THYRON's export cover them on request?
- **GH-5.5 Evidence held abroad.** Does storing evidence outside Ghana (`af-south-1`, and possibly a backup elsewhere) affect its use in Ghanaian proceedings, or a court's ability to order its production?

## 6. Public records, right to information and records retention (`records`)

**Facts.** Government customers' content, AI tasks, cases and audit are held in THYRON; observations are deleted or anonymised at retention; other classes are not deleted automatically; export in JSON Lines with manifest (C-49). Draft `records` profiles exist for `GH` and `GH-AA`.

- **GH-6.1** Are records a Ghanaian government customer creates or holds in THYRON (drafts, AI outputs, approvals, publications, observations, cases, audit) public records under the Public Records and Archives Administration Act, 1997 (Act 535), and information reachable by requests under the Right to Information Act, 2019 (Act 989)?
- **GH-6.2** Is automatic deletion of observations after 90 days (or the customer's policy) compatible with records-retention and disposal rules under Act 535, and who must approve a disposal schedule (engineering understands the Public Records and Archives Administration Department may have a role; counsel to confirm)?
- **GH-6.3** Must public records be kept in Ghana, or transferred to the national archives at a point in their life, and does hosting outside Ghana affect that?
- **GH-6.4** Must THYRON support right-to-information requests or litigation holds beyond the legal-hold feature (C-43), for example search and export by request within the Act's time limits?
- **GH-6.5** Could THYRON's own contract, pricing, configuration or security documentation (including this pack) be disclosed under Act 989 when held by a customer, and which exemptions and markings are effective?
- **GH-6.6** Do metropolitan, municipal and district assemblies, or regional bodies, have records obligations of their own (the draft `GH-AA` records profile asks this)?

## 7. Accessibility and language (`accessibility`)

**Facts.** The client portal, agency portal and staff console exist (M13), with automated accessibility checks in their browser tests ([12](../../../spec/12-roadmap.md) M13 status; [ADR-0038](../../../spec/adr/0038-user-applications.md)); engineering found no record of a manual accessibility audit; WCAG 2.2 AA is the specification's target (C-55, C-56; OD-17). Posts are text only; alternative text and captions are specified, not built. The environment's default language is English (Ghana), `en-GH`; packs for Akan, Ewe, Ga and Dagbani exist with no interface text yet ([`0029`](../../../../database/migrations/0029_language_packs_ghana.sql)).

- **GH-7.1** Which accessibility standards apply to (a) THYRON's interface used by public-sector staff and (b) content customers publish through THYRON, and from what date? Engineering understands the Persons with Disability Act, 2006 (Act 715) may be relevant (counsel to confirm its scope and whether newer legislation exists).
- **GH-7.2** Does the obligation fall on the customer, THYRON as supplier, or both, and what conformance evidence is expected in procurement?
- **GH-7.3** Are government customers required to publish, or to offer an interface, in any language other than English (for example Akan, Ewe, Ga, Dagbani or Ghanaian Sign Language), and does that affect which language packs must be complete before launch?

## 8. Procurement security certification

**Facts.** Security controls [08](../../../spec/08-security.md), C-01 to C-08; deployment modes and regions [01 §2](../../01-system-and-data-inventory.md#2-where-data-is-stored-and-processed); the independent security assessment, load test and disaster-recovery gates are not yet passed for any release ([13 §9](../../../spec/13-acceptance-tests.md); `tools/release-gates`).

- **GH-8.1** Are there certification, accreditation or licensing schemes that THYRON must hold before government or regulated customers in Ghana may use it in each deployment mode? Engineering is unsure whether, for example, licensing or accreditation of cybersecurity service providers or establishments under Act 1038, or any designation of critical information infrastructure, would apply to THYRON or its customers (counsel to confirm).
- **GH-8.2** Do any such schemes, or government policies on cloud use (counsel to confirm whether a government cloud or data-centre policy applies), require hosting in Ghana, in a government data centre, or by staff of a particular nationality or clearance?
- **GH-8.3** Are there restrictions on suppliers or components (country of origin, ownership) that THYRON's corporate structure (OD-02) or subprocessors could trigger?

## 9. Elections and political communications (`election`, `political_advertising`, `campaign_finance`)

**Facts.** Attribution on every post; sponsor disclosure required for paid campaigns (C-18); no machine checks of election rules (C-19, OD-11). Political organisations are customers (D-12), barred from intelligence and evidence modules with enhanced vetting (D-13, C-10), with an optional own-mention add-on (D-14, D-14a, C-11); the add-on is unavailable in `gh.json`. AI-drafted text carries a disclosure label.

- **GH-9.1** What disclaimer, sponsor, imprint or registration rules apply to political and issue communications published through THYRON by political parties, candidates and government bodies? Engineering understands the Political Parties Act, 2000 (Act 574) and the rules or guidelines of the Electoral Commission may be relevant (counsel to confirm).
- **GH-9.2** Are there election-period rules for government communications (for example limits on the use of public resources or official media for campaigning, or periods before polling when campaigning stops; counsel to confirm), and must THYRON enforce them or may the customer?
- **GH-9.3** Does offering services to political parties, or the own-mention add-on, raise registration, reporting or foreign-involvement questions (for example rules on foreign funding or support of political parties; counsel to confirm), given THYRON's corporate jurisdiction (OD-02)? Are services at less than market value a contribution?
- **GH-9.4** `gh.json` has no `campaign_finance` draft. Is a `campaign_finance` profile needed for Ghana, and what should it record?
- **GH-9.5** Is the add-on's candidate consent reference (free text) sufficient (X-30, OD-12), if the add-on is ever offered in Ghana?
- **GH-9.6** Are there rules on AI-generated or synthetic content in political communications, or guidance from the Electoral Commission or the National Media Commission on online political content (counsel to confirm), that apply to AI drafts published by political customers?

## 10. Minors

**Facts.** No age, date-of-birth or minor-status field exists; public posts collected by monitoring may be written by or depict minors ([01 §5](../../01-system-and-data-inventory.md#5-categories-that-do-not-exist-in-the-data-model)).

- **GH-10.1** Do laws protecting children's data or children online apply to monitoring of public posts or to evidence that concerns minors (engineering understands the Children's Act, 1998 (Act 560) and provisions on child online protection, possibly in Act 1038, may be relevant; counsel to confirm), and what would be required (detection, exclusion, shorter retention)?
- **GH-10.2** Are there rules on evidence or case records concerning minors (for example under the Juvenile Justice Act, 2003 (Act 653); counsel to confirm) — sealing, restricted access — that the need-to-know model must reflect?

## 11. Biometrics

**Facts.** No biometric feature or field exists; face recognition is excluded by specification, not by a database rule; images, audio and video may be held as evidence, observations or media ([01 §5](../../01-system-and-data-inventory.md#5-categories-that-do-not-exist-in-the-data-model)).

- **GH-11.1** Does storing or exporting images, audio or video of people, without biometric processing, fall under any Ghanaian rule on biometric or sensitive data (counsel to confirm whether Act 843 or another instrument treats such material specially)?
- **GH-11.2** Should the exclusion of face recognition be made a contractual or technical restriction before any media feature is offered in Ghana?

## 12. Breach notification

**Facts.** THYRON's 24-hour processor notice and 1-hour SEV1/SEV2 customer notice ([23 §5.3](../../../spec/23-operations.md)); evidence integrity failures declared as `data_breach` incidents (C-34). Alerts are labelled `national_environment="GH"` for this environment and routed to on-call rotas that work in UTC ([`infra/monitoring/README.md`](../../../../infra/monitoring/README.md)); Ghana's time zone, `Africa/Accra`, is UTC+0.

- **GH-12.1** What notification duties (to the Data Protection Commission, the Cyber Security Authority, affected individuals, customers) apply to THYRON and to each customer category under Act 843, Act 1038 or other instruments (counsel to confirm), with what deadlines and content?
- **GH-12.2** Do sector rules (critical information infrastructure, government, law enforcement) add incident-reporting duties, and to whom (for example the national computer emergency response team; counsel to confirm its current name and role)?
- **GH-12.3** Are THYRON's own 24-hour and 1-hour commitments compatible with those deadlines (X-33)?

## 13. AI rules

**Facts.** PA-3; AI never decides, publishes, releases a finding or verifies a source; outputs reviewed by people; disclosure label; provider configured by region (C-20 to C-25); the AI processing region for Ghana is `af-south-1`, and engineering has not confirmed that the provider processes there ([README §1](README.md#1-national-environment-facts)); X-19 to X-22. A self-hosted model pack for in-country AI is in M14's scope ([12 §2.1](../../../spec/12-roadmap.md)).

- **GH-13.1** Does Ghana have, or plan, a law, national strategy or public-sector policy on artificial intelligence that classifies any THYRON feature (AI summaries in intelligence work, AI-drafted replies to the public) in a regulated or high-risk category, with duties for the customer or THYRON? Engineering does not know which instruments exist or are in force (counsel to confirm).
- **GH-13.2** What disclosure of AI-generated or AI-assisted content is required for publications, replies to the public and internal findings?
- **GH-13.3** Does sending customer content to an AI provider outside Ghana raise questions beyond GH-2.4, and would in-country AI processing (the self-hosted model pack) be expected for government or law-enforcement customers?

## 14. Contract and procurement terms

**Facts.** Recommended contract set, data ownership, exit and deletion, licence grace (30 days), cancellation lists, renew-by dates, suspension and termination rights for misuse (X-23 to X-27; C-49 to C-52). Contracts for Ghana are recorded in `GHS` ([`0027`](../../../../database/migrations/0027_contract_currency_from_country.sql)); the example pilot contract has no value set and no automatic renewal ([`pilots/gh-example.json`](../../../../tools/pilot/pilots/gh-example.json)).

- **GH-14.1** Do the Public Procurement Act, 2003 (Act 663), as amended (engineering understands by the Public Procurement (Amendment) Act, 2016 (Act 914); counsel to confirm), its regulations, or public-finance rules limit liability caps, indemnities, automatic continuation (the 30-day grace period), termination for misuse, or THYRON's suspension right? Are pilots without a competitive procurement permitted, and on what terms ([11 §14.4](../../../spec/11-commercial-architecture.md))?
- **GH-14.2** Which mandatory clauses must the contract set include for Ghanaian public bodies (governing law, dispute resolution, local content, tax, data location)?
- **GH-14.3** Do the developer and API terms of the platforms offered in Ghana (Facebook, Instagram, X, LinkedIn, YouTube; all `unverified` in `gh.json`) differ for Ghanaian users or government accounts in a way that affects X-12 to X-15? Engineering has not assessed platform terms.
- **GH-14.4** Do Ghanaian rules on contracts priced or paid in foreign currency, or on cross-border payment for software services, affect a licence priced in `GHS` and paid to a foreign entity (counsel to confirm)?
- **GH-14.5** Do export-control or sanctions rules of Ghana itself apply to importing or using THYRON's intelligence modules or cryptography (X-08 to X-11)? Engineering is unsure whether any apply.
