# 13 — Acceptance tests and release gates

[← Specification index](README.md)

THYRON must be validated against measurable requirements. These tests are product acceptance requirements, not claims that the software has already passed them. (Source C)

The product must not be considered ready simply because it can connect 1,000 accounts. (Source A)

---

## 1. Acceptance tests (source F, engineering baseline)

### 1.1 Functional

- Create multiple national environments.
- Configure independent countries.
- Create multiple agencies.
- Create multiple client organisations.
- Configure different organisational hierarchies.
- Activate and deactivate modules.
- Connect authorised accounts.
- Generate and version content.
- Review and approve content.
- Publish through approved integrations.
- Generate analytics reports.

### 1.2 Security

- Cross-tenant access denied.
- Unauthorised role escalation denied.
- Revoked tokens rejected.
- Unapproved publication blocked.
- AI permission escalation blocked.
- Secrets absent from logs.
- Audit tampering detected.
- Backup restoration verified.

### 1.3 Scale

- 1,000 account records.
- 100 concurrent dashboard users.
- 500 concurrent queued tasks.
- 100 concurrent publishing workers.
- No lost acknowledged queue jobs.
- No duplicate public publication from retries.

### 1.4 Launch requirements

No production launch until security, tenant isolation, compliance, platform permissions, disaster recovery and performance tests have documented passing evidence.

### 1.5 Mapping to the numbered tests (editor's addition)

| F test | Numbered test |
|---|---|
| Create multiple national environments; configure independent countries | F-001 (extend to two or more countries) |
| Create multiple agencies | F-002 |
| Create multiple client organisations | F-003 |
| Configure different organisational hierarchies | **New: F-013** — two workspaces with different unit structures, each isolated |
| Activate and deactivate modules | F-004, F-005 |
| Connect authorised accounts | F-006, F-007 |
| Generate and version content | F-008 |
| Review and approve content | F-009 |
| Publish through approved integrations | F-010, F-011 |
| Generate analytics reports | F-012 |
| Cross-tenant access denied | S-001 |
| Unauthorised role escalation denied | S-007 |
| Revoked tokens rejected | S-003 |
| Unapproved publication blocked | S-004 |
| AI permission escalation blocked | S-005, S-010 |
| Secrets absent from logs | S-006 |
| Audit tampering detected | S-008 |
| Backup restoration verified | S-009 |
| Scale items | Section 5 |

---

## 2. Mandatory validation gates before commercial launch (source A)

| Test | Required result |
|---|---|
| Account registry | 1,000 records managed correctly |
| Tenant isolation | No cross-client data access |
| Authorisation | Every account has verified permission |
| Publishing | No unapproved publication |
| Rate limiting | Platform limits respected |
| Auditability | Every operation traceable |
| Security | No unresolved critical vulnerabilities |
| AI governance | No unauthorised agent actions |
| Recovery | Queued jobs recover safely |
| Compliance | Required client and platform checks passed |

A 1,000-account load test must distinguish between 1,000 registered accounts, 1,000 active connections and 1,000 simultaneously publishing accounts. These are three different engineering capabilities.

---

## 3. Functional acceptance (source C)

| ID | Test | Expected result |
|---|---|---|
| F-001 | Create a national environment | Correct country configuration |
| F-002 | Create multiple agencies | Independent agency records |
| F-003 | Create multiple clients | Client isolation |
| F-004 | Activate a module | Entitlement becomes available |
| F-005 | Deactivate a module | Access is revoked |
| F-006 | Register a social account | Account enters pending state |
| F-007 | Authorise an account | Valid connection established |
| F-008 | Generate AI content | Versioned draft produced |
| F-009 | Approve content | Approved version recorded |
| F-010 | Submit publishing job | Job enters controlled queue |
| F-011 | Receive publishing receipt | Platform result recorded |
| F-012 | Generate analytics report | Correct permitted data returned |
| F-013 | Configure different organisational hierarchies in two workspaces (source F) | Each hierarchy stored and isolated |

## 4. Security acceptance (source C)

| ID | Test | Expected result |
|---|---|---|
| S-001 | Cross-tenant access attempt | Denied |
| S-002 | Expired authentication | Rejected |
| S-003 | Revoked account token | No further authorised access |
| S-004 | Unapproved publication | Blocked |
| S-005 | Unauthorised AI tool call | Blocked |
| S-006 | Credential log inspection | No exposed secrets |
| S-007 | Privilege escalation attempt | Denied |
| S-008 | Audit record modification | Tampering detected |
| S-009 | Backup restoration | Data restored and verified |
| S-010 | Prompt injection attempt | Tool permissions remain enforced |

## 5. Scale acceptance (source C)

| Test | Initial target |
|---|---|
| Account records | 1,000 |
| Concurrent dashboard users | 100 |
| Concurrent queued worker tasks | 500 |
| Concurrent publishing workers | 100 |
| Tenant isolation | 100% test cases passed |
| API availability target | 99.9% monthly |
| Publication idempotency | No duplicate operation from retry |
| Queue recovery | No lost acknowledged jobs |

These are proposed engineering targets. The final production values must be established through load testing and provider-specific quotas.

## 6. Reliability acceptance (source C)

- Database failover.
- Redis recovery.
- Event replay.
- Duplicate event handling.
- Worker termination.
- Network interruption.
- Platform API outage.
- Token expiration.
- Failed scheduled publication.
- Partial infrastructure outage.

For the first enterprise release, target an agreed recovery time objective (RTO) of four hours and recovery point objective (RPO) of one hour for the baseline shared-cloud deployment. Dedicated deployments may have different contractual targets.

---

## 7. Commercial-system acceptance (editor's proposal — GAP, R-10)

Derived from source E, sections 4, 6, 9 and 17.

| ID | Test | Expected result |
|---|---|---|
| C-001 | Issue a subscription licence (12, 36 or 60 months) | Licence active for exactly the contracted period |
| C-002 | Issue a perpetual licence | Licence never expires automatically |
| C-003 | Perpetual licence without a current maintenance period | Licence stays valid; updates and support entitlements are withheld |
| C-004 | Activate a purchased module | Only the contracted capabilities become available (backend-enforced) |
| C-005 | Attempt to use an unlicensed module through the API | Denied |
| C-006 | Exceed a contracted usage limit | Alert raised; usage does not silently exceed the entitlement |
| C-007 | Invoice a milestone before acceptance, where acceptance is a payment condition | Blocked |
| C-008 | Record a contract amendment | Entitlements change only from the amendment's effective date |
| C-009 | Register a deployment | Data storage, processing, backup and access locations all recorded |
| C-010 | Customer data export on termination | Complete export produced and logged |
| C-011 | Renewal approaching | Renewal alert generated |

## 8. Intelligence-module acceptance (GAP, R-11)

To be written once the modules in [05, section 5](05-technical-architecture.md#5-intelligence-capabilities-required-by-source-e-gap-r-11) are specified. Minimum expectations from source E: lawful-source enforcement, evidence chain of custody, role-based case access, human review of consequential findings, retention enforcement, and authorisation checks separating public-source intelligence from restricted personal data.

---

## 9. Release gates (source C)

All mandatory release gates — status: **not yet validated**.

- [ ] Architecture and database review passed
- [ ] Tenant isolation tests passed
- [ ] Security assessment passed
- [ ] Platform integration permissions verified
- [ ] Editorial and approval controls passed
- [ ] US legal compliance assessment completed
- [ ] 1,000-account load test completed
- [ ] Disaster recovery test passed
- [ ] Customer data export verified
- [ ] Production monitoring operational
- [ ] Commercial-system tests C-001 to C-011 passed (editor's addition)
- [ ] Documented passing evidence for security, tenant isolation, compliance, platform permissions, disaster recovery and performance (source F launch requirement)
