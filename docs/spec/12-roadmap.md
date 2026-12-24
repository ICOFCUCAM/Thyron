# 12 — Implementation plan and milestones

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-12 |
| Version | 1.1 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-21 |

This is the implementation document: the order to build THYRON in, and for each milestone the parts of the specification it implements and the acceptance tests that prove it. The order is set by source F. The commercial roadmap (seven phases) in [11, section 17](11-commercial-architecture.md#17-implementation-roadmap-for-the-commercial-architecture) runs alongside. Source C's earlier build order and source A's five-phase plan are in the [appendix](appendix-superseded.md) (R-13).

---

## 1. Final engineering directive (source F)

The first development release must implement the foundations in this order:

1. Global Control Plane.
2. National Configuration Engine.
3. Tenant and Organisation Management.
4. Module Entitlement Engine.
5. Identity and Access Management.
6. Account Control Plane.
7. AI Orchestration.
8. Content and Editorial Services.
9. Publishing Infrastructure.
10. Intelligence and Analytics.

Do not start with bulk account operations or autonomous publishing.

First establish the platform's global identity, tenant isolation, security model, configuration system and service boundaries.

Do not attempt to build all 1,000-account capabilities at once. (Source A)

### 1.1 Foundational decisions (owner, D-11)

The owner's words (2026-12-21):

> The implementation will be organised around four foundational decisions:
>
> 1. Global platform with independently configurable national environments.
> 2. Multi-tenant architecture supporting agencies, governments, institutions and enterprises.
> 3. Modular services that customers select and activate independently.
> 4. Hybrid infrastructure supporting shared cloud, dedicated cloud and private deployments.

Every milestone, service and table traces back to one or more of these. The table shows where each decision is carried through.

| Decision | Planes and specification | Database (built and tested) | Milestones | Proven by |
|---|---|---|---|---|
| 1. Global platform, independently configurable national environments | Global Control and National Configuration planes; [02 §1–8](02-platform-architecture.md); [09](09-governance-compliance.md) | `global.*`, `national.environments`, versioned `configuration_versions`, `jurisdictions` and counsel-approved `jurisdiction_profiles`; an environment cannot be activated without an approved profile (0002) | M2, M3 | `03_commercial_rules.sql` (activation gate); F-001 |
| 2. Multi-tenant: agencies, governments, institutions, enterprises | Organisation Management plane; [02 §7](02-platform-architecture.md); [06 §3.1](06-database-schema.md#31-implemented-relational-model-migrations-00010008); [ADR-0003](adr/0003-organisation-hierarchy-above-workspaces.md) | `organisation.tenants` typed as government, public institution, enterprise, agency and others; organisations, configurable units, workspaces; agency client engagements (0003); forced row-level security (0008) | M1, M4 | `01_tenant_isolation.sql`; F-002, F-003, F-013; S-001 |
| 3. Modular services selected and activated independently | [02 §9.4, §11](02-platform-architecture.md); [19](19-intelligence-modules.md); [ADR-0005](adr/0005-one-unified-module-catalogue.md) | `global.service_modules` (11 modules), `national.service_availability`, `commercial.module_entitlements` per tenant or workspace; `security.module_enabled()` checked by the database before publishing and collection (0002, 0004–0006) | M4, then each module's milestone | `02_publishing_controls.sql`, `03_commercial_rules.sql`, `04_intelligence_controls.sql`; F-004, F-005; C-004, C-005 |
| 4. Hybrid infrastructure: shared cloud, dedicated cloud, private | Infrastructure and Security plane; [10](10-deployment-infrastructure.md); [ADR-0006](adr/0006-commercial-deployment-models-mapped-to-technical-modes.md) | `commercial.deployment_registrations` with technical modes `shared_cloud`, `dedicated_cloud`, `private` and `hybrid`, and the data, processing, backup and AI locations; each mode must match its commercial model (0004) | M10 | `03_commercial_rules.sql`; C-009; NFR-DR-*, NFR-DRS-* |

Notes:
- **Decision 2 names four customer types.** The owner has since adopted six categories (D-12): national governments, political organisations, public institutions, communications agencies, NGOs and international organisations, and enterprises. All are already values of `tenant_type` (migration 0003). Each category's modules, permissions and governance are defined under O-15. Political organisations are settled (D-13): enhanced vetting, and no intelligence or evidence modules (migration 0009).
- **Decision 4 includes hybrid.** It is a combination of the modes it names: the control plane runs in THYRON's cloud and the data plane runs in the customer's private environment.


---

## 2. Development milestones (source F)

| Milestone | Deliverable |
|---|---|
| M1 | Repository, CI/CD, identity and database foundations |
| M2 | Global control plane |
| M3 | National configuration engine |
| M4 | Agency and multi-tenant management |
| M5 | Account control plane |
| M6 | AI orchestration and content studio |
| M7 | Editorial governance |
| M8 | Publishing and integrations |
| M9 | Intelligence and analytics |
| M10 | Hybrid infrastructure |
| M11 | Security and scale validation |
| M12 | Initial US commercial deployment |
| M13 | User applications (D-25) |
| M14 | Multi-country and sovereign national deployment ([ADR-0039](adr/0039-multi-country-and-sovereign-deployment.md)): the hybrid link (private CA, Plane A gateway, outbound-only Plane B agent; no customer content can cross); evidence on object-locked storage; verified deletion after exit with a deletion certificate (migration 0028); in-country AI (`self_hosted`) with signed model packs; the offline sovereign installation kit; the on-premises reference; a certification mapping guide; Ghana prepared as the candidate second launch country (legal question pack, release gates, migration 0029 language packs, backup options, launch checklist) | Whether Ghana launches, its backup option and pilot customer; the third country; the HSM and the `deletion` and `model_pack` key holders; the storage lifecycle rule and overlay permissions; a sovereign bundle pipeline and an installer rehearsal on a real cluster; a second cloud provider's Terraform; accreditation by national authorities |
| M15 | Global scale and partner ecosystem ([ADR-0040](adr/0040-global-scale-and-partner-ecosystem.md)): data and control planes chosen by configuration, the global control plane active in several regions, and residency refusals before any tenant data is read (rules K15, K16); worker autoscaling on queue depth per country (migration 0031) and a 50-country load test; the certified-partner registry, certification lifecycle with a two-person rule and in-country support arrangements (migration 0030, staff console); mobile-first customer portals installable from the browser; reproducible, signed images with SBOM and provenance, checked offline (rules K17, K18); the external penetration-testing programme with its release gate; ISO 27001 and SOC 2 readiness maps and an evidence pack | The control-plane regions; the partner model and its commercial terms; which certification first and the testing firm; the `image` key holder and the cosign key service; Terraform and edge routing for the control plane; the Prometheus adapter; running the release workflow; real-device testing |
| M16 | Production readiness ([ADR-0041](adr/0041-production-readiness.md)): provider-neutral Terraform contracts with a reference implementation for the global control plane (writer and cross-region replicas, operator-confirmed scripted failover), the first country's data plane and the edge (rules K19, K20, T8–T10); the Prometheus adapter installed; every workflow action pinned by commit SHA and a full signed release rehearsed locally with keys in a software HSM; the first penetration test's engagement pack; production identity-provider requirements, a conformance checker that uses the API's own verifier, guides and a hardened Keycloak realm generator; the partner-expiry check on the control plane (migration 0032); sign-in from installed iOS apps; production test-site builds; the rehearsal harness | The cloud provider (given as "Wankong", D-32, to be confirmed) and its regions; the identity provider; the HSM and key holders; the pilot customer in Uganda (D-32); the test window with Opalava (D-32); applying the infrastructure and running the full rehearsal on it; the adapter's image digest; real-device testing |
| M17 | Working product ([ADR-0042](adr/0042-working-product.md)): AI in the test site behind deployment settings with a synthetic stand-in; public-information collectors with a reviewed source registry (0034); six social platform profiles with simulators, three publishing text; analytics within NFR-PF-04 at 100 users locally (0033); an efficiency test environment and first local report; built and tested | The AI provider and key; platforms and developer registrations; first public sources; where the efficiency environment runs |
| M18 | Gap closure ([ADR-0043](adr/0043-gap-closure.md)): the contract lifecycle with the §16 approval matrix, documents, amendments, maintenance, milestones, SLAs and renewal alerts (0035); the price catalogue, value lines with the pricing guidance, revenue kept apart from invoices and payments, financial metrics and metered licence limits (0036); customer screens for the whole intelligence workspace with minimum threat detection (0037); the outbox relay, notifications, just-in-time staff access, emergency controls, compliance screens, retention for every data class and session restore (0038); a truthful public website; Uganda's configuration (0039); built and tested | The open choices ADR-0043 lists; D-37 chose Contabo, Wankong Inc as key holder, Claude with OpenAI and Hetzner fallbacks, and FlyttMail (the owner's e-mail platform) for e-mail, which are still to be built (reporting currency, e-mail provider, broker, grant limits, website contacts and legal details, Uganda pilot customer and region) |
| M19 | Production providers ([ADR-0044](adr/0044-production-providers.md)): OpenAI and the Hetzner Inference API beside Claude with an ordered fallback on outages only, never outside the country's permitted regions (0040); the Contabo implementation of the infrastructure contracts with self-run Kubernetes and PostgreSQL, an object-lock check for evidence and runbooks; the FlyttMail adapter with signed delivery reports (0041); the key ceremony with Wankong Inc as custodian; built and tested | Contabo regions and the evidence store; provider order, regions and keys; Wankong Inc's named key holders and the HSM; FlyttMail's deployment |
| M20 | Brand and experience ([ADR-0045](adr/0045-brand-and-experience.md)): the approved identity (D-41) as the design system, generated from the palette, with self-hosted IBM Plex, the logo and one icon set; a command-centre application shell with side navigation, command palette and shortcuts; an accessible SVG chart and map layer and the three dashboards rebuilt on it; the public website rebuilt with no language page; built and tested | A brand designer's refinement, if any; the map tile source; a public enquiry endpoint and security contact; professional review of the French and Arabic wording |
| M21 | Intelligence depth and integrations ([ADR-0046](adr/0046-intelligence-depth-and-integrations.md)): live updates, search, enrichment and alerting; case workbench, evidence viewer, redaction, web capture and the case assistant; co-editing, media library, campaigns and the social inbox; AI controls, prompt library, retrieval, citations and budgets; push, team channels, single sign-on and SCIM, the public API with SDKs, webhooks and guest access; built and tested, with features awaiting owner decisions switched off | The per-country, provider and limit decisions listed in it; professional review of the French and Arabic wording |
| M22 | Trust, scale and customer success ([ADR-0047](adr/0047-trust-scale-and-customer-success.md), D-46): the customer trust centre with session revocation, passkeys, risk-based sign-in, residency, explanations, a verifiable audit chain, transparency reports and ethics review; customer-managed keys, ISO/IEC 27001 and SOC 2 control evidence, vulnerability disclosure and the security pack; code splitting, on-demand languages, page-speed measurement, read replica and cache, NATS, search at scale and national load tests; canaries, two regions, chaos and restore tests, synthetic journeys, service levels, the status page, support tickets and release notes; pilots, onboarding, sandbox, academy, health scores, business reviews, invoicing per country and the billing view; built and tested, with features awaiting owner decisions switched off | The 16 decisions listed in it; certifications and testing earned outside the product; professional review of the French and Arabic wording |
| M14 | Multi-country and sovereign national deployment (D-25) |
| M15 | Global scale and partner ecosystem (D-25) |
| M16 | Production readiness (D-30) |
| M17 | Working product (D-33) |
| M18 | Gap closure (D-34) |
| M19 | Production providers (D-38) |
| M20 | Brand and experience (D-40) |
| M21 | Intelligence depth and integrations (D-43) |
| M22 | Trust, scale and customer success (D-45) |

Note: the directive lists Identity and Access Management fifth, while M1 includes "identity … foundations". Read together: M1 delivers authentication, users and memberships; the full role model, ABAC and least-privilege rules follow once tenants, organisations and entitlements exist (M4).

### 2.1 Milestones M13–M15 (approved by the owner, D-25)

The source milestones end at M12, the first commercial deployment. THYRON is a global platform: the US is its first market, not its scope. These three milestones carry it from one market to many. The owner approved them on 2026-12-22 (D-25).

| Milestone | Deliverable | Why |
|---|---|---|
| M13 | User applications | The platform today is an API with no screens. The applications of [05 §3.1](05-technical-architecture.md) (`global-admin`, `agency-portal`, `client-portal`, `web`) are needed before any customer can work in it, and NFR-AV-05 already measures a web application |
| M14 | Multi-country and sovereign national deployment | A second and third launch country, each with its own national configuration, legal assessment and residency, and the first sovereign deployment run inside a country |
| M15 | Global scale and partner ecosystem | Many countries on one operation: multi-region control plane, certified in-country partners, mobile access and independent assurance |

| Milestone | Build | Specification | Acceptance | Decide first |
|---|---|---|---|---|
| **M13** User applications | One design system and the four web applications on the existing API; sign-in with MFA; every screen in the customer's language, including right-to-left scripts, with dates, numbers and currency formatted per national environment; accessibility to WCAG 2.2 AA; the editorial studio, publishing calendar, case and evidence views, incident console, analytics dashboards and administration screens; no logic in the browser that the API does not enforce | [05 §3.1](05-technical-architecture.md), [07](07-api-contracts.md), [20](20-non-functional-requirements.md) (NFR-AV-05, usability and accessibility) | End-to-end browser tests for the functional tests F-001–F-013; accessibility audit; synthetic checks for NFR-AV-05; the isolation suite repeated through the user interface | Brand and design approval; which application first (recommended: `client-portal`) |
| **M14** Multi-country and sovereign national deployment | The next launch countries through the pilot kit and the per-country legal pack; the hybrid mutual-TLS gateway and Plane B agent; the self-hosted model pack for in-country AI; the installation kit for private and sovereign sites; evidence on object-locked storage; verified deletion after exit with a deletion certificate; a second cloud provider or a reference on-premises build; mapping to each country's certification scheme | [10 §6](10-deployment-infrastructure.md), [09](09-governance-compliance.md), [ADR-0035](adr/0035-hybrid-infrastructure-and-sovereign-delivery.md) "not built" list | Release gates per country; a sovereign deployment installed and verified on site with the on-site check; restore and exit drills per country | Which countries next; the first sovereign customer; the second provider |
| **M15** Global scale and partner ecosystem | A control plane run from several regions, with each country's data staying in place; queue-based autoscaling; the certified-partner programme and in-country support; mobile access; signed images with provenance; recurring external penetration tests; readiness for ISO 27001 and SOC 2 (and country schemes found in M14) | [10 §6.4](10-deployment-infrastructure.md), [11](11-commercial-architecture.md), [23](23-operations.md) | Load tests at the multi-country target; independent audit evidence; partner certification records | The partner model and its commercial terms; which certifications first |

### 2.2 Milestone M16 (approved by the owner, D-30)

M1 to M15 are built, but only on synthetic data and test infrastructure. M16 turns them into a service a first real customer can be put on, in whichever country launches first. It adds no new product scope: it builds the parts that ADR-0035 to ADR-0040 list as "not built yet", and it rehearses the whole service end to end. Proposed by THYRON engineering; the owner approved it on 2026-12-23 (D-30).

| Milestone | Build | Specification | Acceptance | Decide first |
|---|---|---|---|---|
| **M16** Production readiness | Terraform for the global control plane in its regions, with the cross-region replica and its promotion, and for the first country's data plane; edge and DNS routing of staff to a healthy control-plane region and of customers to their home region; the Prometheus adapter, so workers scale on queue depth; the production identity provider (customers and staff) in place of the test sign-in; the release workflow run on GitHub with a real key service, so the first release ships signed, attested images, and the `image`, `deletion` and `model_pack` keys in the chosen HSM; the partner-expiry check moved to the control plane; production builds of the web applications; testing on real phones and tablets, including sign-in from an installed app on iOS; the first external penetration test, with its findings register feeding gate G-03 | [10](10-deployment-infrastructure.md), [23](23-operations.md), [20](20-non-functional-requirements.md), [ADR-0035](adr/0035-hybrid-infrastructure-and-sovereign-delivery.md) to [ADR-0040](adr/0040-global-scale-and-partner-ecosystem.md) "not built" lists | A full rehearsal on production infrastructure with synthetic data: install, sign-in with MFA, publishing, backup and restore, failover of the control plane, and exit with verified deletion; a load test on that infrastructure at the multi-country target; the release gates passing for the launch country with real evidence; a signed release verified offline; no open critical or high penetration-test finding | The cloud provider and regions (control plane and first country); the production identity provider; the HSM product and key holders; the first launch country and pilot customer; the penetration-testing firm |

### 2.3 Milestone M17 (approved by the owner, D-33)

M1 to M16 built the engines, and the test site runs them, but three of them cannot yet do their real job because nothing connects them to the outside world: the content studio runs with no AI provider, no social platform is connected for publishing, and public-information monitoring has no collectors feeding it. The analytics reports also fail under load (the cause is recorded in [tests/load/README.md](../../tests/load/README.md): the per-account and per-item sums scan `analytics.metrics` with no tenant or workspace condition). M17 makes the product do the work customers expect, end to end, and measures how efficient it is. Proposed by THYRON engineering; the owner approved it on 2026-12-23 (D-33).

| Milestone | Build | Specification | Acceptance | Decide first |
|---|---|---|---|---|
| **M17** Working product | AI switched on in the test environment through the existing provider gateway (key held server-side only), with drafting, summaries and the editorial rules working on synthetic content; the monitoring collectors for lawful public sources (news sites and feeds, official publications, platforms' public data through their official APIs), within each source's terms and each country's rules, feeding the existing analysis and alerts; one or two social platforms connected in their test or sandbox mode, so a post goes from draft through approval to the platform and back as a receipt; the analytics queries fixed to stay within NFR-PF-04 under load; a properly sized test environment (not the hosting service used for the test site) with synthetic data, the multi-country load test and the M16 rehearsal harness, and an efficiency report | [03](03-ai-agent-system.md), [04](04-accounts-connectors-publishing.md), [19](19-intelligence-modules.md), [20](20-non-functional-requirements.md), [tests/load](../../tests/load/README.md) | A draft written with AI help, approved by a second person and published to a sandbox account with its receipt; collected public items analysed and raising an alert; the analytics dashboard within its targets at 100 users; the load test at the multi-country target passing on the test environment; the efficiency report (throughput, latency, cost per tenant) | The AI provider for the test environment (an external service or a self-hosted model) and its key; which social platforms first, and THYRON's developer registrations with them; which public sources first; where the test environment runs (any provider, synthetic data only) |


### 2.4 Milestone M18 (owner instruction, D-34)

On 2026-12-23 the owner asked for everything specified to be compared with what is built and every gap closed, including a professional upgrade of the website. The [gap audit](../audit/2026-12-23/README.md) lists each requirement with its status and evidence. M18 closes the gaps that software can close; business and legal activities get the documents and templates they need.

| Workstream | Build |
|---|---|
| Contract lifecycle (spec 11 §4, §9, §16, §17) | API and staff screens for amendments (taking effect on their date), contract documents and the §9.1 template set, maintenance periods, milestones with acceptance gating payment, SLA commitments, renewal alerts (job and metrics); the §16 approval matrix with a second approver; the three declared but missing contract operations, and a contract test that checks both directions |
| Money and capacity (spec 11 §5–8, §11–13) | Price catalogue as data; fees on licences, maintenance and modules with the 3–5× perpetual and 18–22% maintenance guidance; invoices and payments; contracted, recognised, invoiced and collected kept apart; currency exposure; ARR, ACV, TCV, renewal, attachment, backlog and concentration; the §12 scenario model; pilot records; usage metering and enforcement of licence limits, including API rate limits; a customer licence and usage view |
| Intelligence workspace (spec 19) | Customer screens for authorisations, sources and collectors, collection tasks, alerts, observations, threat indicators with minimum threat-detection rules, cases, findings, evidence and custody, court exports, and an auditor view; the source-verification and invitation-acceptance fixes |
| Platform operations (specs 08, 20–23) | Outbox relay with dead-letter handling and notifications; authorisation expiry warnings; just-in-time staff access; kill-switch and staff-control screens; compliance screens (data-subject requests, legal holds, retention, audit log and chain verification); retention for every data class; session restore |
| Website (spec 01, 11, BRAND) | A truthful, professional institutional site in `apps/web`: platform, editions, deployment models, capabilities, trust and security, responsible use, sovereign deployment, partners, procurement and contact, and legal pages; security headers, accessibility, multilingual, no country default |
| Uganda and corrections | Uganda's country configuration, language pack and legal question pack (D-32); specs corrected where they still name the US as first market or give stale counts; traceability rows corrected |

### 2.5 Milestone M19 (owner instruction, D-38)

On 2026-12-23 the owner chose the production providers (D-37) and started M19 to build them. Nothing names a provider as a default: each deployment chooses in its settings.

| Workstream | Build |
|---|---|
| AI providers | OpenAI and the Hetzner Inference API beside Claude in the provider gateway; an ordered fallback per deployment that moves to the next provider only on an outage or overload, never sends a task to a provider or region the customer's country does not permit, and records which provider served each task; simulators and tests for each provider |
| Contabo infrastructure | The provider-neutral infrastructure contracts (M16) implemented for Contabo: servers for the global control plane, a self-run Kubernetes cluster and PostgreSQL with replicas and backups, object storage, and a check that its object lock meets the evidence rules (ADR-0033) or a documented alternative; countries that refuse Contabo keep their data plane in-country (M14) |
| FlyttMail e-mail | A FlyttMail adapter for notification e-mail (its `/v1/emails` API, bearer key, idempotency keys), delivery events from its signed webhooks, and a simulator from its published contract; off until a deployment configures it |
| Release signing | The key ceremony and runbooks updated for Wankong Inc as the holder of the release-signing keys; the HSM device and named holders remain the owner's choice |

### 2.6 Milestone M20 (approved by the owner, D-40)

The premium upgrade review of 2026-12-24 ([audit](../audit/2026-12-24/premium-upgrade.md)) found the engine ahead of competitors but the presentation behind them: a provisional colour theme, no logo mark, a website of text in boxes, crowded application headers and no charts, maps or timelines anywhere. M20 turns THYRON's look and daily use into a premium product without weakening any rule: no country defaults, no invented customers, figures or certifications, and every action still governed and audited. It covers review items 1–125.

| Workstream | Build | Review items |
|---|---|---|
| Brand and design system | The brand identity (logo mark and icon set, palette with a signature accent and colour-blind-safe chart colours, licensed typefaces covering every script in use, motion rules) turned into one design-token package that replaces `provisional.css`; light, dark and high-contrast themes; a density setting; skeleton loaders; a component gallery; branded PDF and e-mail templates | 1–24 |
| Application shell | A collapsible side navigation with module icons; a compact top bar with workspace switcher, global search, a notification bell with an unread count and a user menu holding language, theme and density; a command palette and keyboard shortcuts; data grids with saved views; designed empty states; role-based first-run checklists; plain-language labels for technical codes | 81–100 |
| Dashboards and visualisation | One accessible charting and mapping layer on the design tokens, with a data table and text summary behind every chart; role dashboards with trends, sparklines and drill-down; incident and case timelines; a situational map where location is lawful and present; a publishing calendar; the staff console's deployment map, revenue and capacity charts; a wallboard mode | 101–125 |
| Website rebuild | The public site on the new brand: opening in the visitor's browser language with no language splash page; a hero with a truthful product visual; module tour pages with screenshots and diagrams; an interactive platform diagram; a trust centre; sector and use-case pages; a procurement hub; demonstration and pilot requests into commercial administration; Core Web Vitals in the green on mobile; an external WCAG 2.2 AA audit | 25–80 |

| Decide first | Why |
|---|---|
| Who creates the brand identity | A designer or brand agency should own the logo mark, palette and typefaces; engineering then builds them into the tokens. Without one, engineering proposes a provisional identity for the owner to approve |
| Typeface licences | Display and text faces must cover Latin, Arabic and the scripts of each launch country, licensed for web, apps and PDF |
| Product imagery | The website may show only real screens of THYRON with synthetic data, never invented customers |
| Map data | The map layer needs a tile source that is licensed and, in sovereign installations, served in the country |

### 2.7 Milestone M21 (approved by the owner, D-43)

M20 made THYRON look and feel premium. M21 deepens what it does, from the premium upgrade review ([audit](../audit/2026-12-24/premium-upgrade.md)) items 126–200, and closes the data gaps the M20 dashboards found. Items 201–245 (trust, scale and commercial) are left for a later milestone timed with the first country launch.

Every M21 feature stays inside THYRON's binding limits (spec 09, the website's "What THYRON never does"):
- no covert influence;
- no profiling of individuals for persuasion;
- no mass surveillance;
- personal data flagged and minimised;
- every AI and data action governed, approved where the rules require it, and audited;
- nothing defaults to a country, language, currency, region or time zone.

| Workstream | Build | Review items |
|---|---|---|
| Live intelligence | Observations and alerts streamed into open screens (server-sent events); server-side search across alerts, cases, content and sources, each result checked against permissions, for the command palette and a search page; date filters on list endpoints; entity extraction with personal-data flags; narrative clustering that is explained and reviewable; governed machine translation through the AI provider chain; near-duplicate and coordinated-activity detection about narratives and accounts, never about private individuals; source credibility over time with analyst override; watchlists of topics, terms and official accounts; alert rules built visually with a dry run on the last 30 days; alert grouping, snooze and escalation; on-call schedules; saved searches with alerts | 126–135, 146 |
| Cases and evidence | Case templates and checklists; an evidence viewer for images, video, documents and web captures, with hash verification shown; forensic web capture of public pages (WARC, timestamped) where the country's rules allow it; redaction recorded in custody; court bundles with a printable custody report; notes with mentions, tasks with due dates, and structured analytic techniques stored with the case; an AI assistant over the case's own records only; briefing notes from selected findings, routed through editorial approval; licensed and partner feed imports; exports to customers' systems through signed webhooks; a legal-authorisation expiry calendar with renewal | 136–145, 147–150 |
| Content studio and media | A rich editor with real-time co-editing, comments and suggestions resolved before approval, and side-by-side version comparison; platform previews; a media library with rights, expiry and required alternative text; media on content versions, so that image and video platforms can publish; per-platform resizing, captions and subtitles; templates, approved message blocks and a crisis kit of pre-approved holding statements; linked language variants reviewed together; style and readability checks; every claim linked to its source before approval; a campaign planner with results; best-time suggestions explained; scheduled token refresh for connected accounts; a social inbox for replies to official accounts; approval on mobile with step-up; withdrawal and correction on every platform in one action; campaign reports | 151–170 |
| AI controls | Provider order, regions and keys configured in the staff console; per-customer choice of permitted providers within each country's rules; a versioned prompt and agent library with an evaluation harness for quality, bias and safety before release; retrieval over each customer's own approved documents, isolated per tenant; citations and confidence on every output; cost budgets and alerts; streamed responses in the studio; feedback on outputs feeding evaluations; a customer-facing AI transparency page from the provider-call record; the self-hosted model packaged for sovereign installations; governed speech-to-text and image text extraction for public sources; disclosure labels on published content where required; the kill switches given clear status for customers | 171–185 |
| Mobile, collaboration and integrations | The installable app with push notifications for critical alerts and quiet hours; a recorded team channel per incident and case; meeting links and minutes on incidents; calendar feeds; single sign-on with the customer's identity provider (OIDC and SAML) and SCIM provisioning; document and calendar integrations; a public, versioned API with workspace API keys and TypeScript and Python SDKs; signed outbound webhooks; governed automation; open import and export formats (CSV, JSON, STIX for threat indicators); read-only briefing links with expiry and watermark; watermarked exports; time-boxed, audited guest access for external counsel on one case; a portal for certified partners | 186–200 |

| Decide first | Why |
|---|---|
| Order and scope | Five workstreams of this size are larger than any milestone so far. Engineering recommends live intelligence and search first, then cases and evidence, content studio, AI controls, and mobile and integrations; the owner may cut or reorder them |
| Coordinated-activity detection | It must analyse narratives and accounts acting together, never build profiles of individuals; the responsible-use rules and each country's legal pack must permit it |
| Web capture | Forensic capture of public pages must be lawful in each country where it is switched on; it stays off until the country's legal pack allows it |
| Translation, speech and image providers | They run through the AI provider chain, so each country's permitted processing regions apply; the owner chooses whether they are used at all |
| Push notifications | Web push sends through the browser makers' push services; for sovereign installations the owner decides whether that is acceptable or push stays off |
| Guest access and shared links | External access to a case or a briefing widens who sees customer data; the owner sets the limits (duration, approvals, watermarking) |
| Public API and SDKs | A public API is a long-term contract; the owner decides its first scope and versioning policy |

### 2.8 Milestone M22 (approved by the owner, D-45; implemented, ADR-0047, D-46)

M20 and M21 made THYRON look premium and work in depth. M22 makes it ready for its first national launch: customers can see and prove how their data is protected, THYRON runs and is measured at national scale, and customers are brought on, trained and served from inside the product. It covers review items 201–245 of the premium upgrade review ([audit](../audit/2026-12-24/premium-upgrade.md)).

Some of those items are not software: certifications, an independent penetration test, a bug bounty, an advisory board, analyst relations and awards. M22 builds what supports them (control evidence, the vulnerability disclosure page, the documentation pack), but they are earned outside the code and shown only once real.

The same binding limits as before apply:
- nothing defaults to a country, language, currency, region or time zone;
- no claim, figure or certification is shown before it is true;
- every action is governed and audited.

| Workstream | Build | Review items |
|---|---|---|
| Customer trust centre | A security centre for each customer: sign-ins, devices, sessions, API keys and staff access grants, with revocation; passkeys (WebAuthn) offered as the second factor; risk-based sign-in (new device, unusual location) with step-up; where each record is stored, shown on the record; compliance reports one click away (data-subject requests, retention, holds); explainability panels (why an alert fired, why a request was refused); a published tool with which customers verify the tamper-evident audit chain themselves; transparency reports (government requests and refusals); an ethics review before sensitive use cases are switched on; plain-language summaries beside legal text | 201–203, 205, 210–215 |
| Keys and compliance evidence | Customer-managed encryption keys per tenant (bring your own key) through the existing key service, with rotation and revocation and a clear account of what revocation makes unreadable; automatic collection of control evidence mapped to ISO/IEC 27001 Annex A and SOC 2, exported for auditors; a vulnerability disclosure page and security contact (`security.txt`); the procurement-ready security and privacy documentation pack and reference architectures per deployment model, generated from the specifications | 204, 206, 242, 243; supports 207–209 |
| Performance and scale | Sub-second application pages (code splitting, caching, prefetching) with budgets enforced in CI; real-user monitoring of speed by country, served by THYRON itself with no third-party script and no personal data; read replicas and caching for dashboards; the outbox relay on a message broker for high-volume events; search tuned and partitioned for observations at national volume; repeatable load tests at a country's projected volume, run before each launch | 216–220, 226 |
| Reliability and operations | Zero-downtime deployments with canaries and automatic rollback; the control plane active–active across two regions; scheduled chaos tests of failover; backups proven by automatic restore tests, reported as metrics; synthetic monitoring of every critical journey; service levels per edition, measured and reported; a customer-facing status page with incident history, hosted apart from the platform; support tickets with priority and SLA timers in the staff console; release notes generated from changes, in every language | 221–225, 227–230 |
| Customer success and commercial | A guided pilot with success criteria tracked in the product; an onboarding wizard (organisation, people, accounts, sources, first rule); sample data and a sandbox workspace for training; a training academy with courses and certificates for customer staff and a partner track; a health score per customer (adoption, usage, issues) and renewal and expansion insights for THYRON staff; quarterly business review reports from the data; contracts and invoices localised per country; a self-service billing view (invoices and payments, no catalogue prices) | 231–237, 239–241 |

Not built, because they are earned or run outside the product: ISO/IEC 27001, SOC 2 Type II and national certifications (207), the yearly independent penetration test (208), a bug bounty programme (209), a customer advisory board (238), analyst relations (244) and awards (245). Each appears on the website only when real.

| Decide first | Why |
|---|---|
| Order and scope | Five workstreams again. Engineering recommends trust centre, reliability and performance first, because they gate the first country launch, then keys and evidence, then customer success; the owner may cut or reorder them |
| Customer-managed keys | Which key services each country accepts (an in-country HSM or KMS), and whether Wankong Inc's key-holding role (D-37) extends to it; revoking a customer's key makes its data unreadable, so the procedure needs the owner's approval |
| Passkeys | Whether passkeys become the default second factor or an option beside authenticator apps; this changes every person's sign-in |
| Real-user monitoring | It measures real people's page speed; the owner confirms it may run (no personal data, no third party) and in which countries |
| Message broker and second region | Which broker (for example NATS or Kafka) and which second Contabo region for the active–active control plane; both add infrastructure cost |
| Status page and service levels | Where the status page is hosted, apart from the platform, and the service levels promised per edition, which become commercial commitments |
| Transparency reports and ethics review | What THYRON publishes about government requests, how often, and who sits on the ethics review |
| Training academy and sandbox | Whether courses and certificates are written by THYRON or by partners, and what sample data may show (synthetic only, never a real country's data) |
| Invoices per country | The legal entity, tax and invoice rules in each launch country, starting with Uganda; counsel and an accountant confirm them |
| Certifications and testing | Which certification to pursue first, the penetration-test firm (Opalava was named for the first test) and the bug bounty platform; these are owner and budget decisions, not code |

---

## 3. Milestone implementation map (editor's reorganisation)

For each milestone: what to build, where it is specified, which tests prove it, and which open decisions must be settled first.

| Milestone | Build | Specification | Acceptance tests ([13](13-acceptance-tests.md)) | Decide first | C stage |
|---|---|---|---|---|---|
| **M1** Repository, CI/CD, identity and database foundations | Monorepo; CI/CD; database migrations from F's initial SQL with RLS hardening; OIDC sign-in; users and memberships; audit events table; observability | [14](14-repository-governance.md); [06 §1–5](06-database-schema.md); [05 §2](05-technical-architecture.md); [08 §1](08-security.md) | S-002, S-006; RLS cases in 06 §5.3 | R-20 (RLS hardening) | 1 |
| **M2** Global control plane | Country registry; module registry; connector registry; product versions; deployment registry; global monitoring | [02 §1.1, §2 level 1](02-platform-architecture.md); [07 §2.1](07-api-contracts.md); events `global.*` | — (supports F-001) | — | 1 |
| **M3** National configuration engine | National environments; versioned configuration packages; country rules registry; jurisdiction profiles; localisation | [02 §1.2, §3–6, §8](02-platform-architecture.md); [07 §2.2, §3.1](07-api-contracts.md); [09 §2–3](09-governance-compliance.md) | F-001; F "multiple national environments", "independent countries" | — | 2 |
| **M4** Agency and multi-tenant management, with the module entitlement engine and full IAM | Agencies, clients, workspaces; configurable organisation units; memberships and invitations; roles (RBAC + ABAC); module entitlements; licence and entitlement records | [02 §1.3, §2, §7, §11](02-platform-architecture.md); [06 §7–8](06-database-schema.md); [07 §2.3, §3.2](07-api-contracts.md); [08 §4](08-security.md) | F-002–F-005; S-001, S-007; F-013; C-001–C-005 | R-09 (hierarchy), R-10 (commercial schema), R-05 (module catalogue) | 2 |
| **M5** Account control plane | Account registry; ownership verification; OAuth connect; credential vault; health checks; revocation; rate-limit registry | [04 §1–7](04-accounts-connectors-publishing.md); [07 §2.4, §3.3](07-api-contracts.md); [08 §5](08-security.md) | F-006, F-007; S-003 | — | 3 |
| **M6** AI orchestration and content studio | LLM Provider Gateway; supervisor and agents; AI task lifecycle; content assets, versions and sources; media workers | [03](03-ai-agent-system.md); [05 §2](05-technical-architecture.md); [07 §2.5, §3.4](07-api-contracts.md); [08 §6](08-security.md) | F-008; S-005, S-010 | R-07 (AI provider), R-16 (compliance agent) | 4 |
| **M7** Editorial governance | Review requests; approvals bound to exact versions; disclosures; correction and withdrawal | [09 §1 B](09-governance-compliance.md); [07 §3.5](07-api-contracts.md) | F-009 | R-18 (approval endpoint) | 4 |
| **M8** Publishing and integrations | Publishing jobs, attempts and receipts; idempotency; reconciliation; platform connectors | [04 §6–8](04-accounts-connectors-publishing.md); [07 §2.6, §3.6](07-api-contracts.md); [08 §3](08-security.md) | F-010, F-011; S-004; scale "no duplicate publication" | — | 5 |
| **M9** Intelligence and analytics | Public information monitoring; analytics snapshots; reports; intelligence modules once specified | [02 §9.1 layers 6–7](02-platform-architecture.md); [05 §5](05-technical-architecture.md); [07 §2.7, §3.7](07-api-contracts.md) | F-012 | R-11 (intelligence modules) | 6 |
| **M10** Hybrid infrastructure | Terraform; dedicated and private deployments; secure connectivity; data portability; deployment registrations | [10](10-deployment-infrastructure.md) | Reliability tests; S-009; C-009, C-010 | R-06 (deployment mapping) | 7 |
| **M11** Security and scale validation | Load tests (k6); penetration testing; disaster recovery; tenant-isolation suite | [13 §4–6](13-acceptance-tests.md) | All security, scale and reliability tests | — | 8 |
| **M12** Initial US commercial deployment | US legal review; pilot; launch readiness | [09 §3](09-governance-compliance.md); [11 §14.4](11-commercial-architecture.md#144-institutional-pilots) | Release gates ([13 §9](13-acceptance-tests.md)) | R-03, R-04 | 8 |

These are planning estimates, assuming a properly staffed development team and timely access to platform APIs. (Source A)

---

### 3.1 Progress against the milestones (2026-12-22)

| Milestone | Delivered | Still to do |
|---|---|---|
| M1 | Database migrations with hardened RLS (R-20), roles, audit table and outbox; automated database tests in CI ([database/](../../database/README.md)). npm-workspaces monorepo; `packages/observability` (logging with secret redaction, request ids, OpenTelemetry tracing); `packages/audit-sdk`; `services/core-api` ([ADR-0024](adr/0024-core-api-modular-monolith.md)) with OIDC sign-in, required multi-factor sign-in, memberships, problem+json errors and health probes; CI for type checks, unit tests and integration tests against PostgreSQL; S-002 and S-006 pass | Deployment pipeline (container registry, environments: M10); identity-provider configuration per tenant; membership invitation and revocation endpoints (M4) |
| M2 | Global control plane ([ADR-0025](adr/0025-global-control-plane-staff-access.md)): country, module, connector, version and deployment registries with their lifecycle rules in the database (migration 0013); global operational monitoring (health reports and the `deployment_health` view); THYRON staff sign-in through a separate identity provider and database role that cannot read customer content or credentials; the D-14 add-on switch API with eligibility enforced in the database; platform audit chain and `global.*` events; contract conformance test | Administration screens; outbox relay (delivers the events); deployment pipeline that releases versions (M10) |
| M3 | National configuration engine ([ADR-0026](adr/0026-national-configuration-engine.md)): national environments with languages and language packs, time zones, currency, data residency, cross-border transfer and security settings (migration 0014); one immutable configuration version per committed change, with its reason; the configuration package export; platform and service availability with verification recorded and legal-basis gating; jurisdictions and the rules registry with second-person approval naming counsel; the strengthened activation gate; national administrators bound to one environment by database role and row-level security; the national API, its audit and `national.*` events | Administration screens and configuration wizard; customer compliance officers reading the rules registry (compliance module); outbox relay |
| M4 | Tenant management ([ADR-0027](adr/0027-tenant-management-and-membership-authority.md), migration 0015): customer onboarding by THYRON super administrators with the tenant lifecycle and the national-environment gate; organisations with their own hierarchies, workspaces, agency clients and engagements, changed by the tenant owner only; invitations holding only a token hash, accepted with a verified e-mail address; memberships suspended, restored and revoked, with grant authority, no self-grant and the last owner checked in the database (S-007); THYRON commercial administrators for contracts, licences and module entitlements (`thyron_commercial_admin`); entitlements per customer or workspace needing an active licence and national availability, deactivated at once; customer reads of contracts, licences and entitlements; F-002 to F-005, F-013, S-001 and S-007 pass | Attribute-based access rules (ABAC); invitation e-mails (notifications service); customer self-service module purchase (ADR-0022); administration screens |
| M5 | Account control plane ([ADR-0028](adr/0028-account-control-plane-and-credential-vault.md), migration 0016): registration by a tenant owner or a client administrator of the workspace, with the `comms_ops` module, single or in bulk (all or none); ownership only from append-only verifications; OAuth 2.0 consent with PKCE, a hashed one-time state and the code exchanged server-side; platform tokens only in the credential vault (KV v2 adapter; in-memory refused in production), the database holding references; one active authorisation per account, never widened; connection only with verified ownership and a platform available globally and nationally; on-demand health checks with token refresh; revocation in the database, at the platform and in the vault; the kill switch; the rate-limit registry; account summary; `account.*` events; F-006, F-007 and S-003 pass | Developer registrations with each platform and their app reviews (connector settings); scheduled health checks and token refresh (workers, M8); administration screens |
| M6 | AI orchestration and content studio ([ADR-0029](adr/0029-ai-orchestration-and-content-studio.md), migration 0017): a catalogue of task types (agent, module, requester roles, budget, review); the task lifecycle by role, with people creating, cancelling and reviewing and only the worker executing, in a region the country allows for AI processing; agent tools fixed by THYRON and checked at every recorded step, with tools the model asks for and its agent lacks refused and logged; task and monthly token budgets; the customer's, agents' and task types' kill switches; the LLM Provider Gateway (Anthropic adapter with structured outputs, stop-reason handling and server-side fallbacks; model, region and effort from configuration; key server-side only); untrusted material in marked blocks; the AI worker with its own `thyron_worker` login and a locked queue; the supervisor's content package (verification, draft, editorial and compliance sub-tasks); content items and immutable versions numbered by the database, AI drafts always disclosed; sources verified only by people; `ai.*` and `content.*` events; F-008, S-005 and S-010 pass | The provider account and key, and each country's AI processing regions; media generation (graphics and video agents); content studio screens |
| M7 | Editorial governance ([ADR-0030](adr/0030-editorial-governance.md), migration 0018): an item's status changed only through the workflow, every change in an append-only history with who and why; review requested by a content role on the latest version of a draft, one at a time, with no version added during it and cancellation by the requester or a workspace manager; decisions answering an open review, only by a person holding `approval.decide`, never the author or the requester of an AI draft, on the exact text (SHA-256), with every source verified and a reason for any refusal; sources frozen once approved; publishing only of the approved latest version of an approved or published item; corrections reopening approved or published content with a reason and a public notice, closed by the next approval; final withdrawal by `approval.decide`, cancelling queued publishing jobs; final archiving; the editorial API and `content.*` events; F-009 passes and S-004 holds | Correction notices at the platforms; notices to the public and to reviewers (notifications service); editorial review screens |
| M8 | Publishing engine ([ADR-0031](adr/0031-publishing-engine.md), migration 0019): jobs queued only by a holder of `publishing.create`, one per account, with the requester recorded and an `Idempotency-Key` per request (`<key>:<account_id>` per job; a replay returns the same jobs); the request never changed and progress written only by the worker's functions, even for the owner; cancellation of queued jobs only, with a reason; the gate checked again at each attempt (approval, account, module, approved latest version), the kill switch holding jobs and the platform's and the customer's rate limits respected; one attempt at a time, committed before the platform is called, at most five, retried only when the platform says so, with `Retry-After` or a backoff; ambiguous results (timeouts, 5xx, no post id, a stopped worker) never retried until a lookup by the idempotency key finds no post, every lookup recorded; receipts recorded once with the post id and address, the item moved to published; withdrawn items' posts taken down through the connector; campaigns with their attribution and sponsor disclosure, never changed, published with each post with the AI disclosure; connector publishing, lookup and deletion from the platform's official API settings; the publishing worker; `publishing.*` events; F-010 and F-011 pass, S-004 holds, no duplicate publication | Each platform's publishing endpoints and app review (connector settings); media uploads, threads and per-platform formats; scheduled health checks and token refresh; publishing screens |
| M9 | Part 1, monitoring and analytics ([ADR-0032](adr/0032-monitoring-and-analytics.md), migration 0020): legal authorisations recorded by an authorisation officer, starting pending, verified by a second person (never the recorder), never edited (a renewal is a new one), rejected or revoked with a reason, revocation stopping every task relying on them; sources registered by the workspace's administrators with their access terms; collection tasks created as drafts by a case investigator with a closed query vocabulary (topics, keywords, languages, regions, and named subjects only under a person-level authorisation), activated only under a covering authorisation and licence, a refusal audited and announced, stopped with a reason, never edited; observations and alerts written only by the worker, inside an active task's period, kept for the tenant's retention period; ALR-09 when person-level collection passes the authorisation's volume threshold; alert triage by the monitoring roles, one way, with a note to dismiss; the worker's round expiring authorisations (pausing their tasks), ending tasks and deleting or anonymising expired observations unless a legal hold covers them; analytics overview, account and content metrics (null, never zero, when not reported) and reports from a fixed catalogue, aggregates of the workspace's own data only, built by the worker; the monitoring worker; `intelligence.*` and `analytics.report.*` events; F-012, I-013, I-015 and I-018 pass. Part 2, cases and evidence ([ADR-0033](adr/0033-cases-evidence-and-court-export.md), migration 0021): cases opened by a case investigator as lead, under an active authorisation for crime intelligence, suspended when it is revoked or expires; need-to-know grants at enforced levels, never to oneself; findings released by a second person recorded by the database; evidence stored write-once and registered by the custodian; custody by authority, with seal, disposal and legal-hold rules; integrity failures declared as SEV2 incidents; court exports with a manifest hash and a stand-alone verifier; AI summaries of topic-level observations as untrusted material; I-007 to I-012, I-014 and I-016 pass. Part 3, incidents and compliance operations ([ADR-0034](adr/0034-incidents-and-compliance-operations.md), migration 0022): incidents declared by a coordinator with a commander who holds incident authority, changed by the commander or a coordinator with a reason, every change logged by the database, acknowledgement targets by severity, SEV1 and SEV2 closed only with a review date within 5 or 10 business days; the audit log read and verified only by the auditor and the compliance officer, the reading audited; compliance cases closed with an outcome; data subject requests due within 30 days, worked on only after identity verification, extended once with a reason to at most 90 days; legal holds with a checked scope, released once with a reason; retention policies never retroactive and never changed; I-017 passes. Earlier: the intelligence, evidence, incident, analytics and compliance tables and rules, tested; module specification [19](19-intelligence-modules.md) | Collectors for each source under its access terms; platform metrics retrieval; the 30-day and 7-day expiry warnings; stored report exports; signed court packages and the nightly chain verification; the data subject search and the erasure and export jobs; deadline notifications; AI incident summaries; retention rounds beyond observations; monitoring, case, incident and compliance screens |
| M10 | Hybrid infrastructure ([ADR-0035](adr/0035-hybrid-infrastructure-and-sovereign-delivery.md), migrations 0023–0024): Terraform modules (AWS reference) and stacks for shared cloud, dedicated cloud, private and hybrid, each outputting its deployment registration, with residency, key and access rules validated before anything is built; development, staging and production environments; hardened Kubernetes manifests, the API image and a migration job before each rollout; CI with Terraform, Kubernetes schema and policy checks. Deployment registrations kept by THYRON commercial administration and checked by the database (C-009). The customer's full data export with a verified manifest, isolated per tenant (C-010). Signed release bundles; offline licence files with a 30-day grace period (also in the platform); signed cancellation lists and an optional renew-by date; signing inside hardware security modules with a key ceremony; the on-site sovereignty check; backups proven by restoring them (S-009) | The AWS provider validation in CI; the choice of HSM and signing hosts; the hybrid mutual-TLS gateway and Plane B agent; the evidence store on object-locked storage; verified deletion after exit; CSV and SQL exports; image signing |
| M11 | Security and scale validation ([ADR-0036](adr/0036-security-and-scale-validation.md), migrations 0025–0026): a tenant-isolation suite generated from the schema (71 tables, 5,418 checks) and every customer route called with another tenant's identifiers; k6 load scenarios; 20 reliability tests with injected faults, run in CI; four faults found and fixed (another country's national package readable, analytics without indexes, concurrent receipts, retry waits) | a staging load run at 1,000 accounts; the infrastructure drills (failover, network, full DR); external penetration testing; four open reliability faults (publishing lease heartbeat, token refusal handling, AI task lease, the outbox relay) |
| M12 | Initial commercial deployment, first market US ([ADR-0037](adr/0037-launch-readiness-per-jurisdiction.md), migration 0027): a release-gate runner that decides readiness from evidence per launch jurisdiction and platform; monitoring rules, objectives and 37 runbooks labelled per deployment and country; a pilot kit for any country (US first, Ghana as the second example) through the platform's API; contracts in the country's currency; a factual legal pack for counsel per jurisdiction | metrics emitted by the platform (38 listed); the outbox relay and other components the alerts need; real evidence for each gate (architecture review, penetration test, legal assessment per country, platform verifications, the 1,000-account load test, the DR drill, monitoring sign-off); a first pilot customer (O-10) |
| M13 | User applications ([ADR-0038](adr/0038-user-applications.md)): `packages/web-core` (typed API client, browser sign-in with PKCE and tokens in memory, runtime configuration, every country's formats) and `packages/ui` (accessible components, right to left, a provisional theme); the client portal, the agency portal and the staff console (internal only); browser access only from listed origins; a development sign-in provider; browser tests against the real API with accessibility checks in English and Arabic | the brand palette and typography; API gaps the applications found (customer locale settings, job filters, names on memberships, staff who-am-I and others); restoring a session after a reload; the intelligence screens; the public site and mobile access; production identity providers |
| All | API contract ([packages/contracts](../../packages/contracts/README.md)); traceability ([24](24-traceability-matrix.md)) | Contract tests against the implementation |

---

## 4. Stage detail (source C)

The content of each delivery stage from Baseline 1.0. Section 3 shows which F milestone each stage belongs to.

A 12-month programme divided into eight delivery stages. This is a proposed delivery sequence; milestones are subject to team capacity and platform approvals.

### Stage 1 — Foundation (Month 1)

- Repository and development environment.
- Architecture decision records.
- Identity and tenant services.
- Global configuration.
- Database foundations.
- CI/CD pipeline.

### Stage 2 — National and organisation management (Month 2)

- US national environment.
- Country configuration engine.
- Agency and organisation onboarding.
- Client workspaces.
- Module entitlement engine.

### Stage 3 — Account control plane (Months 3–4)

- Account registry.
- OAuth integrations.
- Credential vault.
- Account ownership.
- Permission management.
- Initial platform connectors.

### Stage 4 — AI and content (Months 5–6)

- AI supervisor.
- Research and verification.
- Content generation.
- Media studio.
- Source management.
- Editorial approval.

### Stage 5 — Publishing (Month 7)

- Publishing queues.
- Scheduling.
- Platform adapters.
- Failure recovery.
- Publication receipts.

### Stage 6 — Intelligence and analytics (Month 8)

- Public monitoring.
- Analytics.
- Client reports.
- Operational dashboards.

### Stage 7 — Hybrid enterprise infrastructure (Months 9–10)

- Dedicated customer deployment.
- Private infrastructure.
- Hybrid connectivity.
- Data portability.
- Enterprise security.

### Stage 8 — Validation and launch (Months 11–12)

- Load and scale tests.
- Penetration testing.
- Compliance review.
- Recovery testing.
- US pilot.
- Commercial launch readiness.

These are planning estimates, assuming a properly staffed development team and timely access to platform APIs. (Source A)

Editor's note (GAP): the eight stages do not yet include source E's licensing and contract systems (06, section 8) or the intelligence modules (05, section 5). E's Phase 2 "Billing and entitlements" needs an engineering stage; the proposal is to build licence and entitlement records in Stage 2, alongside the module entitlement engine, and to schedule the intelligence modules once they are specified.

---

---

## 5. Recommended engineering teams (source C)

| Team | Responsibility |
|---|---|
| Platform Engineering | Backend and infrastructure |
| Frontend Engineering | Agency, organisation and client interfaces |
| AI Engineering | Agent orchestration and AI workflows |
| Integration Engineering | Social platform APIs |
| Security Engineering | Identity, encryption and security |
| QA and Reliability | Testing, performance and recovery |
| Product and Compliance | Product requirements and governance |

---

## 6. Next engineering deliverable (source C)

The implementation-ready technical blueprint:

- Architecture decision records.
- Complete PostgreSQL DDL (F's initial SQL is the first part; see [06 §4](06-database-schema.md#4-initial-sql-implementation-source-f)).
- OpenAPI specifications.
- Service contracts.
- Event schemas.
- Infrastructure manifests.
- Executable acceptance-test definitions.
