# THYRON — Specification set

**Status:** working baseline. Nothing in this folder is a signed contract, legal opinion, audited forecast or procurement offer.
**Product name:** THYRON (owner's decision, 2026-12-21). It is used throughout this set, including in the owner's documents.
**Engineering baseline:** THYRON Global Architecture Specification 2.0 (source F) — "Engineering baseline for implementation".
**Architecture:** global, multi-tenant, modular, hybrid. **Initial deployment:** United States. **Future deployment:** any supported national jurisdiction. **Ownership:** proprietary.
**Currency:** USD. **Planning horizon:** five years.

This folder holds the full THYRON platform material, written out in full rather than summarised. It is organised in four parts: what the product is, how it is built, how it is implemented (in build order), and reference. Earlier wording that a later source replaced is kept, in full, in [appendix-superseded.md](appendix-superseded.md), so nothing is lost.

Brand identity and name clearance are in [../BRAND.md](../BRAND.md) and [../NAME-CLEARANCE.md](../NAME-CLEARANCE.md).

---

## 1. Source documents

Every section in this folder is tagged with the source it came from.

| Tag | Source (original working title) | What it contributed |
|---|---|---|
| **A** | First concept: "Political Communications Intelligence Platform" | Product definition, eight functional layers, 12 agents, the 1,000-account infrastructure, backend, security, six governance systems, integrations, first pricing, first roadmap, group ecosystem, first acceptance gates |
| **B** | Multi-country addendum | National deployment model, configuration wizard, module marketplace, country configuration, National Configuration Engine, three billing dimensions |
| **C** | "Final Product Specification, Baseline 1.0" (US, hybrid, SaaS + managed) | Principles, four administrative levels, service boundaries, technical architecture, account data model, connector interface, database, API request/response contracts, security, hybrid infrastructure, roadmap, acceptance tests, repository, IP |
| **D** | Global direction (towards Global Architecture Specification 2.0) | Global-by-design principle, six customer categories, global configuration engine, configurable hierarchy, five planes, jurisdiction independence, permanent requirements |
| **E** | Owner's document: "Definitive Commercial Architecture, Pricing Catalogue, Licensing Framework and Financial Plan" | Commercial strategy, editions, deployment and licensing models, pricing catalogue, procurement, IP and data ownership, revenue, five-year financial plan, commercial governance |
| **F** | Owner's document: "Global Architecture Specification 2.0" — Product and Engineering Baseline | Executive architecture decision and 12 non-negotiable principles, plane components, technology stack, repository structure, initial SQL schema and RLS, API endpoint catalogue, event catalogue, AI task lifecycle, mandatory security controls, hybrid planes, milestones M1–M12, acceptance tests, product ownership, final engineering directive |

**Precedence.** Where sources disagree: **F** governs engineering (architecture, stack, schema, API paths, events, milestones, build order); **E** governs commercial matters (pricing, editions, licensing, deployment models as sold); **C** supplies technical detail that F does not replace; **D**, **B** and **A** apply where nothing later covers the point. Every disagreement is listed in section 5 with a proposed resolution awaiting the owner's decision.

---

## 2. Part I — The product

| # | Document | Contents | Sources |
|---|---|---|---|
| 00 | [Executive summary](00-executive-summary.md) | What THYRON is, the problem it solves, the architecture on one page, what exists today, enforced safeguards, commercial model, top risks, decisions needed, next steps | All |
| 01 | [Product definition and principles](01-product-definition.md) | Executive architecture decision; 12 non-negotiable principles; positioning; global principle; vision; what the platform supports and never does; permanent requirements; customer categories; final product definitions; positioning history | A, C, D, E, F |
| 11 | [Commercial architecture, pricing, licensing and financial plan](11-commercial-architecture.md) | The owner's document E, complete | E |
| 15 | [Intellectual property](15-intellectual-property.md) | Product ownership (F); technical IP scope (C); pointer to commercial IP terms | C, E, F |
| 16 | [Group ecosystem](16-group-ecosystem.md) | WANKONG group relationship (proposal) | A |

## 3. Part II — The architecture

| # | Document | Contents | Sources |
|---|---|---|---|
| 02 | [Platform architecture](02-platform-architecture.md) | Five planes and their components; four administrative levels; national deployment model; configuration engines and wizard; country configuration; configurable hierarchy; jurisdiction independence; eight functional layers; module catalogues and the unified catalogue (**GAP**); service boundaries; entitlements and metering | A, B, C, D, E, F |
| 03 | [AI agent system](03-ai-agent-system.md) | Supervisor and agents; AI task lifecycle; structured task communication; prohibited actions; permission separation | A, C, F |
| 04 | [Accounts, connectors and publishing](04-accounts-connectors-publishing.md) | Account control plane; data model; hierarchy; capacity; lifecycle; connector interface; integrations; publishing execution and capacity | A, C |
| 05 | [Technical architecture](05-technical-architecture.md) | Technology stack; modular-first approach; services; event architecture and catalogue; intelligence capabilities required by E (**GAP**) | A, C, E, F |
| 08 | [Security architecture](08-security.md) | Mandatory controls; Zero Trust; critical principle; identity and roles; credential architecture; AI security; audit | A, C, F |
| 09 | [Governance, compliance and responsible operations](09-governance-compliance.md) | Six governance systems; multi-jurisdiction governance; US regulatory configuration; responsible operations | A, C, D, E |
| 19 | [Intelligence and operations modules](19-intelligence-modules.md) | The six intelligence modules: workflows, data objects, legal-authorisation and case lifecycles, safeguards, prohibited uses, acceptance tests (resolves R-11) | E, editor |
| 20 | [Non-functional requirements](20-non-functional-requirements.md) | Measurable targets (NFR IDs): availability, performance, scale, recovery, reliability, security, privacy, accessibility, localisation, residency, observability, maintainability, portability, support | C, E, F, editor |
| 21 | [Threat model](21-threat-model.md) | Assets, actors, trust boundaries, STRIDE threats THR-001–085 with mitigations and residual risk, including AI and misuse threats | editor |
| 22 | [Data governance](22-data-governance.md) | Data classification, ownership, residency, retention, subject requests, AI data use, export and deletion on exit | E, editor |
| 10 | [Deployment and infrastructure](10-deployment-infrastructure.md) | Commercial models mapped to technical modes; hybrid planes; components; sizing; deployment requirements | A, C, E, F |

## 4. Part III — Implementation, in build order

Read these in this order when building. The order follows F's final engineering directive: foundations first, no bulk account operations or autonomous publishing until identity, tenant isolation, security, configuration and service boundaries exist.

| Step | Document | Contents | Sources |
|---|---|---|---|
| 1 | [12 — Implementation plan and milestones](12-roadmap.md) | Final engineering directive; milestones M1–M12 with the specification sections and acceptance tests each one needs; eight-stage programme detail; teams; next deliverable | C, F |
| 2 | [14 — Repository and development governance](14-repository-governance.md) | Repository structure; development rules | C, F |
| 3 | [06 — Database architecture and schema](06-database-schema.md) | Schemas; initial SQL (verified on PostgreSQL 16); RLS (tested); target tables by domain; organisation hierarchy; commercial tables (**GAP**); performance | A, C, E, F |
| 4 | [07 — API contracts](07-api-contracts.md) | Endpoint catalogue; request and response contracts; API-wide requirements | C, F |
| 3a | [Database implementation](../../database/README.md) | Twenty-seven PostgreSQL 16 migrations and the automated test suite (1,308 checks, run in CI) that implement 06 | editor |
| 4a | [Machine-readable contracts](../../packages/contracts/README.md) | OpenAPI 3.1 contract and event envelope schema that implement 07 | editor |
| 5 | [13 — Acceptance tests and release gates](13-acceptance-tests.md) | Launch requirements; functional, security, scale and reliability tests; commercial-system tests (**GAP**); release gates | A, C, E, F |

## 5. Part IV — Reference

| # | Document | Contents |
|---|---|---|
| 17 | [Decisions log](17-decisions-log.md) | Decisions taken, in order; decisions still open |
| 18 | [Glossary](18-glossary.md) | Terms used across the set |
| 23 | [Operations](23-operations.md) | Service model, on-call, incident severities, alerts ALR-01–15, runbooks, change and release, backup and DR, capacity, support tiers |
| 24 | [Traceability matrix](24-traceability-matrix.md) | Each binding requirement traced to its specification, implementation and test, with status |
| 25 | [Risk register](25-risk-register.md) | 30 business, legal, technical and delivery risks, rated, with owners and mitigations |
| — | [Architecture decision records](adr/README.md) | One record per resolved reconciliation item |
| — | [Appendix: superseded material](appendix-superseded.md) | Earlier wording replaced by later sources, kept in full |

---

## 6. Figures and code checked

| Item | Check | Result |
|---|---|---|
| Platform capacity allocation (A) | 250 + 200 + 200 + 150 + 100 + 100 | 1,000 ✓ |
| Publishing capacity (A) | 1,000 × 3 | 3,000 ✓ |
| Base-case revenue (E 12.1) | Sum of categories per year | 4.0 / 9.0 / 17.0 / 27.0 / 40.0 ✓ |
| Gross profit (E 12.2) | Revenue × margin | 2.00 / 4.95 / 10.20 / 17.01 / 26.00 ✓ |
| EBITDA (E 12.2) | Gross profit − operating expenses | −2.00 / −1.05 / 2.20 / 6.01 / 12.00 ✓ |
| Cumulative revenue (E 12.4) | Sum of five years | 42 / 97 / 171 ✓ |
| National programme allocation (E 9.3) | Sum of components | $25,000,000 ✓ |
| Payment milestones (E 9.4) | Sum of percentages | 100% ✓ |
| Initial SQL schema (F 5.2) | Run on PostgreSQL 16 | All 19 tables created without error ✓ |
| RLS policy (F 5.3) | Tested with a non-owner role | Isolates workspaces for reads and inserts ✓; findings in [06, section 5.3](06-database-schema.md#53-verification-of-the-rls-example-editors-test-2026-12-21) |
| THYRON migrations 0001–0011 | Applied to a fresh PostgreSQL 16 database; `database/tests/run.sh` | All applied; 98 of 107 checks pass ✓ |
| Diagrams | Every Mermaid diagram in this folder rendered with mermaid-cli 11 | 15 of 15 render ✓ |

---

## 7. Reconciliation register

Places where the sources disagree or leave a gap. None has been resolved silently: the text keeps each source's wording. Each item now has an architecture decision record. Items marked Open still need the owner's decision, which will be recorded in [17-decisions-log.md](17-decisions-log.md).

| # | Issue | Sources | Proposed resolution | Status (2026-12-21) |
|---|---|---|---|---|
| R-01 | **Positioning.** A–D and F position the platform for *communications* intelligence and operations. E positions it as institutional *intelligence and digital operations*, "not positioned primarily as a social media management application". | A–D, F vs E | E governs positioning. Communications operations become one module ("Institutional Communications Operations"); the account control plane (04) is that module's technical basis. F's architecture serves both. | Settled: [ADR-0001](adr/0001-positioning-institutional-intelligence-and-digital-operations.md) |
| R-02 | **Name and brand.** The drafts used an earlier working name; the owner has chosen THYRON. E's editions (Institutional, Enterprise, Agency, National, Sovereign) replace the edition list in `docs/BRAND.md`. | E vs BRAND.md | **Decided** (2026-12-21): the platform is THYRON. BRAND.md updated to E's five editions. | Settled: [ADR-0002](adr/0002-product-name-thyron-and-the-five-editions.md) |
| R-03 | **Pricing and plans.** A, C and F use SaaS plans (Starter 10, Professional 50, Agency 200, Enterprise 1,000+ accounts; A and C priced them at $199 / $599 / $1,499 / custom per month). E prices institutional licences from $50,000 to $25,000,000+ a year. F says pricing and account limits are configurable commercial parameters, not architectural restrictions. | A, C, F vs E | E governs prices. The architecture keeps plans and limits as configuration (F). Owner to decide whether any self-service plan survives. | **Open: owner decision**: [ADR-0022](adr/0022-self-service-saas-plans.md) |
| R-04 | **Customer categories.** D and F list governments, public institutions, political organisations, communications agencies, NGOs and enterprises. E lists three markets (government, enterprise, agency). | D, F vs E | E's three markets are the sales structure; the F/D categories remain configuration types inside them. Political organisations as customers need an owner decision under E's positioning. | Resolved (owner, D-12): [ADR-0023](adr/0023-political-organisations-as-customers.md) |
| R-05 | **Module catalogues.** B lists 10 modules, C lists 10 different ones, E lists 10 specialist modules with prices. | B, C, E | Unified catalogue proposed in 02, section 9.4. | Resolved; implemented: [ADR-0005](adr/0005-one-unified-module-catalogue.md) |
| R-06 | **Deployment models.** C and F list four technical modes (shared cloud, dedicated cloud, private, hybrid). E lists three commercial models (vendor-operated, customer-operated, hybrid). | C, F vs E | Mapping proposed in 10, section 1. | Resolved; implemented: [ADR-0006](adr/0006-commercial-deployment-models-mapped-to-technical-modes.md) |
| R-07 | **AI provider.** C's and F's stack tables name the OpenAI API; F's principle 8, C's rule 10 and C's decisions table require provider-independent orchestration. | C, F | A provider-independent LLM Provider Gateway, with the OpenAI API as one adapter; no provider hard-wired. | Settled: [ADR-0007](adr/0007-provider-independent-llm-provider-gateway.md) |
| R-08 | **Agent lists.** A, C and F name the agents differently. F lists a supervisor plus 11 agents and **has no compliance agent**; A and C had one. | A, C, F | F's list is current; C's list kept in 03 until R-16 is decided; A's in the appendix. | Resolved (with R-16): [ADR-0008](adr/0008-agent-list-source-f-s-agents-are.md) |
| R-09 | **Organisation data model.** F's principle and plane text call for a configurable hierarchy (Organisation → Division → Department → Region → Office → Team), but F's SQL keeps the fixed chain `agencies → clients → workspaces` and places `organisation.units` *inside* a workspace. Governments and enterprises do not fit "agency → client". | C, D, F | Keep F's SQL as the first migration. Before M4, decide whether the hierarchy sits inside a workspace (F's SQL) or above it (editor's proposal in 06, section 7). | Resolved; owner to ratify: [ADR-0003](adr/0003-organisation-hierarchy-above-workspaces.md) |
| R-10 | **Commercial systems.** E section 17 requires contracts, perpetual licences, maintenance periods, deployment registrations, milestones and SLA records; C's and F's billing schemas have only subscriptions, invoices and module entitlements. | C, F vs E | New tables proposed in 06, section 8. | Resolved; implemented: [ADR-0004](adr/0004-commercial-system-in-the-database.md) |
| R-11 | **Intelligence capabilities.** E sells Digital Threat Detection, Digital Crime Intelligence Support, Digital Evidence Management and Incident Management; no technical source specifies them. | E | Listed as **GAP** in 05, section 5, with the requirements E states. Technical specification still to be written. | Resolved; implemented: [ADR-0011](adr/0011-intelligence-modules-specified-and-enforced-in-the.md) |
| R-12 | **Duplicate price line.** "Extensive national implementation, $5,000,000–$15,000,000+" appears in both E 5.5 (sovereign) and E 7 (professional services). E itself warns that the sovereign fee must not duplicate implementation work. | E | Owner to choose one home for the line. | **Open: owner decision**: [ADR-0012](adr/0012-single-home-for-the-national-implementation-price.md) |
| R-13 | **Roadmaps.** A has five phases, C has eight stages, F has milestones M1–M12 and a final build order, E has seven commercial phases. | A, C, E, F | F's milestones and build order are the engineering plan; C's stage contents are kept as detail; E's phases run alongside; A's plan is in the appendix. | Settled: [ADR-0013](adr/0013-roadmap-f-s-milestones-govern-engineering.md) |
| R-14 | **Group ecosystem.** A proposes WANKONG as parent with OPALAVA, BAUTA and DEPLOYPRO; E and F do not mention the group. | A vs E, F | Kept as a proposal in 16 pending the owner's decision. | **Open: owner decision**: [ADR-0014](adr/0014-group-ecosystem-wankong.md) |
| R-15 | **Scale target.** A and C state 1,000 accounts; C, D and F state "1,000+". | A, C, D, F | "1,000+", with 1,000 as the first tested target. | Settled: [ADR-0015](adr/0015-scale-target-1-000-accounts.md) |
| R-16 | **Compliance agent removed.** A and C each had a compliance agent (checks platform and legal requirements); F's list does not. The compliance *service* remains in F. | A, C vs F | Owner to confirm whether compliance checking moves wholly to the compliance service, or the agent is reinstated. | Resolved; owner to ratify: [ADR-0016](adr/0016-compliance-agent-reinstated-as-advisory-only.md) |
| R-17 | **API paths.** C's contracts use `/api/v1/national-environments` and `/api/v1/clients`; F's catalogue uses `/national/environments`, `/agencies`, `/clients`, `/workspaces`, `/organisations/units`. | C vs F | F's paths govern; C's request/response bodies are kept as the contract bodies (07, section 3). | Settled: [ADR-0017](adr/0017-f-s-api-paths-govern-c-s.md) |
| R-18 | **Approval endpoint meaning.** F lists `POST /content/:id/approvals` as "Request approval"; C uses the same path to *record* a reviewer's decision. | C vs F | Proposal: `POST /content/:id/approvals` records a decision (C body); add `POST /content/:id/review-requests` for requesting review (event `content.review.requested`). | Resolved; implemented: [ADR-0018](adr/0018-approvals-record-decisions-review-requests-are-separate.md) |
| R-19 | **Schemas not created.** F's schema table lists `intelligence` and `analytics`, but F's SQL does not create them (no table uses them yet). | F | Create them in the migration that adds their first tables. | Resolved; implemented: [ADR-0019](adr/0019-create-the-intelligence-and-analytics-schemas-with.md) |
| R-20 | **RLS hardening.** Testing F's policy showed the table owner bypasses it and a missing workspace setting raises an error. | F | Adopt the hardening in 06, section 5.3 (FORCE RLS, non-owner application role, explicit fail-closed setting). | Resolved; implemented: [ADR-0020](adr/0020-forced-row-level-security.md) |
| R-21 | **Events.** C's and F's event names differ (e.g. `account.connected` vs `account.authorised`, `tenant.created` vs `workspace.created`). | C vs F | F's catalogue governs; C's list kept in the appendix; commercial events added as a proposal (05, section 4.3). | Resolved; implemented: [ADR-0021](adr/0021-event-names-f-s-catalogue-governs-transactional.md) |
