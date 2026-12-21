# 18 — Glossary

[← Specification index](README.md)

| Term | Meaning in this specification |
|---|---|
| ABAC | Attribute-based access control: permissions decided by attributes of the user, resource and context |
| ACV | Annual Contract Value |
| Account control plane | The service that registers, authorises, verifies, monitors and revokes connected social accounts |
| ARR | Annual Recurring Revenue |
| AI task lifecycle | The states an AI task passes through: created, validating, queued, executing, review required, approved or rejected, completed |
| Configuration package | A versioned set of country-specific settings applied to a national environment; configuration, not a legal approval |
| Customer-operated deployment | The customer runs THYRON in its own approved cloud or data centre |
| Dead-letter handling | Moving an event that repeatedly fails to a separate queue for inspection instead of retrying it for ever |
| Deployment registration | The record of where a deployment stores, processes, backs up and accesses customer data |
| EBITDA | Earnings before interest, taxes, depreciation and amortisation; here an indicative planning measure only |
| Edition | One of the five commercial packagings: Institutional, Enterprise, Agency, National, Sovereign |
| Entitlement | A backend-enforced right to use a module, capacity or feature, derived from a licence |
| Global control plane | The THYRON-operated layer for product configuration, catalogue, versions and global policy |
| Hybrid deployment | Customer controls designated sensitive environments; approved THYRON components run in a managed or shared environment |
| Idempotent consumer | An event handler that produces the same result if the same event is delivered twice |
| Idempotency key | A key that lets a write be retried without performing it twice |
| Jurisdiction profile | A versioned set of legal and regulatory rules for one jurisdiction, reviewed before deployment |
| KMS | Key management service |
| Maintenance | Annual support and updates for a perpetual licence, 18–22% of the licence fee |
| National environment | A country-level configuration: rules, languages, platforms, data residency, entitlements |
| OIDC | OpenID Connect |
| Organisation unit | A node in a customer's configurable hierarchy (ministry, department, region, office…) |
| Perpetual licence | Continuing right to use a defined software version or scope; never expires automatically |
| Milestone (M1–M12) | One of source F's twelve development milestones; see 12 |
| PSI | Public Source Intelligence |
| RBAC | Role-based access control |
| RLS | PostgreSQL Row-Level Security |
| RPO / RTO | Recovery point objective / recovery time objective |
| Sovereign deployment | An isolated national or customer-controlled deployment, separately designed and priced |
| Subscription licence | Time-limited right of use for 12, 36 or 60 months |
| TCV | Total Contract Value |
| Tenant | An isolated customer boundary for data, permissions and billing |
| Transactional outbox | Writing an event to the database in the same transaction as the change, then publishing it, so neither is lost |
| Vendor-operated deployment | THYRON or its contracted infrastructure provider runs the platform |
| Workspace | An organisation's or team's independent working environment |
