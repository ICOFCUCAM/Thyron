# 05 — Technical architecture

[← Specification index](README.md)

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
