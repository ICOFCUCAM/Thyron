# 03 — Cross-jurisdiction issues for counsel

[← Legal review pack](README.md)

Questions that arise in every jurisdiction where THYRON is launched, or that concern the platform as a whole. Each gives the relevant facts and where they are. The questions are neutrally worded and are not legal conclusions; where engineering is unsure whether a topic applies, it says so. Country-specific questions are in [jurisdictions/](jurisdictions/TEMPLATE/README.md).

Question IDs: **X-nn**. Counsel's answers are recorded in the sign-off record of the jurisdiction concerned, or, for platform-wide questions, in the first jurisdiction's record with a cross-reference.

---

## 1. International transfers and data residency per national environment

**Facts**

- Each national environment records its data region, processing regions, AI processing regions and a cross-border transfer setting: `prohibited` (default), `with_safeguards` or `permitted` ([`0014_national_configuration_engine.sql`](../../database/migrations/0014_national_configuration_engine.sql) lines 105–111). Residency is fixed once the environment has been active ([ADR-0026 decision 5](../spec/adr/0026-national-configuration-engine.md)).
- Every deployment registration records storage, processing, backup, access and AI processing locations and an optional `transfer_mechanism` text; the database checks them against the customer's national configuration ([ADR-0035 decision 2](../spec/adr/0035-hybrid-infrastructure-and-sovereign-delivery.md); [`0023_deployments_portability.sql`](../../database/migrations/0023_deployments_portability.sql) lines 47–59).
- Terraform refuses a deployment whose locations fall outside its allowed lists, and requires a vendor-operated deployment to keep a backup outside its data locations ([ADR-0035 decision 1](../spec/adr/0035-hybrid-infrastructure-and-sovereign-delivery.md)). The US production stack stores data in `us-east-1`, backs up to `us-west-2`, and allows access and AI processing in `us` ([`prod/main.tf`](../../infra/terraform/environments/prod/main.tf)).
- An AI task runs only if its configured provider region is one of the environment's AI processing regions ([ADR-0029 decision 2](../spec/adr/0029-ai-orchestration-and-content-studio.md)). The region value is THYRON's configuration (`AI_PROVIDER_REGION`); the provider's actual processing location depends on its terms.
- The specification says hybrid deployment "does not by itself establish legal data residency or sovereign control" ([22 §6](../spec/22-data-governance.md)), and that support access from outside the registered jurisdiction is disabled for tenants that require in-jurisdiction support. The latter was not found as a mechanism in the code; the registration records only `vendor_access` (`standing`, `just_in_time`, `none`).
- THYRON staff (super administrators, platform operators, commercial administrators) may be located anywhere; their database roles have no access to customer content, but they see the customer list, contracts and licences ([ADR-0025](../spec/adr/0025-global-control-plane-staff-access.md), [ADR-0027 decision 5](../spec/adr/0027-tenant-management-and-membership-authority.md)).

**Questions**

- **X-01.** For each launch jurisdiction, which movements of data in this design are "transfers" in law: backups to a second region, administrative access from another country, AI processing by a provider, THYRON staff reading commercial records, the social platforms' own processing of published posts and OAuth data?
- **X-02.** Where a transfer mechanism is needed, what must the registration's `transfer_mechanism` record, and is a free-text record sufficient evidence?
- **X-03.** Does a second-region backup inside the same country raise any issue where a government customer requires in-state or in-province storage? (Sub-national residency is not modelled separately; the environment has one `data_region`.)
- **X-04.** Is the AI region check (configured value against the environment's allowed list) an adequate basis for representing to customers where AI processing occurs, or must the representation rest on the provider's contract?

## 2. Hybrid, customer-operated and sovereign deployments

**Facts**

- Four technical modes (shared cloud, dedicated cloud, private, hybrid) map to three commercial models; the sovereign edition is dedicated or private, contract-approved, with customer keys; customer-operated, hybrid and sovereign deployments give THYRON no standing access ([10 §1](../spec/10-deployment-infrastructure.md); [ADR-0035 decision 2](../spec/adr/0035-hybrid-infrastructure-and-sovereign-delivery.md)).
- Sovereignty has four dimensions (data, operational, legal, technical); the on-site kit (`verify-site`) reports each as declared, observed, verified or needing a person, and "legal sovereignty is never a software pass" ([10 §6.1](../spec/10-deployment-infrastructure.md); [ADR-0035 decision 8](../spec/adr/0035-hybrid-infrastructure-and-sovereign-delivery.md)).
- In a customer-operated deployment THYRON is "normally neither [controller nor processor] for production data" ([22 §3](../spec/22-data-governance.md)).

**Questions**

- **X-05.** In each deployment mode, what is THYRON's legal role (controller, processor, service provider, software vendor only) for customer data, and what follows for contract terms and incident duties?
- **X-06.** Which foreign laws could compel THYRON, as a company in its (still undecided, O-10) home jurisdiction, to disclose customer data or stop service, and does that bear on what THYRON may say about the "legal sovereignty" dimension?
- **X-07.** What may THYRON's marketing and contracts say about sovereignty and residency, given that the kit never reports legal sovereignty as a pass?

## 3. Export controls, sanctions and end-use

**Facts**

- THYRON sells intelligence capabilities (public-source intelligence, threat detection, crime-intelligence support, evidence management) to governments, including national and sovereign deployments in any country ([00 §1](../spec/00-executive-summary.md), [11 §5.4–5.5](../spec/11-commercial-architecture.md)).
- Risk RSK-013 names export-control and sanctions exposure; the mitigation is "sanctions and end-user screening before contract; export classification of intelligence modules; board approval for national contracts" ([25](../spec/25-risk-register.md)). Customer vetting with sanctions screening is a programme control ([21 §7](../spec/21-threat-model.md)). **No sanctions screening, export classification or end-use record was found in the code or migrations.** Enhanced vetting is recorded only for political organisations (`vetting_level`, [`0009`](../../database/migrations/0009_customer_category_rules.sql)).
- Releases are signed bundles delivered offline or by controlled transfer; licence files work offline; cancellation reaches a disconnected site only with an update or a renew-by date, and perpetual and sovereign licences carry no renew-by date ([ADR-0035 decisions 4–6](../spec/adr/0035-hybrid-infrastructure-and-sovereign-delivery.md)).
- The software includes cryptographic functions (TLS, SHA-256 hashing, Ed25519 signatures, HSM signing) ([`packages/release-tools`](../../packages/release-tools/README.md)).

**Questions**

- **X-08.** What is the export classification of THYRON as a whole and of each intelligence module (in THYRON's home jurisdiction, the United States as first market, and any jurisdiction from which releases are shipped)? Do the cryptographic functions affect it?
- **X-09.** What sanctions and end-user screening must happen before a contract, at each release delivered to a customer-operated or sovereign site, and on a change of the customer's ownership or status?
- **X-10.** If a customer becomes sanctioned, or an export authorisation is withdrawn, what must THYRON do, and is the cancellation-list mechanism (which cannot reach a site that takes no updates) adequate? Does the absence of a renew-by date for sovereign and perpetual licences matter here?
- **X-11.** Do human-rights due-diligence expectations for sellers of surveillance-capable technology apply, and should the vetting record capture an end-use statement (specified in 21 §7 but not built)?

## 4. Platform terms of service and API terms

**Facts**

- Connectors use only each platform's official API, configured from THYRON's own developer registration; nothing is scraped; the platform must be made available by THYRON and by the national environment ([ADR-0028 decision 7](../spec/adr/0028-account-control-plane-and-credential-vault.md); [04 §7](../spec/04-accounts-connectors-publishing.md)). No platform is configured in the repository.
- Monitoring source types include `official_platform_api`, `public_social_post`, `public_web`, `news_media`, `licensed_feed`, `partner_feed`, `internal_report` and `citizen_submission`; each source records its `access_terms` (at least five characters, free text) ([`0006`](../../database/migrations/0006_intelligence.sql) line 40; [ADR-0032 decision 2](../spec/adr/0032-monitoring-and-analytics.md)). Collectors are not built.
- Government and law-enforcement monitoring is a stated use ([19 §2–4](../spec/19-intelligence-modules.md)). The platforms' developer policies are not reproduced in the repository.
- Withdrawn posts are deleted through the platform where it allows; otherwise the receipt is marked `unsupported` for a person to act ([ADR-0031 decision 8](../spec/adr/0031-publishing-engine.md)).

**Questions**

- **X-12.** For each target platform, do its developer and API terms permit (a) publishing on behalf of a government or political customer, (b) monitoring of public posts by or for a government, law-enforcement or intelligence user, (c) storing post content for 90 days or longer, (d) use of platform data in a case or as evidence, (e) AI processing of platform content? (The repository holds no platform terms; engineering has not assessed them. Counsel should answer per platform and per developer programme.)
- **X-13.** Is a free-text `access_terms` entry by the customer's administrator an adequate control, or should THYRON maintain a reviewed register of permitted uses per source type and platform?
- **X-14.** Who is party to the platform terms when a customer connects its account: the customer, THYRON as developer, or both? What follows if a platform suspends THYRON's developer registration?
- **X-15.** For `citizen_submission` and `internal_report` sources, which are not public, what notices or bases are needed, and should they be handled as restricted personal data rather than public-source intelligence (19 §4 requires that distinction)?

## 5. Legal roles, subprocessors and THYRON's own access

**Facts.** The specification's planning roles: THYRON processor for customer data and controller for THYRON staff, commercial and national configuration data ([22 §3](../spec/22-data-governance.md)). Configured parties are listed in [01 §2.3](01-system-and-data-inventory.md#23-subprocessors-and-external-recipients-as-configured). No subprocessor contract or DPA is in the repository; the Data Processing Agreement is one of 14 recommended contract documents ([11 §9.1](../spec/11-commercial-architecture.md)). THYRON can suspend a tenant's intelligence modules within 10 minutes, independently of the customer's administrators ([19 §9](../spec/19-intelligence-modules.md); [21 §7 control 4](../spec/21-threat-model.md)), and alerts on volume go to THYRON compliance ([21 §7 control 3](../spec/21-threat-model.md)).

**Questions**

- **X-16.** Does THYRON's monitoring of customers' use for misuse (volume alerts to THYRON compliance, pattern review of case openings, suspension rights) change its role from processor to controller for any data, or require a separate basis or contract term?
- **X-17.** Which of the parties in 01 §2.3 must be disclosed to customers as subprocessors, and with what flow-down terms? Are social platforms recipients chosen by the customer rather than THYRON's subprocessors?
- **X-18.** What may the annual transparency report (21 §7 control 6) contain without breaching customer confidentiality or, for government customers, any secrecy obligation?

## 6. AI: general questions

**Facts.** AI drafts, checks and summarises; it never publishes, verifies a source, releases a finding, verifies an authorisation or takes custody actions; every result is reviewed by a person ([ADR-0029](../spec/adr/0029-ai-orchestration-and-content-studio.md); [19 G-10](../spec/19-intelligence-modules.md)). AI text is disclosed with a configurable label on publication ([ADR-0031 decision 10](../spec/adr/0031-publishing-engine.md)). AI-drafted findings are marked `ai_assisted` and need a person's release; AI "never identifies a person as a suspect on its own output" ([19 §4](../spec/19-intelligence-modules.md); [ADR-0033 decision 3](../spec/adr/0033-cases-evidence-and-court-export.md)). The provider's no-training and retention commitments are contractual and not in the repository ([22 §8](../spec/22-data-governance.md)).

**Questions**

- **X-19.** In each jurisdiction, do rules on government use of AI (inventories, impact assessments, risk classification, human oversight, notice to affected persons) apply to THYRON's customers or to THYRON as supplier, and which features would be in scope (AI summaries of public posts; AI-assisted findings in criminal-intelligence cases; AI-drafted enquiry replies to the public)?
- **X-20.** Is the default disclosure label ("Prepared with AI assistance and reviewed by people") adequate wording, and must disclosure also appear on internal outputs (findings, briefings) or on AI-drafted replies to members of the public?
- **X-21.** Does any AI feature amount to automated decision-making about individuals in law, given that findings and alert triage are human decisions?
- **X-22.** What must the AI provider contract contain (no training, retention, location, subprocessing, government-access requests), and may RESTRICTED data (22 §2) be sent at all? (As built, observations flagged as personal data are excluded from AI summaries unless anonymised; content items and briefs are sent.)

## 7. Contract terms

**Facts.**

- Recommended contract set: Master Services Agreement, Software Licence, SoW, Implementation and Acceptance, **Data Processing Agreement**, Security and Data Residency, SLA, Maintenance and Support, Infrastructure and Hosting, Training, Change Control, BC/DR, Audit and Compliance, **Exit and Transition Assistance** ([11 §9.1](../spec/11-commercial-architecture.md)).
- Customers keep ownership of their data; THYRON keeps its IP; no training of general-purpose models on confidential customer data without a separate basis and permission ([11 §10](../spec/11-commercial-architecture.md)). Liability caps are a mitigation of RSK-030 ([25](../spec/25-risk-register.md)).
- Exit: export within 30 days (10 business days under 1 TB), deletion of live data within 30 days of confirmed receipt, backups expiring within their retention ([22 §9](../spec/22-data-governance.md); NFR-PO-03–04). Export and the deletion clock are built; verified deletion and a deletion certificate are not ([ADR-0035](../spec/adr/0035-hybrid-infrastructure-and-sovereign-delivery.md)).
- **Licence grace and cancellation (owner decision D-23).** A subscription keeps working for 30 days after its term ends, with a warning, keeping only what was running; from day 31 it is refused. A signed, numbered cancellation list of suspended and terminated licences ships with every release and update; a listed licence is refused from the entry's effective date with no grace period. A contract may set a renew-by date for a subscription (never for perpetual or sovereign licences); a fully disconnected site that takes no update "can only be stopped through the contract" ([ADR-0035 decisions 5–6](../spec/adr/0035-hybrid-infrastructure-and-sovereign-delivery.md); [`0024_licence_grace_period.sql`](../../database/migrations/0024_licence_grace_period.sql); [`21_licence_grace.sql`](../../database/tests/21_licence_grace.sql)).
- THYRON may terminate for misuse under the licence restrictions ([11 §10.5](../spec/11-commercial-architecture.md); [19 §9](../spec/19-intelligence-modules.md)). Government customers may require audit, interoperability, escrow, continuity or public procurement rights ([11 §10.5](../spec/11-commercial-architecture.md)).

**Questions**

- **X-23.** What must the DPA contain in each launch jurisdiction, and do the 22 §5 timelines (THYRON assistance within 5 business days; customer fulfilment within 30 days) fit the statutory periods?
- **X-24.** Are the 30-day grace period, the cancellation list and the renew-by date enforceable as drafted in each jurisdiction, in particular against a government customer, and is a 30-day continuation after expiry consistent with public procurement rules on contract term and payment?
- **X-25.** Is the refusal of a cancelled licence "with no grace period" consistent with continuity obligations a government customer may impose (for example for emergency communications), and with any statutory right of the customer to its data?
- **X-26.** What should the contract say about evidence, cases and legal holds at exit: export is complete, holds in force are listed, not removed; who keeps held data after the 30-day deletion clock?
- **X-27.** How should the liability, indemnity and insurance terms treat misuse by a customer of monitoring or crime-intelligence features, and THYRON's right to suspend modules within 10 minutes?

## 8. What counsel's approval of a jurisdiction profile means in the system

**Facts.**

- Ten profile types exist: `election`, `political_advertising`, `campaign_finance`, `privacy`, `data_protection`, `platform_rules`, `accessibility`, `records`, `intelligence_law`, `evidence` ([`0002`](../../database/migrations/0002_global_national.sql) line 148). Approval records counsel's name (`reviewed_by`, free text) and supersedes the earlier approved version ([ADR-0026 decision 4](../spec/adr/0026-national-configuration-engine.md)).
- The database **uses** two profile types as gates: an approved `data_protection` profile to activate an environment; an approved `intelligence_law` profile to make authorisation-requiring modules available ([`0014`](../../database/migrations/0014_national_configuration_engine.sql) lines 282, 359).
- The profile's `rules` JSON is stored and versioned, but **no code was found that evaluates its contents** (for example election-period restrictions or political-advertising rules against a post). [09 §3](../spec/09-governance-compliance.md) describes a compliance engine with "configurable checks" for election rules, political advertising, campaign finance, privacy, platform rules, accessibility and records; as built, the enforced political-advertising control is the campaign attribution and the sponsor disclosure for paid campaigns ([`0005`](../../database/migrations/0005_accounts_content_publishing.sql) line 265). The advisory compliance agent can check content but cannot block or publish ([ADR-0016](../spec/adr/0016-compliance-agent-reinstated-as-advisory-only.md)).

**Questions**

- **X-28.** Given that most profile rules are not machine-enforced, what should an approved profile record, and what may THYRON tell customers about it? (09 §3: "The system must not claim legal compliance simply because a configuration profile has been selected.")
- **X-29.** Should counsel's identity on the profile be more than a free-text name (for example a reference to the signed record in the jurisdiction folder)?

## 9. Platform-wide policy choices already made by the owner

**Facts.**

- All six customer categories are adopted, political organisations included (D-12). Political organisations are barred from the intelligence and evidence modules and need enhanced vetting (D-13; [`0009`](../../database/migrations/0009_customer_category_rules.sql); [`06_customer_category_rules.sql`](../../database/tests/06_customer_category_rules.sql)). A paid own-mention add-on can be switched on per political organisation by THYRON administration, limited to the organisation's own approved terms, candidates' names only with a recorded consent reference, and its own published content (D-14, D-14a; [`0011`](../../database/migrations/0011_political_own_mention_addon.sql), [`0012`](../../database/migrations/0012_own_communications_coverage.sql); [`08_own_mention_addon.sql`](../../database/tests/08_own_mention_addon.sql)). See [17](../spec/17-decisions-log.md).
- Prohibited whatever the contract says: covert influence, fabricated identities, artificial engagement, unlawful mass surveillance, individual voter or persuasion profiling, targeting journalists, opposition figures or the customer's own staff without legal basis ([19 §9](../spec/19-intelligence-modules.md); [21 §7](../spec/21-threat-model.md)).
- Other categories' module rules (O-15) are not defined; `crime_intel` is not restricted by tenant type except for political organisations ([19 §13](../spec/19-intelligence-modules.md)).

**Questions**

- **X-30.** Does the own-mention add-on's coverage of a candidate's name require more than a consent reference (form of consent, withdrawal, the candidate's own rights over the observations)?
- **X-31.** Are there jurisdictions where offering any service to political organisations, or the add-on, would require registration, reporting, or would conflict with election-period rules? (Asked per jurisdiction in the template, §10.)
- **X-32.** Should `crime_intel` be restricted contractually or by tenant type to bodies with a legal mandate (law enforcement, regulators), and how should THYRON verify that mandate?

## 10. Breach notification: THYRON's own commitments

**Facts.** As processor, THYRON notifies the customer without undue delay and within 24 hours of confirmation of a personal-data breach; affected customers are notified of SEV1/SEV2 incidents within 1 hour of declaration; as controller THYRON notifies the regulator itself ([23 §5.3](../spec/23-operations.md)). An evidence integrity failure is declared automatically as a SEV2 `data_breach` incident in the customer's tenant ([ADR-0033 decision 6](../spec/adr/0033-cases-evidence-and-court-export.md)). The notifications service is not built.

**Questions**

- **X-33.** Are the 24-hour and 1-hour commitments compatible with every launch jurisdiction's deadlines for the customer, and should the contract state them?
- **X-34.** Is an evidence integrity failure (hash mismatch) a "breach" in law in every case, or only where there is unauthorised access or alteration? (The system labels it `data_breach` by design.)
