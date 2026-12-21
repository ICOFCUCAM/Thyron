# Appendix — Superseded material

[← Specification index](README.md)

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

The commercial separation is important: a client should be able to purchase the software without purchasing communications services. (Still current — see [15, section 3](15-intellectual-property.md#3-operating-mode-separation-source-a).)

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

## 5. First technology choices (source A)

Superseded by source C's stack ([05, section 3](05-technical-architecture.md#3-technology-stack-source-c)).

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

Source C's stack also named "OpenAI API" for AI orchestration; replaced by a provider-independent gateway (R-07).

---

## 6. First open decisions (source A)

1. Which country is the initial operating market? → United States (D-03).
2. Product name: working name, or develop a different proprietary name? → THYRON (D-08).
3. Deployment architecture: cloud only, self-hosted, or hybrid? → Hybrid (D-04), later three models (D-07).
4. Commercial operating model: SaaS only, managed services only, or both? → Both (D-05).
