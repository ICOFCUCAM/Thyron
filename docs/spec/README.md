# THYRON — Specification set

**Status:** working baseline. Nothing in this folder is a signed contract, legal opinion, audited forecast or procurement offer.
**Product name:** THYRON (owner's decision, 2026-12-21). It is used throughout this set, including in the owner's commercial document.
**Supersedes:** the US-centric assumptions in Baseline 1.0. The United States is kept as the first deployment profile.
**Currency:** USD. **Planning horizon:** five years.

This folder holds the full THYRON platform material, written out in full rather than summarised, and arranged in one improved outline. Earlier wording that a later draft replaced is kept, in full, in [appendix-superseded.md](appendix-superseded.md), so nothing is lost.

Brand identity and name clearance are in [../BRAND.md](../BRAND.md) and [../NAME-CLEARANCE.md](../NAME-CLEARANCE.md).

---

## 1. Source documents

Every section in this folder is tagged with the source it came from.

| Tag | Source (original working title) | What it contributed |
|---|---|---|
| **A** | First concept: "Political Communications Intelligence Platform" | Product definition, eight functional layers, 12 agents, the 1,000-account infrastructure, backend, security, six governance systems, integrations, first pricing, first roadmap, group ecosystem, first acceptance gates |
| **B** | Multi-country addendum | National deployment model, configuration wizard, module marketplace, country configuration, National Configuration Engine, three billing dimensions |
| **C** | "Final Product Specification, Baseline 1.0" (US, hybrid, SaaS + managed) | Principles, four administrative levels, service boundaries, technical architecture, account data model, connector interface, database, API contracts, security, hybrid infrastructure, roadmap, acceptance tests, repository, IP |
| **D** | Global direction (towards Global Architecture Specification 2.0) | Global-by-design principle, six customer categories, global configuration engine, configurable hierarchy, five planes, jurisdiction independence, permanent requirements |
| **E** | Owner's document: "Definitive Commercial Architecture, Pricing Catalogue, Licensing Framework and Financial Plan" | Commercial strategy, editions, deployment and licensing models, pricing catalogue, procurement, IP and data ownership, revenue, five-year financial plan, commercial governance |

Precedence: where sources disagree, **E** governs commercial matters and **D** governs architecture scope; **C** governs technical detail unless D or E changes it. Each disagreement is listed in section 4 with a proposed resolution awaiting the owner's decision.

---

## 2. Improved master outline

Compared with the earlier outline, this version:

- puts the owner's commercial document (E) into the specification whole, in its own order;
- adds the parts that E requires and the technical drafts lacked (marked **GAP**): licensing and contract systems, evidence management, incident management, threat detection, a unified module catalogue and a glossary;
- keeps one place per subject, with cross-references instead of copies.

| # | Document | Contents | Sources |
|---|---|---|---|
| 01 | [Product definition and principles](01-product-definition.md) | Positioning; vision; what the platform supports and never does; product principles; permanent requirements; customer categories; operating modes; positioning history | A, C, D, E |
| 02 | [Platform architecture](02-platform-architecture.md) | Five planes; four administrative levels; national deployment model; global and national configuration engines; onboarding wizard; country configuration; configurable hierarchy; jurisdiction independence; eight functional layers; module catalogues and the unified catalogue (**GAP**); service boundaries; entitlements and metering | A, B, C, D, E |
| 03 | [AI agent system](03-ai-agent-system.md) | Supervisor and 12 agents; structured task communication; worked workflow; prohibited agent actions; AI permission separation | A, C |
| 04 | [Accounts, connectors and publishing](04-accounts-connectors-publishing.md) | Account control plane; account properties and data model; hierarchy; capacity; lifecycle; connector interface; platform integrations; publishing execution and capacity | A, C |
| 05 | [Technical architecture](05-technical-architecture.md) | Application and backend services; technology stack; modular-first approach; event-driven processing; intelligence capabilities required by E (**GAP**) | A, C, E |
| 06 | [Database architecture and schema](06-database-schema.md) | Schema namespaces; relational model; tables by domain; commercial and licensing tables (**GAP**); tenant isolation; performance | A, C, E |
| 07 | [API contracts](07-api-contracts.md) | Base path and envelope; endpoints; API-wide requirements | C |
| 08 | [Security architecture](08-security.md) | Zero Trust controls; critical principle; identity and roles; credentials; AI security; audit | A, C |
| 09 | [Governance, compliance and responsible operations](09-governance-compliance.md) | Six governance systems; US regulatory configuration; multi-jurisdiction governance; responsible operations | A, C, D, E |
| 10 | [Deployment and infrastructure](10-deployment-infrastructure.md) | Commercial deployment models mapped to technical modes; hybrid planes; components; sizing; deployment requirements | A, C, E |
| 11 | [Commercial architecture, pricing, licensing and financial plan](11-commercial-architecture.md) | The owner's document E, complete | E |
| 12 | [Development roadmap and teams](12-roadmap.md) | Eight-stage programme; teams; implementation order | C |
| 13 | [Acceptance tests and release gates](13-acceptance-tests.md) | Launch gates; functional, security, scale and reliability tests; release gates; commercial-system tests (**GAP**) | A, C, E |
| 14 | [Repository and development governance](14-repository-governance.md) | Monorepo layout; development rules | C |
| 15 | [Intellectual property](15-intellectual-property.md) | Technical IP scope; pointer to the commercial IP terms in 11 | C, E |
| 16 | [Group ecosystem](16-group-ecosystem.md) | WANKONG group relationship (proposal) | A |
| 17 | [Decisions log](17-decisions-log.md) | Decisions taken, in order; decisions still open | A–E |
| 18 | [Glossary](18-glossary.md) (**GAP**) | Terms used across the set | all |
| — | [Appendix: superseded material](appendix-superseded.md) | Earlier wording replaced by later drafts, kept in full | A, C |

---

## 3. Figures checked

The arithmetic in the sources was re-checked when this set was written.

| Figure | Check | Result |
|---|---|---|
| Platform capacity allocation (A) | 250 + 200 + 200 + 150 + 100 + 100 | 1,000 ✓ |
| Publishing capacity (A) | 1,000 × 3 | 3,000 ✓ |
| Base-case revenue (E 12.1) | Sum of categories per year | 4.0 / 9.0 / 17.0 / 27.0 / 40.0 ✓ |
| Gross profit (E 12.2) | Revenue × margin | 2.00 / 4.95 / 10.20 / 17.01 / 26.00 ✓ |
| EBITDA (E 12.2) | Gross profit − operating expenses | −2.00 / −1.05 / 2.20 / 6.01 / 12.00 ✓ |
| Cumulative revenue (E 12.4) | Sum of five years | 42 / 97 / 171 ✓ |
| National programme allocation (E 9.3) | Sum of components | $25,000,000 ✓ |
| Payment milestones (E 9.4) | Sum of percentages | 100% ✓ |

---

## 4. Reconciliation register

Places where the sources disagree or leave a gap. None has been resolved silently: the text keeps each source's wording, and the proposals below await the owner's decision, to be recorded in [17-decisions-log.md](17-decisions-log.md).

| # | Issue | Sources | Proposed resolution |
|---|---|---|---|
| R-01 | **Positioning.** A–D position the platform for political and institutional *communications*. E positions it as institutional *intelligence and digital operations*, "not positioned primarily as a social media management application". | A–D vs E | E governs. Communications operations become one module ("Institutional Communications Operations"); the account control plane (04) is that module's technical basis. |
| R-02 | **Name and brand.** The drafts used an earlier working name; the owner has chosen THYRON. E's editions (Institutional, Enterprise, Agency, National, Sovereign) now replace the edition list in `docs/BRAND.md`. | E vs BRAND.md | **Decided** (2026-12-21): the platform is THYRON. BRAND.md updated to E's five editions. |
| R-03 | **Pricing.** A and C price SaaS tiers at $199 / $599 / $1,499 / custom per month. E prices institutional licences from $50,000 to $25,000,000+ a year. | A, C vs E | E governs. The SaaS tiers are kept in the appendix. Owner to decide whether any self-service tier survives. |
| R-04 | **Customer categories.** D lists six (governments, political organisations, public institutions, agencies, NGOs and international organisations, enterprises). E lists three markets (government, enterprise, agency). | D vs E | E's three markets are the sales structure; D's six categories remain configuration types inside them. Political organisations as customers need an owner decision under E's positioning. |
| R-05 | **Module catalogues.** B lists 10 modules, C lists 10 different ones, E lists 10 specialist modules with prices. | B, C, E | Unified catalogue proposed in 02, section 9.4. |
| R-06 | **Deployment models.** C lists four technical modes (shared cloud, dedicated cloud, private, hybrid). E lists three commercial models (vendor-operated, customer-operated, hybrid). | C vs E | Mapping proposed in 10, section 1. |
| R-07 | **AI provider.** C's stack names the OpenAI API for orchestration; C's development rule 10 and decisions table require provider independence. | C | Provider-independent LLM Provider Gateway with pluggable providers; no single provider named in the baseline. |
| R-08 | **Agent names.** A and C name the 12 agents differently. | A vs C | C's names are current; A's list is kept in the appendix. |
| R-09 | **Organisation data model.** C's fixed chain `agencies → clients → workspaces` does not fit governments or enterprises (D, E). | C vs D, E | The configurable organisation hierarchy (02, section 7) replaces the fixed chain; `agency` becomes one organisation type. |
| R-10 | **Commercial systems.** E section 17 requires contracts, perpetual licences, maintenance periods, deployment registrations, milestones and SLA records; C's billing schema has only `subscriptions` and `invoices`. | C vs E | New tables proposed in 06, section 6. |
| R-11 | **Intelligence capabilities.** E sells Digital Threat Detection, Digital Crime Intelligence Support, Digital Evidence Management and Incident Management; no technical draft specifies them. | E | Listed as **GAP** in 05, section 6, with the requirements E states. Technical specification still to be written. |
| R-12 | **Duplicate price line.** "Extensive national implementation, $5,000,000–$15,000,000+" appears in both E 5.5 (sovereign) and E 7 (professional services). E itself warns that the sovereign fee must not duplicate implementation work. | E | Owner to choose one home for the line. |
| R-13 | **Roadmaps.** A has five phases, C has eight stages, E has seven commercial phases. | A, C, E | C's eight stages are the engineering plan; E's seven phases run alongside; A's plan is kept in the appendix. |
| R-14 | **Group ecosystem.** A proposes WANKONG as parent with OPALAVA, BAUTA and DEPLOYPRO; E does not mention the group. | A vs E | Kept as a proposal in 16 pending the owner's decision. |
| R-15 | **Scale target.** A and C state 1,000 accounts; D and C's decisions table state "1,000+". | A, C, D | "1,000+", with 1,000 as the first tested target. |
