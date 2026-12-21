# Appendix — Superseded material

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-APX |
| Version | 1.1 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-21 |

Earlier wording that a later source replaced. It is kept here in full so that nothing is lost. **None of it is current** unless the owner reinstates it.

---

## 1. First commercial model (sources A and C) — superseded by source E

### 1.1 Four tiers (source A)

The platform generates revenue from both software subscriptions and managed services, with four tiers.

**Starter — $199/month.** For small communications organisations.
- Up to 10 authorised accounts
- AI-assisted content production
- Publishing calendar
- Basic analytics
- One client workspace

**Professional — $599/month.** For established communications teams.
- Up to 50 authorised accounts
- Multiple staff members
- AI research and content studio
- Editorial approval workflows
- Advanced analytics

**Agency — $1,499/month.** Multi-client offering for communication agencies.
- Up to 200 authorised accounts
- Multiple client workspaces
- White-label options
- Advanced AI orchestration
- Agency reporting
- Client access management

**Enterprise — Custom.** For large communications agencies.
- Up to 1,000 authorised accounts, subject to platform permissions
- Dedicated infrastructure options
- Custom integrations
- Advanced security
- Enterprise support
- Custom service agreements

These were proposed introductory pricing assumptions, not validated market prices. AI usage, media production, platform API charges and managed-service labour were to be priced separately.

### 1.2 Additional revenue streams (source A)

1. Managed social media operations.
2. Professional content production.
3. Video and graphic production.
4. Media monitoring subscriptions.
5. Research and policy intelligence.
6. Enterprise integrations.
7. Dedicated infrastructure and support.

The commercial separation is important: a client should be able to purchase the software without purchasing communications services. (Still current — see [15, section 4](15-intellectual-property.md#4-operating-mode-separation-source-a).)

### 1.3 Subscription structure (source C)

| Plan | Proposed price | Account allowance |
|---|---|---|
| Starter | $199/month | 10 |
| Professional | $599/month | 50 |
| Agency | $1,499/month | 200 |
| Enterprise | Custom | Up to 1,000+ |

These were initial commercial hypotheses.

### 1.4 Managed services (source C)

The agency could offer additional professional services:

- Account administration.
- Editorial support.
- Video and graphic production.
- Public information research.
- Media monitoring.
- Communications reporting.
- Technical support.

Managed services must remain separately contracted, with clear responsibility for content, account ownership, approvals and publishing. (The separation rule is still current; the catalogue is replaced by [11, section 8](11-commercial-architecture.md#8-managed-services-catalogue).)

---

## 2. Original agent names (source A)

| # | Agent | Responsibility |
|---|---|---|
| — | AI Executive Director (supervisor) | Coordinates tasks, assigns permissions, monitors execution and enforces operating policies |
| 01 | Research Agent | Collects public information and sources |
| 02 | Fact Verification Agent | Checks claims and evidence |
| 03 | Policy Analysis Agent | Explains policies and legislation |
| 04 | Content Agent | Drafts articles and statements |
| 05 | Visual Production Agent | Produces graphics and infographics |
| 06 | Video Production Agent | Creates approved video materials |
| 07 | Editorial Agent | Checks quality, sourcing and disclosures |
| 08 | Publishing Agent | Publishes approved materials |
| 09 | Monitoring Agent | Monitors public information |
| 10 | Engagement Agent | Identifies questions and drafts factual replies |
| 11 | Compliance Agent | Checks platform and legal requirements |
| 12 | Analytics Agent | Produces operational and performance reports |

Original workflow wording: (1) a client requests a public policy explainer; (2) the Research Agent retrieves authoritative documents; (3) the Fact Verification Agent checks factual claims; (4) the Content Agent prepares a draft; (5) the Visual Production Agent creates supporting graphics; (6) the Editorial Agent checks sources, authorship and disclosures; (7) a human editor approves publication; (8) the Publishing Agent distributes the approved material; (9) the Analytics Agent reports the resulting reach and engagement.

---

## 3. First development roadmap (source A)

Superseded by source C's eight stages ([12](12-roadmap.md)).

1. **Phase 1 — Core platform (Months 1–2):** agency dashboard; multi-tenant architecture; authentication and permissions; account registry; initial social platform connectors; audit logging.
2. **Phase 2 — AI intelligence (Months 3–4):** AI supervisor; research agents; fact verification; content generation; editorial workflows; source management.
3. **Phase 3 — Publishing infrastructure (Months 5–6):** publishing orchestration; scheduling; retry and deduplication; platform-specific publishing; approval and compliance gates.
4. **Phase 4 — Intelligence and analytics (Months 7–8):** public information monitoring; audience questions; analytics dashboards; reporting; client performance reports.
5. **Phase 5 — Scale and enterprise (Months 9–12):** load testing; 1,000-account registry and connection testing; multi-client isolation testing; disaster recovery; security penetration testing; enterprise deployment.

These were planning estimates, assuming a properly staffed development team and timely access to platform APIs.

---

## 4. First database table list (source A)

Superseded by the tables by domain in [06](06-database-schema.md).

- organisations
- tenants
- clients
- users
- roles
- permissions
- social_platforms
- social_accounts
- account_authorisations
- account_activity
- content_assets
- content_versions
- content_sources
- editorial_approvals
- publishing_jobs
- publishing_results
- public_monitoring_events
- analytics_snapshots
- compliance_events
- audit_logs
- subscriptions
- invoices

Every record should carry an appropriate tenant identifier and access policy.

---

## 5. Earlier technology choices (sources A and C)

Superseded by source F's stack ([05, section 2](05-technical-architecture.md#2-technology-stack-source-f-engineering-baseline)).

### 5.1 Source A

| Area | Technology |
|---|---|
| Frontend | Next.js, React, TypeScript |
| Backend | NestJS |
| AI orchestration | OpenAI API |
| AI task workers | Python |
| Database | PostgreSQL |
| Queue | Redis + BullMQ |
| Event streaming | NATS or Kafka |
| Search | OpenSearch |
| Vector search | pgvector |
| Media storage | S3-compatible storage |
| Authentication | OIDC, OAuth 2.0 |
| Infrastructure | Docker, Kubernetes |
| Monitoring | OpenTelemetry, Grafana |
| Deployment | Proprietary deployment infrastructure |

### 5.2 Source C (Baseline 1.0)

| Layer | Selected technology |
|---|---|
| Web application | Next.js |
| UI | React + TypeScript |
| Backend | NestJS |
| AI workers | Python |
| AI orchestration | OpenAI API |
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

Source F adds Terraform, Prometheus, OpenAPI, Jest, Playwright and k6, and keeps the OpenAI API as its AI provider integration; under F's principle 8 it is one adapter behind a provider-independent gateway (R-07).

---

## 6. First open decisions (source A)

1. Which country is the initial operating market? → United States (D-03).
2. Product name: working name, or develop a different proprietary name? → THYRON (D-08).
3. Deployment architecture: cloud only, self-hosted, or hybrid? → Hybrid (D-04), later three models (D-07).
4. Commercial operating model: SaaS only, managed services only, or both? → Both (D-05).

---

## 7. Baseline 1.0 event list (source C)

Superseded by source F's event catalogue ([05, section 4](05-technical-architecture.md#4-event-architecture-source-f)) (R-21). Events from this list that F lacks are carried into the proposal in 05, section 4.3.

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

---

## 8. Baseline 1.0 repository structure (source C)

Superseded by source F's structure ([14](14-repository-governance.md)).

```
thyron/  (Baseline 1.0 layout)
│
├── apps/
│   ├── web/
│   ├── admin/
│   ├── client-portal/
│   └── mobile/
│
├── services/
│   ├── identity/
│   ├── tenants/
│   ├── national-config/
│   ├── accounts/
│   ├── ai-orchestrator/
│   ├── content/
│   ├── editorial/
│   ├── publishing/
│   ├── intelligence/
│   ├── analytics/
│   ├── compliance/
│   └── billing/
│
├── workers/
│   ├── ai-workers/
│   ├── publishing-workers/
│   ├── media-workers/
│   └── analytics-workers/
│
├── packages/
│   ├── shared-types/
│   ├── api-contracts/
│   ├── permissions/
│   ├── platform-connectors/
│   ├── ai-sdk/
│   └── observability/
│
├── infrastructure/
│   ├── kubernetes/
│   ├── terraform/
│   ├── docker/
│   ├── cloud/
│   └── private-deployment/
│
├── database/
│   ├── migrations/
│   ├── schemas/
│   ├── seeds/
│   └── tests/
│
├── docs/
│   ├── architecture/
│   ├── security/
│   ├── compliance/
│   ├── api/
│   └── operations/
│
└── tests/
    ├── integration/
    ├── e2e/
    ├── load/
    └── security/
```

---

## 9. Baseline 1.0 implementation order (source C)

Superseded by source F's final engineering directive ([12, section 1](12-roadmap.md#1-final-engineering-directive-source-f)), which adds the Module Entitlement Engine and Identity and Access Management as separate steps.

Freeze the specification as the initial product baseline and implement in this order:

1. Global Control Plane.
2. National Configuration Engine.
3. Agency and Multi-Tenant Management.
4. Account Control Plane.
5. AI Orchestration.
6. Content Studio.
7. Editorial and Governance.
8. Publishing Infrastructure.
9. Intelligence and Analytics.
10. Hybrid Enterprise Deployment.

Do not begin by building the AI agents or social media automation independently. The account, tenant, permission and governance foundations must exist first.

---

## 10. Commercial architecture in the engineering baseline (source F)

Superseded on prices, plans and editions by the owner's commercial document E ([11](11-commercial-architecture.md)) (R-03). F's rule that pricing and account limits are configurable commercial parameters remains current.

Support both:

**SaaS**
- Self-service subscriptions.
- Module selection.
- Usage metering.
- Subscription billing.

**Managed services**
- Agency administration.
- Professional content production.
- Media monitoring.
- Technical support.
- Reporting.
- Editorial support.

Commercial account capacity:

| Plan | Capacity |
|---|---:|
| Starter | 10 |
| Professional | 50 |
| Agency | 200 |
| Enterprise | 1,000+ |

Pricing and account limits remain configurable commercial parameters, not fixed architectural restrictions.
