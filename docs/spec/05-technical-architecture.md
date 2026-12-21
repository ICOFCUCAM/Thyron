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

## 2. Application layer and backend services (source A)

### 2.1 Application layer

- Agency or Organisation Dashboard
- Client Dashboard
- Account Manager
- Editorial Studio
- Campaign Calendar
- Analytics Studio

### 2.2 Backend services

- Identity Service
- Tenant Service
- National Configuration Service (source B/C)
- Account Service
- AI Orchestrator
- Content Service
- Media Service
- Publishing Service
- Analytics Service
- Compliance Service
- Billing Service

### 2.3 Infrastructure components

- PostgreSQL
- Redis / BullMQ
- Object Storage
- Vector Database
- Event Bus
- Observability

---

## 3. Technology stack (source C)

| Layer | Selected technology |
|---|---|
| Web application | Next.js |
| UI | React + TypeScript |
| Backend | NestJS |
| AI workers | Python |
| AI orchestration | Provider-independent LLM Provider Gateway (source C named the OpenAI API — see note) |
| Database | PostgreSQL |
| Queue | Redis + BullMQ |
| Event streaming | NATS JetStream |
| Search | OpenSearch |
| Vector database | pgvector |
| Object storage | S3-compatible |
| Authentication | OIDC / OAuth 2.0 |
| Observability | OpenTelemetry |
| Dashboards | Grafana |
| Containerisation | Docker |
| Orchestration | Kubernetes |
| Deployment | THYRON's proprietary deployment infrastructure (source A) |

Note (reconciliation R-07): source C's stack table named the OpenAI API for AI orchestration, while its development rule 10 says core platform functionality must not depend on one particular AI provider, and its decisions table says "Provider-independent orchestration". The baseline therefore uses a gateway with pluggable providers. Source A listed the same stack with "NATS or Kafka" for event streaming; source C selected NATS JetStream.

---

## 4. Architectural recommendation: modular first (source C)

Do not begin with 30 independent microservices.

Start with a modular NestJS application, clearly separated domain modules, and independently deployed workers.

Extract services into independent deployments when their operational requirements justify it.

This reduces initial engineering complexity while preserving the ability to scale to 1,000+ accounts.

---

## 5. Event-driven processing (source C)

NATS JetStream coordinates operational events.

Example event types:

```
tenant.created
country.environment.activated
account.connected
account.disconnected
content.created
content.review.requested
content.approved
content.rejected
publishing.job.created
publishing.job.completed
publishing.job.failed
analytics.snapshot.received
compliance.alert.created
```

Each event has:

- Unique event ID.
- Tenant ID.
- Event type.
- Timestamp.
- Actor identity.
- Correlation ID.
- Schema version.
- Relevant resource reference.

Use transactional outbox patterns to avoid database updates succeeding while corresponding events are lost.

Editor's addition (GAP, R-10): source E's commercial systems imply further events, to be confirmed: `licence.issued`, `licence.entitlement.changed`, `contract.amended`, `maintenance.period.started`, `maintenance.period.expiring`, `deployment.registered`, `milestone.accepted`, `usage.limit.reached`.

---

## 6. Intelligence capabilities required by source E (GAP, R-11)

Source E sells these capabilities, but no technical draft specifies them yet. The requirements below are taken word for word from E; the design is still to be written.

| Capability | Requirements stated in E |
|---|---|
| Public Source Intelligence | Lawful public-source monitoring; documented source provenance; lawful sources, defined purposes, appropriate authorisation, data minimisation and auditable processes |
| Digital Threat Detection | Part of the "configurable technology infrastructure for … digital threat detection" |
| Digital Crime Intelligence Support | Must distinguish public-source intelligence from restricted personal data and enforce applicable legal authorisation requirements |
| Digital Evidence Management | Defensible evidence preservation; customer-controlled evidence; role-based case access |
| Incident Management and Coordination | Transparent incident reporting; human review of consequential findings |
| All of the above | Defined retention periods; independent auditability; lawful access authorisation; customer-controlled data governance; no unlawful mass surveillance |

To be specified for each: data model, service boundary, agent or worker, API contract, security controls and acceptance tests.
