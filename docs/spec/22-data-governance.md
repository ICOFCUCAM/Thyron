# 22 — Data governance

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-22 |
| Version | 1.0 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-21 |

---

## 1. Principles

1. Customers retain ownership or their existing lawful rights in their data; THYRON processes it only as authorised by contract and applicable law (source E §10).
2. Minimise personal data; avoid sensitive political profiling; set retention periods (source A §7 D).
3. Public-source intelligence is distinguished from restricted personal data, and applicable legal authorisation requirements are enforced (source E §15).
4. Every data category has a classification, an owner, a legal role, a retention rule and a residency rule (THYRON standard).
5. Retention and residency are configuration per national environment and tenant, never hard-coded (source D, F).

---

## 2. Classification scheme

| Level | Meaning | Examples | Handling |
|---|---|---|---|
| PUBLIC | Approved for public release | Published posts, public press releases, product brochures | No restriction once published |
| INTERNAL | THYRON or customer internal, low harm if disclosed | Non-sensitive configuration, product documentation | Authenticated access; TLS |
| CONFIDENTIAL | Harm to the customer or THYRON if disclosed | Drafts, analytics, contracts, user identities, audit events | Tenant isolation; encryption at rest; need-to-know roles |
| RESTRICTED | Serious harm if disclosed; includes credentials and sensitive personal data | Platform tokens, keys, intelligence cases, monitoring data about persons, evidence | All CONFIDENTIAL controls plus: field- or envelope-level encryption, case-level access grants, just-in-time admin access only, access alerting, no export without approval |

**Legal-evidential marker.** A handling marker added to any level for material that may be relied on in legal or regulatory proceedings (evidence items, custody events, legal authorisations, audit events attached to a case). Marked material:

- is stored with a SHA-256 hash recorded at intake;
- is immutable (object lock or append-only table);
- has every access and transfer recorded in `intelligence.custody_events`;
- is exempt from automatic deletion while a case or legal hold is open;
- is exported only with its hash manifest and custody record.

---

## 3. Data inventory by schema

Legal role: **C** = THYRON acts as controller; **P** = THYRON acts as processor for the customer (the customer is controller); **C/P** = depends on deployment and contract. In customer-operated deployments THYRON is normally neither for production data.

| Schema | Main data | Personal data | Classification | Owner (business) | Legal role |
|---|---|---|---|---|---|
| global | Countries, modules, connector registry, versions | None | INTERNAL | THYRON platform owner | C |
| national | National environments, configuration packages, country rules | None | INTERNAL | THYRON national administrator | C |
| identity | Users, memberships, roles, invitations | Names, emails, identity-provider IDs | CONFIDENTIAL | Customer client administrator (customer users); THYRON (THYRON staff) | P for customer users; C for THYRON staff |
| organisation | Tenants, organisations, units, workspaces | Minimal (contact names) | CONFIDENTIAL | Customer | P |
| agency | Agency–client service relationships | Contact names | CONFIDENTIAL | Agency customer | P |
| accounts | Connected accounts, ownership, authorisation references, health | Account handles of organisations | CONFIDENTIAL; vault entries RESTRICTED | Customer | P |
| content | Assets, versions, sources, media metadata | Possible (names in content) | CONFIDENTIAL until published, then PUBLIC | Customer | P |
| ai | AI tasks, execution logs, usage | Possible in prompts and outputs | CONFIDENTIAL | Customer | P |
| editorial | Reviews, approvals, comments | Reviewer identity | CONFIDENTIAL | Customer | P |
| publishing | Jobs, attempts, receipts | None beyond account handles | CONFIDENTIAL | Customer | P |
| intelligence | Sources, collection tasks, legal authorisations, observations, indicators, alerts, cases, findings, evidence, custody events, incidents | Possible, including public-source data about persons | RESTRICTED; evidence and authorisations Legal-evidential | Customer (case owner) | P |
| analytics | Snapshots, metrics, reports | Aggregated only; no individual profiles (source A layer 6) | CONFIDENTIAL | Customer | P |
| compliance | Audit events, compliance cases, policy decisions, retention policies | Actor identities | CONFIDENTIAL; Legal-evidential when attached to a case | Customer for tenant events; THYRON for platform events | C/P |
| billing | Subscriptions, invoices, usage meters | Billing contacts | CONFIDENTIAL | THYRON finance | C |
| commercial | Contracts, amendments, licences, entitlements, milestones, SLAs, deployment registrations | Signatory names | CONFIDENTIAL | THYRON commercial | C |
| events | Transactional outbox | Mirrors source rows briefly | Inherits source classification | THYRON platform | P |
| security | Context helpers, policy functions | None | INTERNAL | THYRON security | C |

---

## 4. Retention schedule

Defaults below apply unless the national environment's jurisdiction profile or the customer contract sets a different period. A legal hold suspends deletion for the held scope until released by the customer's compliance officer (THYRON standard).

| Data category | Default retention | Minimum configurable | Maximum configurable | Deletion method | Notes |
|---|---|---|---|---|---|
| User accounts (identity) | Life of membership + 90 days | 30 days | 2 years | Anonymise user record; keep pseudonymous ID in audit | |
| Draft content and versions | Life of workspace | 90 days after archive | Unlimited | Hard delete with media | Customer can archive or delete earlier |
| Published content records | 7 years | 1 year | Unlimited | Hard delete | Public record and correction history (source A §7 B) |
| AI execution logs (prompts and outputs) | 90 days | 0 (store usage metadata only) | 2 years | Hard delete; keep usage totals for billing | |
| AI usage metadata | 7 years | 2 years | 10 years | Hard delete | Billing evidence |
| Editorial approvals | 7 years | 2 years | Unlimited | Hard delete | Accountability |
| Publishing jobs, attempts, receipts | 7 years | 2 years | Unlimited | Hard delete | Publication ledger (source A §4) |
| Monitoring events (public, not about persons) | 13 months | 30 days | 5 years | Hard delete | |
| Monitoring data about identifiable persons | 90 days unless attached to an authorised case | 0 | Duration of legal authorisation + 30 days | Hard delete | Purpose-limited |
| Intelligence cases and findings | Case closure + 6 years | Per jurisdiction | Unlimited under legal hold | Hard delete after review | Legal-evidential |
| Evidence items and custody events | Case closure + 6 years, or as required by proceedings | Per jurisdiction | Unlimited under legal hold | Cryptographic erasure plus deletion; deletion recorded as custody event | Legal-evidential |
| Legal authorisations | Expiry + 6 years | Per jurisdiction | Unlimited | Hard delete | Legal-evidential |
| Audit events | 7 years | 1 year | Unlimited | Partition drop after chain checkpoint | Hash chain checkpoint retained |
| Operational logs | 30 days hot, 1 year archive | 7 days | 2 years | Expiry | NFR-OB-04 |
| Backups | 35 days (shared cloud) | 7 days | Contractual | Expiry | NFR-DR-01 |
| Commercial and billing records | 10 years after contract end | Per tax law | Per tax law | Hard delete | Finance and tax evidence |

The nightly purge job deletes expired records not under legal hold and writes a summary audit event per tenant (NFR-PR-04).

---

## 5. Data subject rights

Where THYRON is processor, the customer handles requests and THYRON assists within the contract's timeline; where THYRON is controller, THYRON handles them directly.

| Step | Owner | Time limit | System support |
|---|---|---|---|
| 1. Receive and log request | Customer privacy contact (or THYRON privacy team as controller) | Day 0 | Compliance case of type `dsr` |
| 2. Verify identity | Same | ≤ 5 days | Verification checklist |
| 3. Locate data | THYRON tooling run by the customer | ≤ 10 days | Search across identity, content, ai, intelligence, compliance by subject identifiers |
| 4. Assess exemptions (legal hold, law-enforcement or legal-evidential exemptions, third-party rights) | Customer legal | ≤ 20 days | Exemption recorded on the case |
| 5. Fulfil: access, rectification, erasure, restriction, portability, objection | Customer with THYRON tooling | ≤ 30 days total (or shorter statutory period) | Export in JSON Lines; erasure job with audit event |
| 6. Close and record | Customer | Same day | Case closed; audit event |

Assistance by THYRON as processor: response to a customer's request for assistance within 5 business days (THYRON standard).

---

## 6. Data residency and transfer controls

| Control | Requirement |
|---|---|
| Deployment registration | Every deployment records storage, processing, backup, access and AI-processing locations (source C, E §3.3) |
| Region pinning | Cloud resources created only in the registered region by Terraform policy; violations block deployment |
| AI routing | The LLM Provider Gateway routes each tenant's requests only to provider regions permitted by its registration (NFR-DRS-03) |
| Support access | THYRON staff access from outside the registered jurisdiction is disabled for tenants that require in-jurisdiction support |
| Transfers | Cross-border transfers require a documented transfer mechanism recorded on the deployment registration (for example standard contractual clauses) |
| Hybrid | Data designated private stays in the customer private plane; the cloud plane holds only metadata listed in the deployment registration (source C, E) |
| Verification | Quarterly residency audit (NFR-DRS-02) |

Hybrid deployment does not by itself establish legal data residency or sovereign control; these must be verified against the actual architecture and contract (source E §3.3).


**Stored in, per record (M22).** Cases, evidence, content versions and observations show where they are stored
(`GET /api/v1/residency?record_type=&record_id=`). The answer is read from the tenant's national environment
(`national.environments.data_region`, its deployment and mode) and, for files, from the configured evidence store and
its region; when the environment records no region the record says "not stated" rather than assume one. Nothing defaults
to a country or region.

**Compliance reports (M22).** Data subject requests, retention policies and legal holds can be downloaded by a tenant
owner, compliance officer or auditor as CSV or as a self-contained printable page (M20 style, in the language the
reader chooses). Each file names the person and the time; its SHA-256 is audited.

**Customer-verifiable audit chain (M22).** A compliance officer or auditor can export a segment of the tenant's audit
chain with each record's hashed fields and hash (`thyron.audit-chain/1`, `tools/audit-chain-verifier/FORMAT.md`) and check
it offline with the published TypeScript or Python verifier. A broken segment is counted (`thyron_audit_chain_exports_total{result="broken"}`),
raises THY-MON-61 and emits `compliance.audit_chain.broken`.

---

## 7. Encryption and key ownership

| Deployment | Data at rest | Keys held by | Key rotation | Credential vault |
|---|---|---|---|---|
| Shared cloud | AES-256 storage encryption; envelope encryption for RESTRICTED fields | THYRON KMS, per-tenant data keys | Annual master key; data keys on rotation schedule or compromise | THYRON vault, per-tenant namespace |
| Dedicated cloud | As shared, dedicated KMS keys | THYRON, or customer-managed keys (CMK) as option | As contracted | Dedicated vault |
| Private / customer-operated | Customer's storage encryption | Customer | Customer policy | Customer vault (THYRON integrates via standard interface) |
| Hybrid | Private plane: customer keys; cloud plane: THYRON keys | Split as registered | Per plane | Private plane vault for tokens if designated |
| Sovereign | HSM-backed, in jurisdiction | Customer or national authority (CMK mandatory) | Customer policy | In-jurisdiction vault |

Cryptographic erasure (destroying a tenant's data keys) is used to make backups of deleted tenants unreadable before backup expiry.

**Customer-managed keys per tenant (M22 B, D-45).** Off by default; available where the national environment's `customer_managed_keys` switch is on and the deployment configures a key service (`KEY_SERVICE`; Vault Transit first, a simulator for tests, no default). A tenant enables it by two people. A data key per tenant, wrapped by the customer's key, seals evidence objects, media files, collected content, data export files and connection secrets. Rotation re-wraps the data key; nothing is re-encrypted. Revocation makes those stores unreadable to everyone until the customer restores its key; identifiers, timestamps, hashes, sizes, statuses, the audit chain, commercial records, people and roles, and text kept in database tables (content drafts, case notes, AI knowledge documents) stay readable, encrypted at rest by THYRON's keys. The full list and the reason is in [08 §8](08-security.md#8-customer-managed-keys-control-evidence-and-vulnerability-disclosure-m22-b).

---

## 8. AI data use

1. Customer data is processed by AI providers only to perform the customer's task.
2. THYRON does not use confidential customer data to train general-purpose models without a separate, explicit legal basis and contractual permission (source E §10.4).
3. Provider contracts must provide no training on customer data and the shortest available retention; providers that cannot meet this are not enabled for RESTRICTED data.
4. Prompts never contain credentials (source C, F).
5. Retrieval (pgvector) is tenant-scoped by RLS; no embedding index spans tenants.
6. AI execution logs follow the retention in section 4; customers may choose metadata-only logging.

---

## 9. Termination: export and deletion

| Step | Timeline | Output |
|---|---|---|
| Termination notice received | Day 0 | Compliance case `exit` opened |
| Export request confirmed, scope agreed | ≤ 5 business days | Export plan |
| Export delivered | ≤ 30 days (≤ 10 business days under 1 TB) (NFR-PO-03) | Files per NFR-PO-02 with SHA-256 manifest |
| Customer confirms receipt | Customer | Signed confirmation |
| Live data deleted, except legal hold and statutory records | ≤ 30 days after confirmation | Deletion certificate listing categories and counts |
| Backups expire | Within backup retention | Keys destroyed (cryptographic erasure) |
| Exit assistance | Per Exit and Transition Assistance Schedule (source E §9.1) | Transition report |
