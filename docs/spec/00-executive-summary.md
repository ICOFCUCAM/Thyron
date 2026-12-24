# 00 — Executive summary

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-00 |
| Version | 1.0 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-21 |
| Audience | Owner, board, investors, senior customers, lead engineers |

---

## 1. What THYRON is

**THYRON is a proprietary platform for institutional intelligence and digital operations.** Governments, public institutions, regulators, large enterprises and communications agencies use it to do four things inside one governed, auditable system:

1. **Understand** their information environment: monitoring of public media and platforms, analysis, early warning of threats and disinformation.
2. **Act** on it lawfully: case management, evidence handling with chain of custody, and incident response.
3. **Communicate** through their own verified official channels. Every publication needs human approval of the exact text.
4. **Prove** what they did: a tamper-evident audit trail, licence and contract records, and compliance reporting.

Slogan: **Intelligence Before Impact** (see [BRAND](../BRAND.md)).

THYRON is **not** a tool for covert influence, fake accounts, artificial engagement, unlawful surveillance or profiling of individual voters. The platform enforces these limits; they are not only written in policy. See section 5.

## 2. The problem it solves

Institutions now face these risks at digital speed:
- disinformation;
- impersonation of officials;
- threats to their staff and facilities;
- crises that unfold on social platforms.

Their tools are fragmented: one product for monitoring, another for publishing, spreadsheets for cases, shared drives for evidence. None of these carries the controls that public bodies need:
- lawful authorisation;
- separation of duties;
- data residency;
- an audit trail that holds up to a court or an inspector.

THYRON puts all of this in one platform. Each country can configure it to its own laws, and each customer can deploy it where its sovereignty requires.

## 3. How it is built (in one page)

The build is organised around the owner's four foundational decisions (D-11; [12 §1.1](12-roadmap.md#11-foundational-decisions-owner-d-11)):
1. a global platform with independently configurable national environments;
2. a multi-tenant architecture supporting agencies, governments, institutions and enterprises;
3. modular services that customers select and activate independently;
4. hybrid infrastructure supporting shared cloud, dedicated cloud and private deployments.


| Layer | Decision | Detail |
|---|---|---|
| Shape | Global, multi-tenant, modular. Five planes: Global Control, National Configuration, Organisation Management, Intelligence and Operations, Infrastructure and Security. | [02](02-platform-architecture.md) |
| Countries | Each country is a **national environment** with versioned configuration and jurisdiction profiles. An environment cannot go live until qualified counsel has approved its profile. | [02](02-platform-architecture.md), [09](09-governance-compliance.md) |
| Customers | **Tenant** (the licensed customer) → **organisations** → a configurable **unit hierarchy** → **workspaces**. Agencies serve client organisations through recorded engagements. | [06 §3.1](06-database-schema.md#31-implemented-relational-model-migrations-00010008) |
| Modules | 11 licensable modules, switched on per tenant or workspace by entitlement. The database refuses any use the licence does not cover. | [02 §9.4](02-platform-architecture.md), [19](19-intelligence-modules.md) |
| AI | A supervisor and 12 specialist agents (13 in the catalogue) behind a provider-independent **LLM gateway**. Agents draft, analyse and check. **No agent can publish or reach a platform token.** | [03](03-ai-agent-system.md) |
| Stack | Next.js and TypeScript; a NestJS modular monolith first; Python AI workers; PostgreSQL 16 with pgvector; Redis and BullMQ; NATS JetStream through a transactional outbox; OpenSearch; S3; OIDC; Kubernetes; Terraform; OpenTelemetry. | [05](05-technical-architecture.md) |
| Deployment | Vendor-operated (shared or dedicated cloud), hybrid (the data plane stays with the customer), or customer-operated (on-premises or sovereign). The first launch country is chosen by the owner (currently Uganda, D-32); no country is a default. | [10](10-deployment-infrastructure.md) |
| Security | Zero Trust; MFA or passkeys; row-level security forced on every tenant table; tokens kept only in the vault; a hash-chained audit log; two-person rules. | [08](08-security.md), [21](21-threat-model.md) |

## 4. What exists today

| Deliverable | State | Where |
|---|---|---|
| Specification set: 26 documents, an appendix and the ADRs | Written; reconciled across six source documents (A–F); 21 conflicts recorded and resolved or proposed | [README](README.md) |
| Database: 29 migrations and 17 schemas, covering identity, tenancy, commercial, accounts, content, AI, editorial, publishing, intelligence, evidence, incidents, analytics, compliance, audit and the outbox | **Implemented and tested.** 1,403 automated checks pass on PostgreSQL 16; CI runs them on every change | [database/](../../database/README.md) |
| API contract (OpenAPI 3.1) and event envelope schema | Machine-readable contract for implementation | [packages/contracts/](../../packages/contracts/) |
| Brand and name clearance | Identity defined; a trademark search is still required before launch | [BRAND](../BRAND.md), [NAME-CLEARANCE](../NAME-CLEARANCE.md) |
| Application code: core API | **M1–M22 implemented and tested:** sign-in and memberships, the global control plane, the national configuration engine, tenant management with invitations, membership authority and the module entitlement engine, the account control plane, AI orchestration and the content studio with the AI worker, editorial governance, the publishing engine with its worker, and public-information monitoring and analytics with the monitoring worker, and cases, findings, evidence with chain of custody and verifiable court exports, incident management and the compliance operations; the hybrid link, evidence on object lock, verified deletion after exit and sovereign installation (M14); the client portal, agency portal and staff console (M13, in `apps/`); the control plane in several regions with residency refusals, queue-based worker autoscaling, the certified-partner programme, mobile access, signed images and the assurance programme (M15); provider-neutral production infrastructure, signed releases with keys in an HSM, production sign-in requirements with a conformance checker, and the rehearsal harness (M16, not yet applied to a real cloud); unit, integration, contract and browser tests in CI. M16, production readiness, is built and approved ([ADR-0041](adr/0041-production-readiness.md), D-31); the full rehearsal waits on the owner's choice of provider and regions ([12 §2.2](12-roadmap.md)). M17, a working product end to end (AI, social platforms, monitoring collectors, analytics under load and an efficiency test), is built and approved ([ADR-0042](adr/0042-working-product.md), D-35); M18, closing the gaps found by the full audit ([12 §2.4](12-roadmap.md), D-34), is built and tested: the contract lifecycle, money and capacity, the whole intelligence workspace in the client portal, platform operations, a truthful public website and Uganda's configuration, and is approved ([ADR-0043](adr/0043-gap-closure.md), D-36). M19 builds the owner's production providers (D-37, D-38): Claude with OpenAI and Hetzner fallbacks, Contabo infrastructure, FlyttMail e-mail and release signing by Wankong Inc, and is approved ([ADR-0044](adr/0044-production-providers.md), D-39). M20 gives THYRON its brand and a premium experience (D-40, D-41): the identity as the design system, a command-centre application shell, accessible charts and maps on the dashboards, and a rebuilt website, and is approved ([ADR-0045](adr/0045-brand-and-experience.md), D-42). M21 deepens the product (D-43): live intelligence and search, a case and evidence workbench, a collaborative content studio with media, AI controls, and mobile, single sign-on, a public API and webhooks, with every feature that awaits an owner decision switched off, and is approved ([ADR-0046](adr/0046-intelligence-depth-and-integrations.md), D-44). M22 adds the customer trust centre, customer-managed keys and control evidence, performance at national scale, reliability operations with a public status page and support tickets, and customer success and per-country invoicing; it awaits the owner's decision on [ADR-0047](adr/0047-trust-scale-and-customer-success.md) | [services/core-api](../../services/core-api/) |

## 5. Safeguards the database itself enforces

These controls do not depend on the application behaving correctly. Each one is a database rule with an automated test that tries to break it:

| Safeguard | Test |
|---|---|
| One tenant can never read or write another tenant's rows, even when the application forgets to set the context | `database/tests/01_tenant_isolation.sql` |
| Nothing is published unless a second person has approved that exact text, on a verified official account, with the module licensed | `02_publishing_controls.sql` |
| A post is never published twice: a publishing attempt whose result is unknown is checked at the platform before any retry | `15_publishing_engine.sql` |
| Collection on individuals needs an active legal authorisation that covers the module, the purpose and the dates, recorded and verified by two different people | `04_intelligence_controls.sql` |
| Findings that could affect a person need a second reviewer before release; case files are need-to-know | `04_intelligence_controls.sql` |
| Evidence cannot be altered, and every handling is logged in a hash chain | `04_intelligence_controls.sql` |
| The audit log is append-only and hash-chained, and any edit or deletion is detected | `05_audit_and_outbox.sql` |
| Perpetual licences never expire; exclusive or national perpetual licences need board approval; milestones are invoiced only after acceptance | `03_commercial_rules.sql` |

## 6. Commercial model (source E)

- **Five editions:** Institutional, Enterprise, Agency, National and Sovereign.
- **Three deployment models:** vendor-operated, customer-operated and hybrid.
- **Two licensing models:**
  - subscription for 12, 36 or 60 months;
  - perpetual, with 18–22% annual maintenance.

| Edition | Opening annual price band (USD, to be validated) |
|---|---:|
| Agency | $50,000 – $750,000; strategic partners negotiated |
| Enterprise | $100,000 – $5,000,000+ |
| Institutional | $250,000 – $3,000,000 |
| National | $1,000,000 – $25,000,000+ |
| Sovereign | Design $250,000–$750,000; implementation $1M–$5M; operations $0.5M–$5M+ a year |

Illustrative five-year revenue (base case): $4.0M → $9.0M → $17.0M → $27.0M → $40.0M, a cumulative $97M. EBITDA turns positive in year 3. These are planning scenarios, not forecasts ([11 §12](11-commercial-architecture.md)).

## 7. Top risks and how they are handled

| Risk | Rating | Main mitigation | Register |
|---|---|---|---|
| Long government procurement cycles | Critical | Institutional pilots; prime-contractor partnerships; agency and enterprise revenue first | RSK-003 |
| Cash flow against milestone-based payments | Critical | Staged financing; mobilisation payments; milestone acceptance criteria agreed up front | RSK-010 |
| Platform APIs withdrawn or restricted | High | Official APIs only; connector isolation; multi-platform design | RSK-001 |
| Customer misuse (influence or surveillance) | High | Enforced safeguards (section 5); customer vetting; contractual termination rights | RSK-006 |
| AI provider dependency | High | Provider-independent gateway; self-hosted option | RSK-005 |

There are 30 risks in total: 2 critical, 20 high and 8 medium. All are in [25](25-risk-register.md).

## 8. Decisions needed from the owner

| # | Decision | Recommendation | Reference |
|---|---|---|---|
| 1 | Keep or drop a self-service SaaS tier below the editions | Drop it at launch; keep it as an agency on-ramp later | R-03 |
| 2 | ~~Whether political organisations are customers~~ **Decided:** all six categories adopted (D-12); political organisations are barred from the intelligence and evidence modules and need enhanced vetting (D-13, enforced). A limited, paid own-mention monitoring add-on can be switched on per customer in THYRON's admin section (D-14, enforced); its price is still to be set (O-16). Still open: rules for the other five categories (O-15) | Define per category before onboarding each | R-04, O-15 |
| 3 | Fix the duplicate price line in E §5.5 | Keep it under Sovereign only | R-12 |
| 4 | Group structure (WANKONG) | Decide before incorporation; it does not affect the build | R-14 |
| 5 | Legal entity, first pilot customer, trademark filing | Needed before any contract | O-10; [NAME-CLEARANCE](../NAME-CLEARANCE.md) |
| 6 | Approve this specification set as the build baseline | Approve, then start M1 | [12](12-roadmap.md) |

## 9. Next steps (milestones M1–M3)

1. **M1, repository, CI/CD, identity and database foundations.** The database half of this milestone is built and tested here. Still to do: the monorepo, the CI/CD pipeline and OIDC sign-in.
2. **M2, global control plane.** Country, module, connector, product-version and deployment registries.
3. **M3, national configuration engine.** National environments, versioned configuration packages, jurisdiction profiles and localisation.

M4–M12 follow in [12 §2](12-roadmap.md): tenancy and IAM, accounts, AI, editorial, publishing, intelligence, hybrid infrastructure, security and scale validation, and the US launch. Publishing and AI agents come only after the foundations pass their acceptance tests. This follows F's final engineering directive ([12 §1](12-roadmap.md)).
