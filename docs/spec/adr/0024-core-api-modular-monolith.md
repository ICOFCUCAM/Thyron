# ADR-0024: Core API as a modular monolith; sign-in, request context and observability (M1)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Proposed (implemented in M1; awaiting owner approval) |
| Date | 2026-12-21 |
| Reconciliation item | — |
| Deciders | THYRON engineering; owner approval pending |

## Context

Specification 05 names a set of services: identity, organisation, commercial, accounts, content, AI, publishing, intelligence, analytics and compliance. Milestone M1 needs a running API with OIDC sign-in, users and memberships, audit events and observability ([12 §3](../12-roadmap.md)). Splitting into many deployables now would add network hops, distributed transactions and operational load before there is traffic to justify them. The database already enforces tenancy and the safeguards (forced row-level security, ADR-0020), so the API must set the database context correctly on every request.

## Decision

1. **One deployable, `services/core-api` (NestJS, TypeScript), organised as one Nest module per bounded context of specification 05.** Modules talk to each other only through their exported services and the transactional outbox (ADR-0021), never through each other's tables. Any module can later be split into its own service without changing the contract.
2. **Sign-in.**
   - The API accepts OIDC access tokens only. It verifies:
     - the signature against the issuer's published keys (cached, refreshed on an unknown key id);
     - the issuer and audience;
     - expiry and not-before, with at most 5 seconds of tolerance by default;
     - the algorithm, from an allowlist of asymmetric algorithms. `none` and shared-secret HMAC are refused.
   - Multi-factor sign-in is required: `amr` must show a second factor. Otherwise the answer is `401` with `error="insufficient_user_authentication"`, as RFC 9470 specifies. Production configuration cannot turn this off.
3. **Request context.**
   - The token's subject is resolved by `identity.resolve_principal` (migration 0010). That function runs under the narrow `thyron_authn` role, before any tenant context exists.
   - The tenant comes from the token: its `tenant_id` claim, or the identity's only tenant. It never comes from a request parameter, as the contract requires.
   - The workspace comes from `X-Workspace-Id` and must match a membership. Tenant-level roles may name any workspace of their own tenant, but the workspace must exist there.
   - The API sets `app.tenant_id`, `app.workspace_id`, `app.actor_id` and `app.scope` with `SET LOCAL` inside each transaction, so the context cannot leak between pooled connections.
   - A refused context after a successful sign-in is logged and written to the tenant's audit chain.
4. **Errors and responses.** Every error is RFC 9457 `application/problem+json` with a stable `code`. Every success is the `{data, meta}` envelope with cursor pagination.
5. **Observability.**
   - `packages/observability` is the only way services log.
   - Logs are JSON lines. Secrets are removed in two layers:
     - known paths are redacted;
     - bearer tokens, JWTs, `key=value` secrets and credentials in URLs are scrubbed anywhere in the text.
   - The access log records method, path, status, duration and the request context. It never records headers, query strings or bodies.
   - OpenTelemetry tracing starts only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set, and records no headers or SQL values.
6. **Audit.** `packages/audit-sdk` writes audit rows inside the caller's transaction. The database assigns the chain position and hashes.

## Consequences

- One pipeline, one image and one database pool for M1–M4. Later modules are added as Nest modules.
- The database stays the final enforcement point. A bug in the API's context selection can only narrow what the database shows, never widen it.
- Tests:
  - unit tests cover token verification and context selection;
  - integration tests run the real application against a freshly migrated database (S-002, S-006, tenant isolation and audited denials);
  - CI runs both (workflow `node`).
- Each tenant's identity provider must issue tokens with the platform audience, a `tenant_id` claim for identities that belong to several tenants, and `amr` values for multi-factor sign-in. Configuring that per tenant belongs to M4.
- The application's database login must be a member of `thyron_app`, never a superuser or the owner role.

## References

- [05 — Technical architecture](../05-technical-architecture.md)
- [07 — API contracts](../07-api-contracts.md) and [packages/contracts](../../../packages/contracts/README.md)
- [08 — Security](../08-security.md)
- [ADR-0020](0020-forced-row-level-security.md), [ADR-0021](0021-event-names-f-s-catalogue-governs-transactional.md)
