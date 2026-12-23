# 17 — Decisions log

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-17 |
| Version | 1.1 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-21 |

---

## 1. Decisions taken, in order

| # | Date | Decision | Source |
|---|---|---|---|
| D-01 | — | Two operating modes: licensed software (SaaS) and managed operations; the platform remains proprietary IP | A |
| D-02 | — | The platform is configurable per nation: each subscribing nation selects its own services, while individual organisations keep control of their own workspaces | B |
| D-03 | — | Initial country: United States | C |
| D-04 | — | Hosting: hybrid | C |
| D-05 | — | Commercial model: both SaaS / licensing and managed services | C |
| D-06 | — | The platform must be a global platform usable by any nation or system; the US is only the first deployment profile | D |
| D-07 | — | Commercial baseline per source E, section 18 (target markets, three deployment models, two licensing models, pricing catalogue, IP and data ownership, contract durations, financial scenarios) | E |
| D-08 | 2026-12-21 | Product name: **THYRON**. The earlier working name is not used in any document | Owner |
| D-09 | 2026-12-21 | Global Architecture Specification 2.0 (source F) adopted as the engineering baseline for implementation: 12 non-negotiable principles, stack, repository structure, initial SQL, API catalogue, event catalogue, milestones M1–M12 and build order | F |
| D-10 | — | Pricing and account limits are configurable commercial parameters, not fixed architectural restrictions | F |
| D-11 | 2026-12-21 | The implementation will be organised around four foundational decisions: (1) Global platform with independently configurable national environments. (2) Multi-tenant architecture supporting agencies, governments, institutions and enterprises. (3) Modular services that customers select and activate independently. (4) Hybrid infrastructure supporting shared cloud, dedicated cloud and private deployments. How each is carried through is in [12 §1.1](12-roadmap.md#11-foundational-decisions-owner-d-11) | Owner |
| D-12 | 2026-12-21 | Adopt all six customer categories: national governments, political organisations, public institutions, communications agencies, NGOs and international organisations, and enterprises. Each gets its own configuration, available modules, permission model and governance requirements. Closes O-02 / R-04 ([ADR-0023](adr/0023-political-organisations-as-customers.md)) | Owner |
| D-13 | 2026-12-21 | Political organisations are barred from the intelligence modules (Public Source Intelligence, Digital Threat Detection, Digital Crime Intelligence Support, Media and Information Monitoring) and from Digital Evidence Management, and undergo enhanced vetting before activation. Enforced by migration 0009 and tested (`database/tests/06_customer_category_rules.sql`). Resolves O-15 for political organisations ([ADR-0023](adr/0023-political-organisations-as-customers.md)) | Owner |
| D-14 | 2026-12-21 | The full bar on political organisations (D-13) stays the default. A **limited own-mention monitoring** service is a separate paid add-on that THYRON platform administration can switch on per political organisation (a tick box in the admin section), before deployment or at any time during it, and switch off again. Customers are charged extra for it. Enforced by migration 0011 and tested (`database/tests/08_own_mention_addon.sql`). The add-on price is still to be set (O-16) | Owner |
| D-14a | 2026-12-21 | The add-on lets political organisations **monitor coverage of their own communications**, as well as mentions of their own name. Implemented as the term type `own_publication`, which must name one of the organisation's own published content items; all D-14 limits still apply. Enforced by migration 0012 and tested in `database/tests/08_own_mention_addon.sql` | Owner |
| D-15 | 2026-12-21 | ADR-0027 approved: THYRON super administrators onboard every customer, an agency included, through `POST /global/tenants`, which replaces F's `POST /agencies`; memberships come only from accepted invitations, with grant authority checked in the database; the tenant owner alone changes the organisation structure; a THYRON commercial administration role keeps contracts, licences and module entitlements; modules need an active licence and the country's availability | Owner |
| D-16 | 2026-12-21 | ADR-0028 approved: the account lifecycle is enforced in the database (registration by a tenant owner or a client administrator of the workspace with the communications module; ownership only from recorded verifications; connection only with verified ownership, an active authorisation and a platform available globally and nationally); platform tokens are kept only in a credential vault, the database holding references; consent uses OAuth 2.0 with PKCE and a server-side code exchange; connectors are configured only from THYRON's official developer registrations; revocation stops access at once | Owner |
| D-17 | 2026-12-22 | ADR-0029 approved: customers ask AI only for catalogued task types, the database choosing the agent and recording the requester; people create, cancel and review tasks and only the AI worker executes them, in a region the country allows for AI processing; agent tools are fixed by THYRON and checked at every recorded step, a tool the model asks for and its agent lacks being refused and logged; task and monthly token budgets; the customer's suspension and THYRON's agent and task-type switches stop new and running work; untrusted material is kept apart from instructions; every model call goes through the provider-independent gateway, the model and region from configuration and the key server-side only; AI drafts are disclosed new versions for a person's review, sources are verified only by people, and no agent publishes; the content and AI paths are open to the four content roles, beyond F's content creator | Owner |
| D-18 | 2026-12-22 | ADR-0030 approved: a content item's status changes only through the editorial workflow, every change recorded with who and why; a review is asked for by a content role on the latest version of a draft, one at a time, with no version added during it; a decision answers an open review and comes only from a person holding `approval.decide`, never the author or the requester of an AI draft, on the exact text (SHA-256), with every source verified and a reason for any refusal; sources are frozen once approved; only the approved latest version of an approved or published item is published; a correction reopens approved or published content with a reason and a public notice and is closed by the next approval; a withdrawal by `approval.decide` is final and cancels queued publishing; archiving is final; the review path is open to the four content roles, beyond F's content creator | Owner |
| D-19 | 2026-12-22 | ADR-0031 approved: publishing jobs are queued only by a holder of `publishing.create`, one per account with an idempotency key per request, and only the publishing worker's database functions move them; the gate (approval, account, module, approved latest version) is checked again at each attempt, kill switches hold jobs and the platform's and customer's rate limits are respected; one attempt at a time, committed before the platform is called, at most five, retried only when the platform says so; an ambiguous result is never retried until a lookup by the idempotency key finds no post; receipts are recorded once and move the item to published; withdrawn items' posts are taken down where the platform allows; campaigns never change and their attribution, sponsor disclosure and the AI disclosure are published with each post; connectors use only the platform's official API as configured | Owner |
| D-20 | 2026-12-22 | ADR-0032 approved: legal authorisations are recorded by an authorisation officer, verified by a second person, never edited (a renewal is a new authorisation), revoked with a reason and expired by the worker, stopping or pausing the collection that relies on them; collection tasks are drafts created by authority with a closed query vocabulary, activated only under a covering authorisation and licence; observations and alerts are written only by the monitoring worker, kept for the tenant's retention period unless a legal hold covers them, with alert ALR-09 above an authorisation's volume threshold; analytics reports come from a fixed catalogue and hold only aggregates of the workspace's own data, with no voter, persuasion or person report | Owner |
| D-21 | 2026-12-22 | ADR-0033 approved: cases are opened by a case investigator, who becomes lead, and a crime-intelligence case only under an active authorisation; cases are suspended when their authorisation is revoked or expires, closed with a reason and archived as final; access is granted by need to know by the lead or a manage holder, never to oneself, at enforced read, contribute and manage levels, and revoked with a reason; consequential findings are released only by a second person, recorded by the database; evidence is stored write-once and registered by the evidence custodian, registration being its first custody event; custody is recorded by authority with the signed-in person as actor, sealed items are not analysed and disposal waits for no legal hold; an integrity failure is refused and declared as a SEV2 incident; court exports re-check every hash, record an exported custody event per item and a manifest hash, and are verifiable on a clean machine; AI summarises only topic-level observations, as untrusted material, with personal data left out unless anonymised | Owner |
| D-22 | 2026-12-22 | ADR-0034 approved: incidents are declared by an incident coordinator with a commander who holds incident authority, changed only by the commander or a coordinator with a reason, and every declaration and change is logged by the database in an append-only log; acknowledgement targets follow the severity; a SEV1 or SEV2 is closed only with a post-incident review date within 5 or 10 business days of resolution, and a closed incident is final; the audit log is read and verified only by the auditor and the compliance officer, within the tenant, and each reading is audited; compliance cases are owned by a compliance officer and closed with an outcome; data subject requests are due within 30 days, worked on only after identity verification, extended once with a reason to at most 90 days, and completed with a response or refused with a reason; legal holds have a checked scope and are released once with a reason; retention policies are never retroactive and never changed | Owner |
| D-23 | 2026-12-22 | ADR-0035 approved (M10): deployments described in Terraform for the four technical modes, each stack outputting its registration; registrations kept by THYRON commercial administration, checked by the database against residency, keys and access rules, changed only with a logged reason and never deleted; the customer's data export complete, in open formats, with a verified manifest, isolated per tenant and starting the 30-day deletion clock on confirmed receipt at exit; signed release bundles; offline licence files; a 30-day grace period after a subscription ends, in the licence file and in the platform, keeping only what was running; signed, numbered cancellation lists shipped with every release and update, and an optional renew-by date per contract (never for perpetual or sovereign licences); signing keys held in hardware security modules and used by two officers at a recorded ceremony, key files for development only; an on-site sovereignty check; backups proven by restoring them | Owner |
| D-24 | 2026-12-22 | ADR-0036 approved (M11): tenant isolation proved by a suite generated from the schema and by calling every customer route with another tenant's identifiers; load scenarios in k6, with capacity measured against staging; reliability tested with injected faults in CI; each fault found fixed in a migration and its test then run, open faults kept as skipped tests until fixed or accepted | Owner |
| D-25 | 2026-12-22 | Milestones M13–M15 adopted (roadmap §2.1): THYRON is a global platform and the US is its first market. M13 user applications; M14 multi-country and sovereign national deployment; M15 global scale and partner ecosystem | Owner |
| D-26 | 2026-12-22 | ADR-0037 approved (M12): a release is ready only when evidence says so, for each target jurisdiction and platform, and missing or invalid evidence never counts as passed; one signed legal assessment per launch jurisdiction; monitoring written once and labelled per deployment and country, every alert with a runbook; pilots provisioned in any country from data through the platform's own API, legal rules only as drafts for counsel; contracts in the customer's country's currency, with no fixed default; a factual legal pack for counsel per jurisdiction | Owner |
| D-27 | 2026-12-22 | ADR-0038 approved (M13): the client portal, the agency portal and the staff console built on one foundation (a typed API client, browser sign-in with tokens in memory only, runtime configuration per deployment, every country's formats from data) and one accessible design system that works right to left; browsers reach the API only from each deployment's listed origins; the API remains the only authority; the staff console only on THYRON's internal instance; the development sign-in provider for development and tests only; a provisional theme until the brand palette and typography are decided | Owner |
| D-28 | 2026-12-23 | ADR-0039 approved (M14): the hybrid link between a customer's on-premises plane and THYRON (private CA, mutual TLS, an outbound-only agent; no customer content crosses); evidence on object-locked storage; verified deletion after exit, with a signed deletion certificate; in-country AI from a self-hosted inference server with signed model packs; the offline sovereign installation kit and the on-premises reference; Ghana prepared as the candidate second launch country, its launch still the owner's separate decision | Owner |
| D-29 | 2026-12-23 | ADR-0040 approved (M15): data and control planes chosen by configuration, with THYRON's global control plane active in several regions and each customer served only from its home region, refused before any of its data is read; data-plane recovery stays within its registered backup locations; worker autoscaling on queue depth per country; the certified-partner registry with a two-person rule for certifications, and in-country support only by a covered partner, with commercial terms held as references; mobile-first customer portals installable from the browser, tokens still in memory only; reproducible, signed images with SBOM and provenance, checked offline with THYRON's own keys; the external penetration-testing programme with its release gate, and ISO 27001 and SOC 2 readiness maps. Still open: the control-plane regions, the partner model and its commercial terms, which certification first and the testing firm, the `image` key holder and cosign key service | Owner |
| D-30 | 2026-12-23 | Milestone M16 adopted (roadmap §2.2): production readiness before a first real customer, with no new product scope. It builds what ADR-0035 to ADR-0040 list as not built (production infrastructure for the control plane and the first country, edge routing, queue-based scaling in the cluster, the production identity provider, signed releases with keys in an HSM, real-device testing, the first external penetration test) and is accepted on a full rehearsal on production infrastructure with synthetic data. Still open: the cloud provider and regions, the identity provider, the HSM and key holders, the first launch country and pilot customer, the testing firm | Owner |
| D-31 | 2026-12-23 | ADR-0041 approved (M16): production infrastructure behind provider-neutral contracts, with a reference implementation that decides nothing; the global control plane with one writer and cross-region replicas, failover scripted and confirmed by an operator; the first country's data plane and the edge with every country and region an input; signed releases with every workflow action pinned and keys in an HSM, rehearsed end to end; production sign-in specified by requirements and checked with the API's own verifier rather than a product chosen; the partner-expiry check on the control plane; the rehearsal harness, in which missing infrastructure never counts as a pass. Still open: the cloud provider and regions, the identity provider, the HSM and key holders, the launch country and pilot customer, the testing firm | Owner |
| D-32 | 2026-12-23 | M16 owner choices: Uganda is the first launch country, with a pilot customer there (customer not yet named); Opalava is the penetration-testing firm for the first external test. The cloud provider was given as "Wankong" and is to be confirmed with its regions; the production identity provider and the HSM with its key holders are still open | Owner |

## 2. Baseline 1.0 decisions table (source C, with later changes marked)

| Decision | Baseline | Later change |
|---|---|---|
| Product | (working name) | THYRON (D-08) |
| Engineering baseline | Baseline 1.0 | Global Architecture Specification 2.0 (D-09) |
| Initial country | United States | — |
| Future expansion | Multiple countries | Any nation or system (D-06) |
| Customer structure | Multi-client agency | Configurable organisation types and hierarchy (D-06; R-09) |
| Account capacity | 1,000+ | — |
| Hosting | Hybrid | Vendor-operated, customer-operated and hybrid (D-07) |
| Commercial model | SaaS + managed services | Subscription + perpetual licensing, implementation, managed services (D-07) |
| Architecture | Modular, multi-tenant | — |
| Backend | NestJS | — |
| Frontend | Next.js | — |
| Database | PostgreSQL | — |
| AI | Provider-independent orchestration | — |
| Security | Zero Trust | — |
| Deployment | Kubernetes | — |
| IP model | Proprietary | — |
| Initial roadmap | 12 months | Milestones M1–M12 and F's build order (D-09) |

## 3. Decisions still open

| # | Question | Raised by |
|---|---|---|
| O-01 | Does a self-service tier for small organisations survive E's pricing? (R-03) | A, C vs E |
| O-02 | ~~Are political organisations a customer category under E's positioning? (R-04)~~ **Decided: D-12** | D vs E |
| O-03 | Approve the unified module catalogue (R-05) | B, C, E |
| O-04 | Approve the commercial-to-technical deployment mapping (R-06) | C, E |
| O-05 | Approve the configurable organisation hierarchy model (R-09) | C, D |
| O-06 | Approve the commercial schema (R-10) | E |
| O-07 | Commission the technical specification of the intelligence modules (R-11) | E |
| O-08 | One home for the "Extensive national implementation" price line (R-12) | E |
| O-09 | Group ecosystem: is WANKONG the parent, and which group products does THYRON use? (R-14) | A |
| O-10 | Legal entity, operating jurisdiction of the company itself, and first pilot customer | E §14.4 |
| O-11 | Reinstate a compliance agent, or leave compliance checking wholly to the compliance service? (R-16) | A, C vs F |
| O-12 | Approve F's API paths over C's, and the split between requesting review and recording approval (R-17, R-18) | C, F |
| O-13 | Approve the RLS hardening (R-20) before M1's first migration | F |
| O-14 | Approve the event additions in 05, section 4.3 (R-21) | C, E, F |
| O-16 | Price of the own-mention monitoring add-on (D-14): amount, period (monthly, annual or one-off) and whether it varies by edition or number of terms | Owner |
| O-15 | Per-category configuration under D-12: the modules each category may license, its permission model and governance requirements. **Political organisations decided (D-13).** The other five categories are still to be defined | D, editor |

---

## 4. Proposals implemented, awaiting owner approval (2026-12-21)

To make the baseline buildable and testable, the editor implemented the recommended resolution of the open items below in the database, the contracts and the specifications. **This is not an owner decision.** Each choice is recorded in an ADR and can be reversed before M1 ends. Once the owner approves an item, it moves to section 1 as a D-number.

| Open item | Implemented as | ADR | Where |
|---|---|---|---|
| O-03 (R-05) | One catalogue of 11 modules, seeded in `global.service_modules` | [ADR-0005](adr/0005-one-unified-module-catalogue.md) | 02 §9.4; migration 0002 |
| O-04 (R-06) | Commercial model mapped to technical mode, enforced on every deployment registration | [ADR-0006](adr/0006-commercial-deployment-models-mapped-to-technical-modes.md) | 10 §2; migration 0004 |
| O-05 (R-09) | Tenant → organisations → configurable units → workspaces; agencies serve clients through engagements. This deviates from F's SQL | [ADR-0003](adr/0003-organisation-hierarchy-above-workspaces.md) | 06 §3.1; migration 0003 |
| O-06 (R-10) | Contracts, licences, entitlements, maintenance, registrations, usage, milestones and invoices, with E's rules as database constraints | [ADR-0004](adr/0004-commercial-system-in-the-database.md) | migration 0004; 13 §7 |
| O-07 (R-11) | Intelligence modules specified and their safeguards enforced | [ADR-0011](adr/0011-intelligence-modules-specified-and-enforced-in-the.md) | [19](19-intelligence-modules.md); migration 0006; 13 §8 |
| O-11 (R-16) | `compliance_advisory` agent reinstated; advisory only, cannot block or publish | [ADR-0016](adr/0016-compliance-agent-reinstated-as-advisory-only.md) | 03; migration 0002 |
| O-12 (R-17, R-18) | F's API paths; review requests kept separate from recorded approvals | [ADR-0017](adr/0017-f-s-api-paths-govern-c-s.md), [ADR-0018](adr/0018-approvals-record-decisions-review-requests-are-separate.md) | 07; OpenAPI contract |
| O-13 (R-20) | RLS forced, non-owner application roles, context fails closed; tested | [ADR-0020](adr/0020-forced-row-level-security.md) | migration 0008; `database/tests/01_tenant_isolation.sql` |
| O-14 (R-21) | F's event catalogue governs; envelope written through the transactional outbox | [ADR-0021](adr/0021-event-names-f-s-catalogue-governs-transactional.md) | 05 §4; migration 0007; event schema |

Still open with no implementation choice made: O-01, O-08, O-09 and O-10 (O-02 was decided as D-12). A new item, O-15, defines the per-category configuration. These are business decisions; see [00 §8](00-executive-summary.md).
