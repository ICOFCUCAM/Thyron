# 18 — Glossary

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-18 |
| Version | 1.1 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-21 |

| Term | Meaning in this specification |
|---|---|
| ABAC | Attribute-based access control: permissions decided by attributes of the user, resource and context |
| Account control plane | The service that registers, authorises, verifies, monitors and revokes connected social accounts |
| ACV | Annual Contract Value |
| Admiralty scale | Source reliability grade A (reliable) to F (cannot be judged), used for intelligence sources |
| ADR | Architecture decision record: a short document recording one decision, its context and its consequences; see [adr/](adr/README.md) |
| AI task lifecycle | The states an AI task passes through: created, validating, queued, executing, review required, approved or rejected, completed |
| ARR | Annual Recurring Revenue |
| Case access grant | Explicit, expiring permission for one person to see one intelligence case (need-to-know) |
| Chain of custody | The unbroken, hash-chained record of who handled an evidence item, when and why |
| Client engagement | The record of an agency tenant serving a client organisation: services, scope, dates and who is responsible for content |
| Configuration package | A versioned set of country-specific settings applied to a national environment; configuration, not a legal approval |
| Consequential finding | An intelligence finding that could affect a person or decision; released only after review by a second person |
| Customer-operated deployment | The customer runs THYRON in its own approved cloud or data centre |
| Dead-letter handling | Moving an event that repeatedly fails to a separate queue for inspection instead of retrying it for ever |
| Deployment registration | The record of where a deployment stores, processes, backs up and accesses customer data |
| EBITDA | Earnings before interest, taxes, depreciation and amortisation; here an indicative planning measure only |
| Edition | One of the five commercial packagings: Institutional, Enterprise, Agency, National, Sovereign |
| Entitlement | A backend-enforced right to use a module, capacity or feature, derived from a licence |
| Fail closed | When the security context is missing, the system returns nothing and refuses writes, rather than allowing access |
| FORCE ROW LEVEL SECURITY | PostgreSQL setting that applies row-level security to the table owner as well |
| Global control plane | The THYRON-operated layer for product configuration, catalogue, versions and global policy |
| Hash chain | Records that each carry the hash of the previous record, so any edit, insertion or deletion is detectable |
| Hybrid deployment | Customer controls designated sensitive environments; approved THYRON components run in a managed or shared environment |
| Idempotency key | A key that lets a write be retried without performing it twice |
| Idempotent consumer | An event handler that produces the same result if the same event is delivered twice |
| Jurisdiction profile | A versioned set of legal and regulatory rules for one jurisdiction, reviewed before deployment |
| Kill switch | A switch that stops work at once. For publishing: the `publishing_suspended` flag on a tenant or account, which stops all new publishing (0003, 0005; queued jobs held at each attempt, 0019). For AI: the customer's AI suspension (`organisation.set_ai_suspension`) and THYRON staff switches for an agent or a task type, which stop new and running AI work (0017) |
| KMS | Key management service |
| Legal authorisation | The recorded legal basis (warrant, statute, mandate) that permits a specific intelligence activity for a set purpose and period |
| LLM provider gateway | The single component through which AI work reaches any language model, enforcing provider independence, residency, budgets and the AI kill switch. As built it is a module of the core API (`services/core-api/src/ai/gateway.ts`), used by the AI workers that run in the same service; the separate AI workers of 05 §2 are a deviation pending owner decision (05 §2.0) |
| Maintenance | Annual support and updates for a perpetual licence, 18–22% of the licence fee |
| Milestone (M1–M18) | A development milestone of the roadmap ([12](12-roadmap.md)). M1–M12 are source F's twelve; M13 onwards were added by owner decisions (D-25, D-33, D-34). On 2026-12-23 M17 is merged and M18 is in progress |
| National environment | A country-level configuration: rules, languages, platforms, data residency, entitlements |
| OIDC | OpenID Connect |
| Organisation unit | A node in a customer's configurable hierarchy (ministry, department, region, office…) |
| Perpetual licence | Continuing right to use a defined software version or scope; never expires automatically |
| PSI | Public Source Intelligence |
| RBAC | Role-based access control |
| RLS | PostgreSQL Row-Level Security |
| RPO / RTO | Recovery point objective / recovery time objective |
| Sovereign cloud | Cloud infrastructure under a nation's control in four ways: data stays in the jurisdiction, operation is local, no foreign law can compel access, and the customer holds the keys and can run disconnected; see [10 §6](10-deployment-infrastructure.md#6-sovereign-cloud-editors-specification) |
| Sovereign deployment | An isolated national or customer-controlled deployment, separately designed and priced |
| Subscription licence | Time-limited right of use for 12, 36 or 60 months |
| TCV | Total Contract Value |
| Tenant | An isolated customer boundary for data, permissions and billing |
| Tenant scope | Session setting (`app.scope = 'tenant'`) that lets a tenant-level role see all of its tenant's workspaces, never another tenant's |
| Transactional outbox | Writing an event to the database in the same transaction as the change, then publishing it, so neither is lost |
| Two-person rule | The person who creates something (a version, an authorisation, a finding) cannot also approve or verify it |
| Vendor-operated deployment | THYRON or its contracted infrastructure provider runs the platform |
| Workspace | An organisation's or team's independent working environment |
| WORM storage | Write-once, read-many object storage, used for evidence |
