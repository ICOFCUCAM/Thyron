# 05 — Technical architecture

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-05 |
| Version | 1.1 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-21 |

---

## 1. Overall architecture (source C)

A modular NestJS backend, with independently scalable services and an event-driven architecture.

```mermaid
flowchart TD
  WM[Web and Mobile Clients] --> GW[API Gateway]
  GW --> ID[Identity and Access]
  GW --> TM[Tenant Management]
  GW --> ACP[Account Control Plane]
  GW --> CS[Content Service]
  GW --> AIO[AI Orchestrator]
  GW --> PS[Publishing Service]
  GW --> AN[Analytics and Monitoring]
  ID --> PG[(PostgreSQL)]
  TM --> PG
  ACP --> PG
  CS --> PG
  PS --> Q[Task Queue]
  AIO --> Q
  Q --> WK[Worker Cluster]
  WK --> PCL[Platform Connector Layer]
  PCL --> OSP[Official Social Platform APIs]
  AIO --> LLM[LLM Provider Gateway]
  CS --> OS[(Object Storage)]
  WK --> ES[Event Streaming]
  ES --> AUD[Audit and Compliance]
```

Editor's note: the original diagram's node labels are reproduced; the connecting arrows are reconstructed and should be checked.

### 1.1 Target runtime architecture (editor's upgrade, built on source F)

Source C's diagram above leaves out several parts of the design:
- the **policy and entitlement checks** that every request passes;
- the **transactional outbox**, which links the database to NATS;
- **search** and **analytics**;
- the **security boundary** between the application and the vault;
- the rule that no AI path reaches a publishing token.

The diagram below adds them. It is the reference for implementation.

```mermaid
flowchart TB
  subgraph Clients["Clients"]
    WEB["Web console<br/>(Next.js, TypeScript)"]
    MOB["Mobile / partner apps"]
    EXT["Customer systems<br/>(API, webhooks)"]
  end

  subgraph Edge["Edge"]
    WAF["WAF, DDoS protection, TLS 1.3"]
    GW["API gateway<br/>OIDC token check, rate limits, request id"]
  end

  subgraph Core["THYRON core (NestJS modular monolith first, F §3)"]
    direction TB
    AUTHZ["Policy and entitlement guard<br/>role · workspace · module licence · jurisdiction profile"]
    subgraph Mods["Domain modules"]
      IAM["Identity and tenancy"]
      COM["Commercial and licensing"]
      ACP["Account control plane"]
      CNT["Content and editorial"]
      PUB["Publishing"]
      INT["Intelligence and cases"]
      INC["Incidents"]
      ANA["Analytics"]
      CMP["Compliance and audit"]
    end
    OUTBOX["Transactional outbox<br/>(same transaction as state change)"]
  end

  subgraph Async["Asynchronous processing"]
    RELAY["Outbox relay"]
    NATS[["NATS JetStream<br/>domain events"]]
    BULL[["Redis + BullMQ<br/>jobs, retries, dead-letter"]]
    PUBW["Publishing workers"]
    AIW["AI workers (Python)<br/>supervisor + 12 agents"]
    MONW["Monitoring / collection workers"]
  end

  subgraph AI["AI boundary"]
    LLMGW["LLM provider gateway<br/>provider-independent, residency-aware,<br/>budget and kill switch"]
    LLM1["Provider A"]
    LLM2["Provider B / self-hosted"]
  end

  subgraph Data["Data plane (per deployment)"]
    PG[("PostgreSQL 16 + pgvector<br/>RLS forced, hash-chained audit")]
    OS[("Object storage<br/>WORM for evidence")]
    SRCH[("OpenSearch")]
    VAULT[("Secrets vault / KMS<br/>platform tokens")]
  end

  subgraph External["External"]
    CONN["Platform connector layer<br/>(official APIs only)"]
    SOC["Official social platform APIs"]
    SRC["Licensed and public sources"]
  end

  OBS["Observability<br/>OpenTelemetry → Prometheus, Grafana, logs"]

  WEB --> WAF
  MOB --> WAF
  EXT --> WAF
  WAF --> GW --> AUTHZ --> Mods
  Mods --> PG
  Mods --> OUTBOX --> PG
  CNT --> OS
  INT --> OS
  RELAY -- reads unpublished --> PG
  RELAY --> NATS
  NATS --> ANA
  NATS --> CMP
  NATS --> SRCH
  PUB --> BULL --> PUBW
  CNT -- AI task --> BULL --> AIW
  INT -- collection task --> BULL --> MONW
  AIW --> LLMGW
  LLMGW --> LLM1
  LLMGW --> LLM2
  PUBW -- token by reference --> VAULT
  PUBW --> CONN --> SOC
  MONW --> SRC
  AIW -. "no token access, cannot publish" .-x VAULT
  Core -.-> OBS
  Async -.-> OBS
```

| Design rule | Why | Specification |
|---|---|---|
| Every request passes the policy and entitlement guard before reaching a module, and the database enforces the same rules again. | Defence in depth: one bug cannot bypass a licence or an approval. | 08 §1; 06 §3.1 |
| State change and its event are written in one transaction (outbox) and relayed to NATS. | No lost or phantom events (NFR-RL-04). | 05 §4; 0007 |
| Long-running and external work goes through BullMQ with idempotency keys and dead-letter queues. | Retries never publish twice (NFR-RL-02). | 04; 0005 |
| AI workers reach models only through the LLM provider gateway and hold no platform tokens. | Provider independence (R-07); AI cannot publish (03). | 03; 08 §6 |
| Platform tokens live only in the vault and are fetched by reference by publishing workers. | Token leakage threats THR-020 and THR-021. | 08 §5; 21 |
| Evidence is written to WORM object storage, with its hash recorded in PostgreSQL. | Chain of custody (THR-041). | 19; 0006 |
| All components emit OpenTelemetry traces with the request id. | End-to-end correlation (NFR-OB-01). | 20; 23 |

---

## 2. Technology stack (source F, engineering baseline)

| Component | Technology |
|---|---|
| Frontend | Next.js |
| Language | TypeScript |
| Backend | NestJS |
| AI workers | Python |
| AI provider integration | OpenAI API (see note) |
| Database | PostgreSQL |
| Database extensions | pgvector |
| Queue | Redis + BullMQ |
| Event streaming | NATS JetStream |
| Search | OpenSearch |
| Object storage | S3-compatible |
| Authentication | OIDC / OAuth 2.0 |
| Infrastructure | Docker + Kubernetes |
| Infrastructure as Code | Terraform |
| Monitoring | OpenTelemetry |
| Metrics | Prometheus + Grafana |
| API documentation | OpenAPI |
| Testing | Jest, Playwright, k6 |

Note (reconciliation R-07): F's principle 8 requires provider-independent AI orchestration. The OpenAI API is therefore integrated as one adapter behind the LLM Provider Gateway, not hard-wired into the orchestrator. Source C's stack table and source A's technology choices are kept in the [appendix](appendix-superseded.md#5-earlier-technology-choices-sources-a-and-c).

### 2.0 As built: stack deviations pending owner decision (gap audit, 2026-12-23)

The [gap audit](../audit/2026-12-23/operations-website.md) (§1.3, D-09; §4 spec 00) found that the code differs from the stack table above in the rows below. Each is recorded here as a **deviation pending owner decision**: it is **not approved**, and the table above stays the baseline until the owner decides, for each row, either to keep the as-built choice (recorded as a decision and an ADR) or to build the baseline component. Until then, neither this section nor the code changes the baseline.

| Component | Baseline (table above) | As built on 2026-12-23 | Evidence | Status |
|---|---|---|---|---|
| Frontend | Next.js | Vite with React 19, three single-page applications (`apps/client-portal`, `apps/agency-portal`, `apps/global-admin`) | `apps/*/package.json` | Deviation pending owner decision |
| AI workers | Python | TypeScript workers inside the core API process (`services/core-api/src/ai/runner.ts`), with the provider gateway (`gateway.ts`) and the self-hosted adapter | `services/core-api/src/ai/` | Deviation pending owner decision |
| Queue | Redis + BullMQ | Queues in PostgreSQL: work rows claimed under row locks by the workers' functions (`ai.next_queued_task`, 0017; `publishing.next_job`, 0019; the collectors' queue, 0034), with idempotency keys and attempt records. Redis is not used by any code; only a Terraform module exists (`infra/terraform/modules/aws/redis`) | migrations 0017, 0019, 0034; `services/core-api/src/publishing/runner.ts` | Deviation pending owner decision |
| Event streaming | NATS JetStream | Not used. Events are written to the transactional outbox (`events.outbox`, 0007) and **nothing delivers them** yet; an outbox relay with dead-letter handling is being built in M18 (platform operations workstream), without NATS so far | `services/core-api/src/events/outbox.ts`; `tests/reliability/events.test.ts` | Deviation pending owner decision (relay: M18 in progress) |
| Search | OpenSearch | Not used; there is no full-text search route (NFR-PF-03 is unmet) | — | Deviation pending owner decision |
| Database extensions | pgvector | Not used; no embeddings are stored (22 §8.5 is therefore moot) | migrations | Deviation pending owner decision |

The diagrams in §1.1 and the infrastructure list in §3.3 show the baseline, not the build. The owner's decision for each row is to be recorded in [17](17-decisions-log.md); it is not taken here.

### 2.1 Modular first (sources C, F)

Begin with a modular NestJS application and independently deployable workers. Extract services into separate deployments as scale and operational requirements justify it. (Source F)

Do not begin with 30 independent microservices. Start with clearly separated domain modules and independently deployed workers. This reduces initial engineering complexity while preserving the ability to scale to 1,000+ accounts. (Source C)

---

## 3. Application layer and services

### 3.1 Applications (source F repository; source A application layer)

| Application (F) | Interfaces it holds (A) |
|---|---|
| `web` | Public and shared web interface |
| `global-admin` | Global control plane administration |
| `agency-portal` | Agency or Organisation Dashboard, Account Manager, Campaign Calendar |
| `client-portal` | Client Dashboard, Editorial Studio, Analytics Studio |
| `mobile` | Mobile access |

Built in M13 ([ADR-0038](adr/0038-user-applications.md)): `apps/client-portal`, `apps/agency-portal` and `apps/global-admin` (staff only, deployed only on THYRON's internal instance), on `packages/web-core` and `packages/ui`. The public `web` application is not built yet.

**Mobile access (M15).** `mobile` is not a separate application. The two customer applications, `client-portal` and `agency-portal`, are responsive and can be installed from the browser as a progressive web app (PWA), on the same foundation, build and deployment. Native apps were not chosen: they would need a second code base and store releases for every country, and a different way of keeping tokens. ADR-0038 keeps tokens in memory, reads the runtime configuration per deployment and sets a strict content security policy, and the web apps already keep all three.
- **Layout.** On narrow screens (below 48rem, or a desktop window zoomed to 400 %), the navigation folds behind a Menu button, and tables become cards or scroll in their own region. Every screen reflows at 320 CSS px. Controls are at least 24 CSS px (44 px on touch screens). Both orientations work, zoom is never disabled, the layout respects safe-area insets, and right to left works as on the desktop (`packages/ui`).
- **Install.** The build adds a web app manifest (named THYRON, with the brand's icons and the THYRON theme's colours) and a service worker that keeps only the static shell. The worker never stores `/config.json`, API or identity-provider responses, or the sign-in callback. Tokens stay in memory, so an installed app signs in again after a restart (`packages/web-core/pwa`).
- **Serving.** `infra/web` serves the manifest, worker and icons with their own types and caching, under the same content security policy.
- **Tests.** The browser tests emulate phones and tablets (`tests/e2e/specs/*/mobile.spec.ts`).
- **Not done.** Testing on physical iOS and Android devices, the installed sign-in on iOS, push notifications, and the staff console, which stays a desktop tool.

### 3.2 Services (source F repository)

- identity
- global-control
- national-config
- organisation
- tenant
- accounts
- ai-orchestrator
- content
- editorial
- publishing
- intelligence
- analytics
- compliance
- billing
- notifications

Source A also listed a Media Service; in F, media processing runs in the `media` workers. Service ownership boundaries are in [02, section 10](02-platform-architecture.md#10-service-ownership-boundaries-source-c).

### 3.3 Infrastructure components (source A)

- PostgreSQL
- Redis / BullMQ
- Object Storage
- Vector Database (pgvector)
- Event Bus (NATS JetStream)
- Observability

---

## 4. Event architecture (source F)

Use NATS JetStream for asynchronous service coordination.

### 4.1 Initial event catalogue

```text
global.country.registered
national.environment.created
national.configuration.updated

agency.created
client.created
workspace.created
membership.created

module.activated
module.deactivated

account.registered
account.authorised
account.revoked
account.health.changed

content.created
content.version.created
content.review.requested
content.approved
content.rejected

ai.task.created
ai.task.completed
ai.task.failed

publishing.job.created
publishing.job.started
publishing.job.completed
publishing.job.failed

analytics.snapshot.created
compliance.case.opened
compliance.case.closed
```

Source C's earlier event list is in the [appendix](appendix-superseded.md#7-baseline-10-event-list-source-c) (R-21).

### 4.2 Event envelope

All events must include:

- Event ID.
- Schema version.
- Tenant and workspace context.
- Actor or service identity.
- Timestamp.
- Correlation ID.
- Resource reference.

Implement transactional outbox, idempotent consumers, retry limits and dead-letter handling. (Source F)

Use transactional outbox patterns to avoid database updates succeeding while corresponding events are lost. (Source C)

### 4.3 Proposed additional events (editor's proposal — GAP)

Not yet in F's catalogue, needed by sources C and E:

```text
account.disconnected            (C: account lifecycle)
account.suspended               (C: account suspension subsystem)
compliance.alert.created        (C)
licence.issued                  (E §4, §17)
licence.entitlement.changed     (E §4.3)
contract.amended                (E §17)
maintenance.period.started      (E §4.2)
maintenance.period.expiring     (E §4.2, renewal alerts)
deployment.registered           (E §3.3)
milestone.accepted              (E §9.4)
usage.limit.reached             (C §10.4, E §17)
```

---

## 5. Intelligence capabilities required by source E (GAP, R-11)

> **Update (2026-12-21):** this gap is now closed. The modules are specified in [19 — Intelligence and operations modules](19-intelligence-modules.md), their safeguards are enforced by migration 0006, and their acceptance tests are in [13 §8](13-acceptance-tests.md). The text below is kept as the original statement of the requirement ([ADR-0011](adr/0011-intelligence-modules-specified-and-enforced-in-the.md)).

Source E sells these capabilities, but no technical source specifies them yet. The requirements below are taken word for word from E; the design is still to be written.

| Capability | Requirements stated in E |
|---|---|
| Public Source Intelligence | Lawful public-source monitoring; documented source provenance; lawful sources, defined purposes, appropriate authorisation, data minimisation and auditable processes |
| Digital Threat Detection | Part of the "configurable technology infrastructure for … digital threat detection" |
| Digital Crime Intelligence Support | Must distinguish public-source intelligence from restricted personal data and enforce applicable legal authorisation requirements |
| Digital Evidence Management | Defensible evidence preservation; customer-controlled evidence; role-based case access |
| Incident Management and Coordination | Transparent incident reporting; human review of consequential findings |
| All of the above | Defined retention periods; independent auditability; lawful access authorisation; customer-controlled data governance; no unlawful mass surveillance |

To be specified for each: data model, service boundary, agent or worker, API contract, security controls and acceptance tests. F's `intelligence` service and schema are the intended home.
