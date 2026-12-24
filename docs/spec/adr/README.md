# Architecture decision records

[← Specification index](../README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-ADR |
| Version | 1.0 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-21 |

Each ADR records one decision in Michael Nygard's format (Status, Context, Decision, Consequences), with references added. Once an ADR is accepted, only its status changes. A later decision supersedes it with a new ADR.

## Numbering

ADR-00NN normally records reconciliation item R-NN of the [register](../README.md). There are two exceptions, which keep the numbers the migrations already cite:

- R-09 is ADR-0003 and R-10 is ADR-0004. ADR-0009 and ADR-0010 are reserved pointers to them.
- R-03 and R-04, whose numbers are therefore taken, are ADR-0022 and ADR-0023.

ADR-0020 records R-20, as migration 0008 cites.

## Statuses

- **Accepted** means the decision is in force. "Owner ratification requested" means the editor decided it to unblock implementation, and the owner should confirm it.
- **Proposed** means a recommendation awaiting the owner's decision; nothing depends on it yet.
- **Superseded** means the ADR named replaces it.

## Index

| ADR | Decision | Register item | Status |
|---|---|---|---|
| [ADR-0001](0001-positioning-institutional-intelligence-and-digital-operations.md) | Positioning: institutional intelligence and digital operations | R-01 | Accepted |
| [ADR-0002](0002-product-name-thyron-and-the-five-editions.md) | Product name THYRON and the five editions | R-02 | Accepted |
| [ADR-0003](0003-organisation-hierarchy-above-workspaces.md) | Organisation hierarchy above workspaces; agencies serve clients through engagements | R-09 | Accepted |
| [ADR-0004](0004-commercial-system-in-the-database.md) | Commercial system: contracts, licences, entitlements, milestones and SLAs in the database | R-10 | Accepted |
| [ADR-0005](0005-one-unified-module-catalogue.md) | One unified module catalogue | R-05 | Accepted |
| [ADR-0006](0006-commercial-deployment-models-mapped-to-technical-modes.md) | Commercial deployment models mapped to technical modes | R-06 | Accepted |
| [ADR-0007](0007-provider-independent-llm-provider-gateway.md) | Provider-independent LLM Provider Gateway | R-07 | Accepted |
| [ADR-0008](0008-agent-list-source-f-s-agents-are.md) | Agent list: source F's agents are current | R-08 | Accepted |
| [ADR-0009](0009-reserved-see-adr-0003.md) | Reserved: see ADR-0003 | R-09 | Superseded by ADR-0003 |
| [ADR-0010](0010-reserved-see-adr-0004.md) | Reserved: see ADR-0004 | R-10 | Superseded by ADR-0004 |
| [ADR-0011](0011-intelligence-modules-specified-and-enforced-in-the.md) | Intelligence modules specified and enforced in the database | R-11 | Accepted |
| [ADR-0012](0012-single-home-for-the-national-implementation-price.md) | Single home for the national implementation price line | R-12 | Proposed |
| [ADR-0013](0013-roadmap-f-s-milestones-govern-engineering.md) | Roadmap: F's milestones govern engineering | R-13 | Accepted |
| [ADR-0014](0014-group-ecosystem-wankong.md) | Group ecosystem (WANKONG) | R-14 | Proposed |
| [ADR-0015](0015-scale-target-1-000-accounts.md) | Scale target 1,000+ accounts | R-15 | Accepted |
| [ADR-0016](0016-compliance-agent-reinstated-as-advisory-only.md) | Compliance agent reinstated as advisory only | R-16 | Accepted |
| [ADR-0017](0017-f-s-api-paths-govern-c-s.md) | F's API paths govern; C's bodies are the contract bodies | R-17 | Accepted |
| [ADR-0018](0018-approvals-record-decisions-review-requests-are-separate.md) | Approvals record decisions; review requests are separate | R-18 | Accepted |
| [ADR-0019](0019-create-the-intelligence-and-analytics-schemas-with.md) | Create the intelligence and analytics schemas with their first tables | R-19 | Accepted |
| [ADR-0020](0020-forced-row-level-security.md) | Row-level security forced, non-owner roles, fail-closed context | R-20 | Accepted |
| [ADR-0021](0021-event-names-f-s-catalogue-governs-transactional.md) | Event names: F's catalogue governs; transactional outbox | R-21 | Accepted |
| [ADR-0022](0022-self-service-saas-plans.md) | Self-service SaaS plans | R-03 | Proposed |
| [ADR-0023](0023-political-organisations-as-customers.md) | Political organisations as customers | R-04 | Accepted (D-12, D-13, D-14) |
| [ADR-0024](0024-core-api-modular-monolith.md) | Core API as a modular monolith; sign-in, request context and observability (M1) | — | Proposed |
| [ADR-0025](0025-global-control-plane-staff-access.md) | Global control plane: separate staff sign-in and a database role without customer data (M2) | — | Proposed |
| [ADR-0026](0026-national-configuration-engine.md) | National configuration engine: national administrators bound to one environment, and one immutable version per change (M3) | — | Proposed |
| [ADR-0027](0027-tenant-management-and-membership-authority.md) | Tenant management: staff onboarding, invitation-only memberships with authority checked in the database, and a commercial administration role (M4) | — | Accepted (D-15) |
| [ADR-0028](0028-account-control-plane-and-credential-vault.md) | Account control plane: lifecycle rules in the database, platform tokens only in a credential vault, connectors from official developer registrations (M5) | — | Accepted (D-16) |
| [ADR-0029](0029-ai-orchestration-and-content-studio.md) | AI orchestration and content studio: work from a catalogue, tools and budgets enforced in the database, untrusted material kept apart, every AI result reviewed by a person (M6) | R-07, R-16 | Accepted (D-17) |
| [ADR-0030](0030-editorial-governance.md) | Editorial governance: a status that only the workflow changes, decisions by authority on the exact text, and final withdrawal (M7) | R-18 | Accepted (D-18) |
| [ADR-0031](0031-publishing-engine.md) | Publishing engine: a database queue moved only by the worker's functions, one attempt at a time, and ambiguous results reconciled before any retry (M8) | — | Accepted (D-19) |
| [ADR-0032](0032-monitoring-and-analytics.md) | Public-information monitoring and analytics: legal authorisations with two people, drafts activated under authority, worker-only collection, retention and a fixed report catalogue (M9 part 1) | — | Accepted (D-20) |
| [ADR-0033](0033-cases-evidence-and-court-export.md) | Cases, findings, evidence and court export: need-to-know grants by level, two-person release, custody by authority, write-once evidence and verifiable packages (M9 part 2) | — | Accepted (D-21) |
| [ADR-0034](0034-incidents-and-compliance-operations.md) | Incidents and compliance operations: commanders with authority, a log the database writes, review before closure, and compliance records by the compliance officer (M9 part 3) | — | Accepted (D-22) |
| [ADR-0035](0035-hybrid-infrastructure-and-sovereign-delivery.md) | Hybrid infrastructure and sovereign delivery: deployments described in code and registered from it, exports the customer can verify, and licences that work offline (M10) | R-06 | Accepted (D-23) |
| [ADR-0036](0036-security-and-scale-validation.md) | Security and scale validation: a tenant-isolation suite generated from the schema, load and reliability tests, and the faults they found (M11) | — | Accepted (D-24) |
| [ADR-0037](0037-launch-readiness-per-jurisdiction.md) | Launch readiness per jurisdiction: release gates decided by evidence, monitoring for many countries, a pilot kit for any country, and a legal pack for counsel (M12) | R-03, R-04 | Accepted (D-26) |
| [ADR-0038](0038-user-applications.md) | User applications: three web applications on one foundation, every country's formats from data, and the API as the only authority (M13) | — | Accepted (D-27) |
| [ADR-0039](0039-multi-country-and-sovereign-deployment.md) | Multi-country and sovereign national deployment: the hybrid link, evidence on object lock, verified deletion, sovereign installation and in-country AI, and Ghana prepared as the second country (M14) | — | Accepted (D-28) |
| [ADR-0040](0040-global-scale-and-partner-ecosystem.md) | Global scale and partner ecosystem: a control plane in several regions with each country's data kept in place, queue-based autoscaling, certified partners and in-country support, mobile access, signed images and independent assurance (M15) | — | Accepted (D-29) |
| [ADR-0041](0041-production-readiness.md) | Production readiness: provider-neutral infrastructure for the control plane, the first country and the edge, signed releases with keys in an HSM, production sign-in requirements and checker, the partner check on the control plane, and the rehearsal harness (M16) | — | Accepted (D-31) |
| [ADR-0042](0042-working-product.md) | Working product: AI switched on in the test site, public-information collectors, social platforms ready for sandbox publishing, analytics within target under load, and the efficiency test environment (M17) | — | Accepted (D-35) |
| [ADR-0043](0043-gap-closure.md) | Gap closure: the contract lifecycle, money and capacity, the intelligence workspace, platform operations, the public website, and Uganda (M18) | — | Accepted (D-36) |
| [ADR-0044](0044-production-providers.md) | Production providers: AI providers with fallback, Contabo infrastructure, FlyttMail e-mail, and release signing by Wankong Inc (M19) | — | Accepted (D-39) |
| [ADR-0045](0045-brand-and-experience.md) | Brand and experience: the THYRON identity in code, the application shell, dashboards and charts, and the website rebuild (M20) | — | Accepted (D-42) |
| [ADR-0046](0046-intelligence-depth-and-integrations.md) | Intelligence depth and integrations: live intelligence and search, cases and evidence, the content studio and media, AI controls, and mobile, collaboration and integrations (M21) | — | Accepted (D-44) |
| [ADR-0047](0047-trust-scale-and-customer-success.md) | Trust, scale and customer success: the customer trust centre, customer-managed keys and control evidence, performance and scale, reliability and operations, and customer success and commercial (M22) | — | Accepted (D-46) |
