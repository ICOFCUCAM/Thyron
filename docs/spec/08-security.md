# 08 — Security architecture

[← Specification index](README.md)

Security is a foundational component, not an optional module. (Source C)

Institutional and political communication systems require particularly strong security because compromised accounts can create serious reputational and operational consequences. (Source A)

The security architecture should be integrated with the security-first approach used in the owner's OPALAVA work, while keeping THYRON's application and customer data independently isolated. (Source C; see [16](16-group-ecosystem.md).)

---

## 1. Zero Trust security model (source A)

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

## 2. Critical security principle (source A)

The AI must never have direct unrestricted access to social media credentials.

Instead:

1. AI creates a proposed publishing task.
2. Policy engine validates it.
3. Approval engine checks permissions.
4. Publishing service obtains a narrowly scoped authorisation.
5. Platform connector performs the permitted operation.
6. Audit service records the result.

This separation prevents an AI agent from taking arbitrary actions through an account.

---

## 3. Identity and access management (source C)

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

Editor's note (GAP): the roles needed for the intelligence modules (for example case investigator, evidence custodian, incident coordinator) and for commercial administration (contract manager, licence administrator) are still to be defined.

---

## 4. Credential security (source C)

Social media tokens are particularly sensitive.

Required controls:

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

## 5. AI security (source C)

AI agents are treated as untrusted workload participants.

Controls include:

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

An AI agent must not be able to modify its own permission boundaries.

---

## 6. Audit and accountability (source C)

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

Audit records must be tamper-evident, access-controlled and retained according to applicable policies.

Administrative access to customer data must be controlled, logged and restricted to authorised purposes (source E, §10.4).
