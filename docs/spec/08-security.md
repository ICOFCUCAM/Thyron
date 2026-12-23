# 08 — Security architecture

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-08 |
| Version | 1.1 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-21 |

Security is a foundational component, not an optional module. (Source C)

Institutional and political communication systems need particularly strong security, because compromised accounts can cause serious reputational and operational damage. (Source A)

The security architecture should be integrated with the security-first approach of the owner's OPALAVA work, while keeping THYRON's application and customer data independently isolated. (Source C; see [16](16-group-ecosystem.md).)

---

## 1. Mandatory controls (source F, engineering baseline)

- MFA and passkeys.
- OIDC authentication.
- RBAC and ABAC.
- PostgreSQL RLS.
- Tenant isolation.
- Encrypted secrets vault.
- KMS envelope encryption.
- TLS.
- Secure session management.
- API rate limiting.
- Network segmentation.
- Immutable or tamper-evident audit records.
- Software dependency scanning.
- Container image scanning.
- Penetration testing.
- Backup and disaster recovery.

The tested behaviour of the RLS policy and its proposed hardening are in [06, section 5.3](06-database-schema.md#53-verification-of-the-rls-example-editors-test-2026-12-21).

---

## 2. Zero Trust security model (source A)

| Security control | Implementation |
|---|---|
| Authentication | MFA and passkeys |
| Authorisation | RBAC and ABAC |
| Tenant separation | PostgreSQL RLS |
| Credentials | Encrypted token vault |
| API security | OAuth and scoped tokens |
| Secrets | Dedicated secrets manager |
| Encryption | TLS and encryption at rest |
| Audit | Immutable audit records |
| AI security | Prompt injection protection |
| Account protection | Permission monitoring |
| Infrastructure | Network segmentation |
| Recovery | Encrypted backups and tested restoration |

---

## 3. Critical security principle (source A)

The AI must never have direct unrestricted access to social media credentials.

Instead:

1. AI creates a proposed publishing task.
2. Policy engine validates it.
3. Approval engine checks permissions.
4. Publishing service obtains a narrowly scoped authorisation.
5. Platform connector performs the permitted operation.
6. Audit service records the result.

This separation prevents an AI agent from taking arbitrary actions through an account.

AI must not access platform credentials directly. Publishing authority belongs to the publishing service, which checks account permissions, client policy and editorial approval. (Source F)

---

## 4. Identity and access management (source C)

Implement RBAC combined with ABAC.

Initial roles:

| Role | Permissions |
|---|---|
| Platform Super Administrator | Global product administration |
| National Administrator | National configuration |
| Agency Owner | Agency and client administration |
| Agency Operator | Permitted agency operations |
| Client Administrator | Client workspace administration |
| Editorial Manager | Editorial approvals |
| Content Creator | Draft creation |
| Publishing Operator | Approved publishing tasks |
| Analyst | Analytics access |
| Compliance Officer | Compliance investigation |
| Auditor | Read-only audit access |

Use least privilege. A content creator must not automatically receive account management or publishing permissions.

These roles are stored as `identity.memberships.role_code` in F's initial SQL ([06, section 4](06-database-schema.md#4-initial-sql-implementation-source-f)).

Editor's note (GAP): the roles needed for the intelligence modules (for example case investigator, evidence custodian, incident coordinator) and for commercial administration (contract manager, licence administrator) are still to be defined.

### 4.1 Sign-in and the identity providers (M1, M2, M16)

Customers and THYRON staff sign in through OpenID Connect with two separate identity providers: different issuers, audiences (`thyron-api`, `thyron-global-admin`) and keys; core-api refuses the same issuer for both. The API verifies every access token itself (signature against the provider's key set, issuer, audience, expiry, asymmetric algorithms only) and requires a second factor from the token's `amr` or `acr` claim: customers whenever `REQUIRE_MFA` is on (always in production), staff people always. Without it the API answers `auth.mfa_required` with an RFC 9470 step-up challenge, and the applications sign in again.

Built for production identity providers (M16): which `amr` and `acr` values count as a second factor (`OIDC_MFA_AMR_VALUES`, `OIDC_MFA_ACR_VALUES`; a password or other knowledge-only method can never be listed), set separately for staff (`PLATFORM_OIDC_MFA_*`, phishing-resistant factors only); a maximum sign-in age from `auth_time` (`OIDC_MAX_AUTH_AGE_SECONDS`, `PLATFORM_OIDC_MAX_AUTH_AGE_SECONDS`) and a maximum token age; the tenant claim's name; key-set caching with an immediate fetch on an unknown key id (rotation). The requirements a production provider must meet, a conformance checker that runs core-api's own verifier against a candidate's tokens, and configuration guides for self-hosted Keycloak (with production realm templates), a managed cloud provider and a national provider through a broker are in [docs/identity](../identity/README.md). The Keycloak templates were checked against Keycloak 26.4.5 locally; a staff sign-in with a security key was not (no key available).

Not decided or not built: the production identity provider (an owner decision), its deployment, and its conformance run with real evidence.

---

## 5. Credential architecture (sources C, F)

Social media credentials must be stored separately from account metadata. (Source F)

Use (source F):

- Encrypted token vault.
- Short-lived credentials where supported.
- Scoped permissions.
- Revocation.
- Rotation.
- No credentials in AI prompts.
- No credentials in logs.
- No unrestricted AI access.

Required controls (source C) — social media tokens are particularly sensitive:

- Encrypted credential vault.
- Envelope encryption.
- KMS-managed encryption keys.
- Short-lived access tokens where supported.
- Token refresh controls.
- Revocation workflows.
- No tokens in application logs.
- No tokens in AI prompts.
- No credentials in browser local storage.
- Restricted service-to-service access.

---

## 6. AI security (sources C, F)

AI agents are treated as untrusted workload participants. (Source C)

Enforce (source F):

- Tool allowlists.
- Input validation.
- Output validation.
- Prompt injection protection.
- Source separation.
- Execution budgets.
- Permission checks.
- Human approval for sensitive actions.
- Emergency agent shutdown.

Controls (source C):

- Prompt injection protection.
- Source isolation.
- Tool allowlists.
- Per-agent permissions.
- Structured outputs.
- Input and output validation.
- Content provenance.
- Human approval.
- AI usage budgets.
- Agent execution logs.
- Kill switches.

An AI agent must not be able to modify its own permission boundaries. (Source C)

---

## 7. Audit and accountability (source C)

Record:

- Who created the content.
- Which AI model generated or modified it.
- Which sources informed it.
- Who reviewed it.
- Who approved it.
- Which account was selected.
- Which platform received the request.
- Whether publication succeeded.
- Whether publication was subsequently withdrawn.

Audit records must be tamper-evident, access-controlled and retained according to applicable policies. F's initial `compliance.audit_events` table carries actor, action, resource, correlation ID and event data; tamper evidence is implemented: each tenant's audit records form a hash chain (migration 0007), verified by the database tests and by the restore check ([ADR-0035](adr/0035-hybrid-infrastructure-and-sovereign-delivery.md)), meeting F's note that "complete audit controls" are needed before deployment.

Administrative access to customer data must be controlled, logged and restricted to authorised purposes (source E, §10.4).
