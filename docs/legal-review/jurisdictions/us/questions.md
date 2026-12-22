# Questions for counsel: United States

[← US folder](README.md) · [← Legal review pack](../../README.md)

Prepared by engineering from the [template](../TEMPLATE/questions.md). Each question gives the facts and where they are in the system, and asks; none states what a law requires or whether THYRON complies. Legal instruments are named only to frame the question; counsel may find others apply, or that a named one does not. Where engineering is unsure whether a topic applies at all, the question says so.

Facts referred to: inventory [01](../../01-system-and-data-inventory.md), processing activities [02](../../02-processing-activities.md) (PA-n), controls [04](../../04-controls-evidence-index.md) (C-nn), open decisions [05](../../05-open-decisions.md) (OD-nn), cross-jurisdiction questions [03](../../03-cross-jurisdiction-issues.md) (X-nn).

---

## 1. Scope

- **US-1.1** For each customer category ([01 §1](../../01-system-and-data-inventory.md#1-the-system-in-brief)) — federal agencies, state and local governments, regulators, public institutions, enterprises, agencies, NGOs, international organisations, political organisations — which federal, state and local regimes govern each processing activity PA-1 to PA-11?
- **US-1.2** Which states (and localities) must the first assessment cover, given where pilot customers will be onboarded ([11 §14.4](../../../spec/11-commercial-architecture.md))?
- **US-1.3** Can one `data_protection` profile for the US national environment describe a state-by-state patchwork, or should the environment record a profile per state (`national.jurisdictions` supports `state` and `municipality` levels, [`0002`](../../../../database/migrations/0002_global_national.sql) line 135)?

## 2. Privacy and data protection

**Facts.** Personal data by class: [01 §4](../../01-system-and-data-inventory.md#4-personal-data-by-data-class). Automatic retention exists only for observations (90 days default) (C-31, C-45). DSR deadlines enforced, fulfilment manual (C-41, C-42). AI prompts and outputs stored without a retention round (C-25). `ip_address` column in audit events unused (OD-16).

- **US-2.1 Privacy Act of 1974.** When a federal agency uses THYRON, would any THYRON data set (case files, person-level observations, legal-authorisation subject scopes, user records) be a "system of records" retrieved by a personal identifier, requiring a system of records notice, and would THYRON as contractor be bound through the contract? Would an E-Government Act of 2002 privacy impact assessment be required for the agency's use?
- **US-2.2 Agency records.** Are records a federal agency creates in THYRON "agency records" under the Federal Records Act and FOIA (see §6)?
- **US-2.3 State comprehensive privacy laws.** Do the state consumer privacy statutes (for example the California Consumer Privacy Act as amended by the California Privacy Rights Act, and the Virginia, Colorado, Connecticut, Texas and other state acts) apply to THYRON (a) as a service provider or processor to enterprise, agency and NGO customers, and (b) when the customer is a government entity? Counsel is asked which statutes apply, whether any exempt government entities, and whether such an exemption extends to THYRON as the government's contractor.
- **US-2.4 Public posts.** Do those statutes' carve-outs for publicly available information cover observations collected from public posts and news ([01 §4.8](../../01-system-and-data-inventory.md#48-monitoring-events-and-observations-monitoring_events-observations)), and do they still cover them once the observation is linked to a named subject in a person-level task?
- **US-2.5 State public-sector privacy laws.** Do state laws governing state agencies' own handling of personal information (for example California's Information Practices Act) apply to state-government customers' use, and do they bind THYRON by contract?
- **US-2.6 Data subject requests.** Given that government customers may be exempt from consumer-privacy rights, what request types (`access`, `rectification`, `erasure`, `restriction`, `portability`, `objection` — the system's list) are actually owed in the US and by whom? Is manual fulfilment acceptable at launch (OD-09)?
- **US-2.7 Retention.** Are the 22 §4 default periods and the as-built behaviour (only observations deleted automatically) compatible with state data-minimisation and retention obligations for enterprise customers, and with records schedules for government customers (§6)?
- **US-2.8 FTC Act.** Could statements THYRON makes about privacy, security, residency or AI (for example "no agent can publish", "data stays in the US") be assessed under Section 5 of the Federal Trade Commission Act and state unfair and deceptive practices laws, and which current statements in the specification need qualification before external use?

## 3. First Amendment, government speech and monitoring of public speech

**Facts.** Government customers publish through their own verified official accounts after second-person approval (PA-2). Monitoring modules collect public posts and news at topic level, and at person level only under a recorded, two-person-verified authorisation (PA-4, PA-5). Responses to threats may include "platform reporting of impersonation", performed by people, never by agents ([19 §3](../../../spec/19-intelligence-modules.md)). No comment-moderation or user-blocking feature exists (connectors publish, look up and delete the customer's own posts only, [ADR-0031 decision 9](../../../spec/adr/0031-publishing-engine.md)). The `enquiry_reply` task drafts replies to the public, published only after approval ([`0017`](../../../../database/migrations/0017_ai_orchestration_content.sql) line 79). Collectors are not built.

- **US-3.1 Monitoring public speech.** Does monitoring of public posts by a federal, state or local government customer — by topic, by narrative, and by named person — raise First Amendment concerns (for example a chilling effect on speech or association), and do the answers differ for law-enforcement, intelligence, regulatory and communications uses?
- **US-3.2 Fourth Amendment.** Does person-level collection of public information, retained and linked in a case, raise Fourth Amendment questions (for example aggregation of public information), and does the answer bear on what the `legal_authorisations` record should contain for US customers ([01 §4.9](../../01-system-and-data-inventory.md#49-legal-authorisations-legal_authorisations))?
- **US-3.3 Government speech and state action.** Are posts published by government customers through THYRON government speech, and does any THYRON feature (present or planned engagement features) put a government customer at risk of state-action claims (for example by deleting or hiding public replies)? Engineering notes that no such feature exists today.
- **US-3.4 Government requests to platforms.** If a government customer uses THYRON's threat-detection outputs to ask a platform to remove content (impersonation, disinformation), are there First Amendment limits on such requests that THYRON's workflow (incident actions, alert triage) should record or prevent?
- **US-3.5 Journalists.** Media monitoring of named journalists as individuals is not a media-monitoring task and needs a case and an authorisation ([19 §5](../../../spec/19-intelligence-modules.md)). Do federal or state protections for journalists or newsgathering (engineering is unsure whether, for example, the Privacy Protection Act of 1980 or state shield laws are relevant to monitoring rather than searches) affect such cases?
- **US-3.6 State and local surveillance-technology laws.** Do state statutes or local ordinances requiring approval, use policies or public reporting before a government acquires surveillance technology (for example San Francisco Administrative Code Chapter 19B, New York City's Public Oversight of Surveillance Technology (POST) Act, and similar ordinances in other cities) cover THYRON's monitoring modules, and must THYRON supply information (data flows, retention, access) for such approvals?
- **US-3.7 Social media monitoring rules.** Are there federal or state laws, or agency policies, specifically governing government or law-enforcement monitoring of social media that would apply? Engineering does not know which exist in the states to be served.
- **US-3.8 Stored communications.** If any source is non-public (`partner_feed`, `citizen_submission`, `internal_report`), could the Electronic Communications Privacy Act, including the Stored Communications Act, or state wiretap and interception laws be relevant? Engineering is unsure whether these apply to anything THYRON does, since collectors are not built and connectors use only official APIs.

## 4. Criminal-justice data: CJIS

**Facts.** `crime_intel` supports authorised law-enforcement and regulatory bodies ([19 §4](../../../spec/19-intelligence-modules.md)). Cases, findings and evidence are stored in the shared cloud in `us-east-1` unless a dedicated or private deployment is registered; THYRON staff roles have no access to case data, but infrastructure administrator roles exist (01 §3); AI summaries exclude named-individual tasks and un-anonymised personal data (C-24); no just-in-time access workflow (C-08).

- **US-4.1** Would data entered into crime-intelligence cases by a criminal-justice agency constitute criminal justice information (CJI) under the FBI CJIS Security Policy, including where it was collected from public sources?
- **US-4.2** If so, what would the CJIS Security Policy and the agency's CJIS agreements require of THYRON and its subprocessors (for example personnel screening of THYRON and cloud staff with logical or physical access, advanced authentication, encryption standards, audit, incident reporting, and the hosting environment), and could the shared-cloud mode be used at all?
- **US-4.3** Would the CJIS Security Addendum need to be signed by THYRON personnel, and does sending any case-related text to an AI provider (today excluded for named-individual tasks and personal data, but not for content items) raise CJIS issues?
- **US-4.4** Do state criminal-history and intelligence-file rules (for example 28 CFR Part 23 for criminal intelligence systems operating with certain federal funding, and state equivalents) apply to case files, with requirements on criminal predicate, review and purge periods that differ from THYRON's retention defaults? Engineering is unsure whether Part 23 applies to any intended customer.

## 5. Evidence and the court export

**Facts.** SHA-256 at intake; immutable evidence rows; hash-chained custody events with actor, reason and observed hash; integrity failures refused and declared; the court export re-hashes every object, appends an `exported` custody event per item, records a manifest hash, and is verifiable on a clean machine with a standard-library Python script (PA-6; C-34, C-36; [`verify_case_export.py`](../../../../packages/contracts/tools/verify_case_export.py)). Not built: tenant-key signature, nightly verification, object lock in the API path (C-35, C-37; OD-08).

- **US-5.1 Federal Rules of Evidence 901 and 902.** Could the export support authentication under FRE 901(b)(9) (process or system producing an accurate result), or self-authentication by certification under FRE 902(13) (records generated by an electronic process or system) or 902(14) (data copied from an electronic device, storage medium or file, authenticated by a process of digital identification such as a hash value)? Who at the customer or THYRON would be the "qualified person" to certify, and what would they need from THYRON (documentation of the hashing and custody process, the verification script)?
- **US-5.2 State rules.** Do state evidence codes in the states to be served have equivalents, and do any require more (for example a digital signature or a specific hash standard)?
- **US-5.3 Weight.** Would the unbuilt items (signature by the tenant's key, object lock in the API path, nightly chain verification) be likely to matter to admissibility or weight, and should any be built before `evidence` is sold (OD-08)?
- **US-5.4 Business records and hearsay.** Are AI-assisted findings (`ai_assisted`, released by a second person) or AI summaries business records, opinion, or neither, and what must be disclosed about AI involvement?
- **US-5.5 Discovery and disclosure.** In criminal matters, would the case file, authorisation record, audit trail and custody log be subject to disclosure obligations (for example under Federal Rule of Criminal Procedure 16 and *Brady v. Maryland*), and must THYRON's export cover them on request?
- **US-5.6 Preservation.** Do civil preservation duties (Federal Rule of Civil Procedure 37(e)) bear on THYRON's automatic deletion of observations, and is the legal-hold feature (C-43) adequate for litigation holds?

## 6. Public records, FOIA and records retention

**Facts.** Government customers' drafts, AI outputs, approvals, publications, observations, cases and audit are held in THYRON. Observations are deleted or anonymised at retention; other classes are kept until manual deletion (C-31, C-45). Export in JSON Lines with manifest (C-49). Retention policies are never retroactive and never changed (C-44).

- **US-6.1** Are records federal agencies create or receive in THYRON federal records under the Federal Records Act, and do NARA records schedules (including General Records Schedules) govern their retention and disposal instead of THYRON's defaults? Is THYRON's automatic deletion of observations an "unlawful or accidental removal" risk to be reported?
- **US-6.2** Are such records reachable by FOIA requests and, for state and local customers, by state public records laws, and must THYRON be able to search and export them on request beyond the full-tenant export?
- **US-6.3** Are posts published on government official accounts, corrections and withdrawal notices records that must be retained (for example the publication ledger, kept 7 years by default per [22 §4](../../../spec/22-data-governance.md), not enforced)?
- **US-6.4** Could THYRON's contract, pricing, security documentation and this pack be disclosed under FOIA or state public records laws when held by a customer, and what exemptions and markings apply?

## 7. Accessibility: Section 508 and ADA Title II

**Facts.** No web interface exists yet; the specification's target is WCAG 2.2 AA with an audit before M12 (C-55; OD-17). Published posts are text only; alternative text and captions are specified, not built (C-56).

- **US-7.1** Do Section 508 of the Rehabilitation Act and the ICT accessibility standards (36 CFR Part 1194) apply to federal agencies' procurement and use of THYRON, and what conformance documentation (for example an Accessibility Conformance Report) is expected?
- **US-7.2** Does the Department of Justice's ADA Title II rule on the accessibility of web content and mobile apps of state and local governments (2024) apply to (a) content state and local government customers publish through THYRON and (b) THYRON's interface used by their staff, and from which compliance date for each customer size?
- **US-7.3** Do state accessibility laws for state agencies' ICT procurement add requirements?

## 8. Procurement security: FedRAMP, StateRAMP and others

**Facts.** Shared cloud on AWS in `us-east-1`/`us-west-2`; dedicated, private and hybrid modes; controls C-01 to C-08; penetration test and load test release gates not passed ([13 §9](../../../spec/13-acceptance-tests.md)).

- **US-8.1** Is FedRAMP authorisation required before federal agencies may use THYRON's vendor-operated modes, at which impact level, and does that constrain the hosting region or provider (for example to a government-community region)?
- **US-8.2** Do state programmes (for example StateRAMP and Texas's TX-RAMP; counsel to confirm current programme names and scope) apply to state and local customers?
- **US-8.3** Do DoD requirements (the Cloud Computing Security Requirements Guide, CMMC) apply to any intended customer? Engineering is unsure whether defence customers are in scope.
- **US-8.4** Do supply-chain provisions (for example Section 889 of the FY2019 National Defense Authorization Act, FAR 52.204-23 and 52.204-25) require representations about THYRON's components and subprocessors?

## 9. Elections and political communications

**Facts.** All posts carry the campaign's attribution; paid campaigns must carry a sponsor disclosure (C-18); no machine checks of election rules (C-19; OD-11). Political organisations are customers (D-12), barred from intelligence and evidence modules with enhanced vetting (D-13), with an optional paid own-mention add-on limited to their own approved terms, consenting candidates' names and their own published content (D-14, D-14a) (C-10, C-11). AI-generated text carries a disclosure label (C-18).

- **US-9.1** For political-organisation customers, do the Federal Election Campaign Act and FEC disclaimer rules (11 CFR 110.11) apply to posts published through THYRON, and is the campaign `attribution_statement` and `sponsor_disclosure` structure adequate to carry the required disclaimers? Do state disclaimer laws for online political advertising add requirements?
- **US-9.2** Do state laws requiring disclosure of AI-generated or synthetic content in political communications apply to AI drafts published by political customers, and is the disclosure label sufficient?
- **US-9.3** Does the prohibition on contributions and expenditures by foreign nationals (52 U.S.C. § 30121) bear on THYRON providing services, or the own-mention add-on, to US campaigns, depending on THYRON's ownership and incorporation (OD-02)? Are services at less than market value a contribution?
- **US-9.4** For government customers, do federal and state restrictions on using public resources for campaign activity, and the Hatch Act for federal employees, bear on communications published during election periods, and should THYRON enforce any election-period rule (OD-11)?
- **US-9.5** Is the candidate `consent_ref` (free text) sufficient for monitoring a candidate's name under the add-on (X-30, OD-12)?
- **US-9.6** Do platform political-advertising policies (for example authorisation of political advertisers) require THYRON to verify a political customer's status before publishing paid campaigns? (Overlaps X-12.)

## 10. Minors: COPPA and state laws

**Facts.** No age or minor-status field; monitoring may collect public posts by or about minors; THYRON is not offered to children ([01 §5](../../01-system-and-data-inventory.md#5-categories-that-do-not-exist-in-the-data-model)).

- **US-10.1** Is the Children's Online Privacy Protection Act (and its rule, 16 CFR Part 312) relevant to THYRON at all, given that THYRON is not directed to children and does not collect from children through its own service, but may collect children's public posts through monitoring? Engineering is unsure whether it applies.
- **US-10.2** Do state laws on minors' data (for example age-appropriate design codes or minors' social media laws) reach monitoring of public posts or case records about minors?
- **US-10.3** Do juvenile-records confidentiality rules affect crime-intelligence cases or evidence involving minors, and should need-to-know grants or retention differ?

## 11. Biometrics

**Facts.** No biometric processing, field or template; face recognition excluded by specification only; evidence, observation and media files may contain images, audio or video of people ([01 §5](../../01-system-and-data-inventory.md#5-categories-that-do-not-exist-in-the-data-model)).

- **US-11.1** Does storing, hashing, exporting or AI-describing a copy of images or recordings of people (without face or voice recognition) fall under the Illinois Biometric Information Privacy Act, the Texas Capture or Use of Biometric Identifier Act, Washington's biometric identifiers statute, or state comprehensive-privacy definitions of biometric data?
- **US-11.2** Do local bans or limits on government use of face recognition (for example under San Francisco Administrative Code Chapter 19B) mean THYRON must contractually prohibit customers from running face recognition on exported evidence, or only from doing so in THYRON?

## 12. Data breach notification

**Facts.** THYRON notifies customers within 24 hours of confirming a personal-data breach and within 1 hour of a SEV1/SEV2 declaration ([23 §5.3](../../../spec/23-operations.md)); evidence integrity failures are declared as `data_breach` incidents (C-34).

- **US-12.1** Which state breach notification statutes apply to THYRON as a service provider and to each customer category (including whether any cover state agencies), and what notice must THYRON give the customer and by when?
- **US-12.2** For federal customers, what do FISMA and OMB breach-response policy require of a contractor?
- **US-12.3** Does the Cyber Incident Reporting for Critical Infrastructure Act of 2022 (CIRCIA) apply to THYRON or to critical-infrastructure enterprise customers' incidents involving THYRON, and from when?
- **US-12.4** Would a CJIS-covered customer impose its own incident-reporting terms (§4)?

## 13. AI rules for government use and disclosure

**Facts.** PA-3; AI never decides, publishes, releases a finding or verifies a source; outputs reviewed by people; disclosure label; provider Anthropic configured by region (C-20 to C-25); X-19 to X-22.

- **US-13.1** Do the current OMB memoranda on federal agencies' use and acquisition of AI (counsel to confirm which are in force) classify any THYRON use (AI-assisted findings in crime-intelligence cases, AI summaries of public posts, AI-drafted replies to the public) as high-impact or rights- or safety-impacting, with duties (inventories, impact assessments, human oversight, notice, opt-out) for the agency that THYRON must support?
- **US-13.2** Do state laws on AI (for example the Colorado Artificial Intelligence Act; counsel to confirm effective date and scope), or state laws on government agencies' use of AI, apply to THYRON or its customers?
- **US-13.3** Are there federal or state rules on disclosure of AI-generated content in government communications beyond election content (US-9.2)?
- **US-13.4** What must the AI provider contract say for US government customers (no training, retention, US processing, government data access, FedRAMP status of the provider) (X-22)?

## 14. Export controls and sanctions (US-specific aspects of X-08 to X-11)

**Facts.** THYRON includes intelligence and monitoring capabilities and cryptography; sovereign and customer-operated deployments abroad receive signed offline releases; no screening is built (OD-05).

- **US-14.1** What is THYRON's classification under the Export Administration Regulations (15 CFR Parts 730–774), including Category 5 Part 2 (information security) and any controls on surveillance or monitoring software, and could any module be subject to the International Traffic in Arms Regulations? Engineering is unsure whether ITAR could be relevant.
- **US-14.2** Do EAR end-use and end-user controls (for example on military, intelligence or human-rights-sensitive end users) restrict sales of the intelligence modules to particular foreign governments?
- **US-14.3** What OFAC sanctions screening is required before each contract and each release delivery, and how should a sanctions designation of an existing customer be handled given disconnected sovereign sites (X-10, OD-13)?

## 15. Contract and procurement terms

**Facts.** Recommended contract set, data ownership, exit and deletion, licence grace (30 days), cancellation lists, renew-by dates, suspension and termination rights for misuse (X-23 to X-27; C-49 to C-52).

- **US-15.1** Do the Anti-Deficiency Act and federal and state rules on automatic renewal, open-ended obligations and indemnification by the government limit the 30-day post-term grace period, liability caps, or indemnities in THYRON's licence?
- **US-15.2** Which FAR (and agency supplement) clauses would flow down for federal contracts, and do FAR provisions on commercial supplier agreements make any of THYRON's standard licence terms unenforceable against the federal government (for example governing law, automatic renewal, unilateral changes, indemnification)?
- **US-15.3** May THYRON suspend a government customer's intelligence modules within 10 minutes for suspected misuse ([19 §9](../../../spec/19-intelligence-modules.md)), and must the contract define the process, notice and appeal?
- **US-15.4** For state and local customers, do state constitutional or statutory limits on indemnities, limitation of liability, choice of law or arbitration apply?
