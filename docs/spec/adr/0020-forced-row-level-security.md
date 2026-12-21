# ADR-0020: Row-level security forced, non-owner roles, fail-closed context

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (implemented and tested) |
| Date | 2026-12-21 |
| Reconciliation item | R-20 ([register](../README.md)) |
| Deciders | Specification editor; THYRON owner to ratify |

## Context

Testing F's RLS example on PostgreSQL 16 showed that the table owner bypasses the policy, and that a missing workspace setting raises an error instead of returning nothing ([06 §5.3](../06-database-schema.md#53-verification-of-the-rls-example-editors-test-2026-12-21); R-20).

## Decision

- Every table with `tenant_id` has RLS **enabled and forced**, so the owner is filtered too.
- Migrations run as `thyron_owner`. Services run as `thyron_app`, `thyron_worker`, `thyron_auditor` or `thyron_relay`. None of these owns a table, is superuser or has BYPASSRLS.
- The context is set per transaction with `SET LOCAL app.tenant_id`, `app.workspace_id` and `app.actor_id`, and read through `security.current_*()` with `current_setting(..., true)`. An unset value reads as NULL, so queries return no rows and writes are refused.
- Workspace-scoped rows are limited to the current workspace, unless the server sets `app.scope = 'tenant'` for a tenant-scoped role.
- Child rows reference their parents through `(id, tenant_id)`.
- Restrictive need-to-know policies cover case material, and only the auditor role can read audit rows.

## Consequences

Results from `01_tenant_isolation.sql`, all passing:

- Tenant A sees only its own tenant, content and accounts.
- Tenant A cannot write a row into tenant B or into another workspace.
- A row cannot reference a tenant B workspace, even when written by a superuser.
- An unset context returns no rows and refuses writes.
- Tenant scope sees both of tenant A's workspaces but nothing of tenant B.
- The table owner without a context sees nothing.
- RLS is forced on every tenant table.
- No THYRON role is superuser or has BYPASSRLS, and application roles own no tables.

## References

- [`0008_rls_grants.sql`](../../../database/migrations/0008_rls_grants.sql)
- [`01_tenant_isolation.sql`](../../../database/tests/01_tenant_isolation.sql)
- [21 §5.2](../21-threat-model.md#52-tenant-isolation-and-database)
