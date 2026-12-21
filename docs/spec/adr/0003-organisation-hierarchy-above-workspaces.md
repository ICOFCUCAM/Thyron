# ADR-0003: Organisation hierarchy above workspaces; agencies serve clients through engagements

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (implemented; deviates from source F's SQL — owner ratification requested) |
| Date | 2026-12-21 |
| Reconciliation item | R-09 ([register](../README.md)) |
| Deciders | Specification editor; THYRON owner to ratify |

## Context

Source F's principles call for a configurable hierarchy (Organisation → Division → Department → Region → Office → Team), but F's SQL keeps the fixed chain `agencies → clients → workspaces` and places `organisation.units` inside a workspace. Governments and enterprises do not fit "agency → client" (R-09). [06 §7](../06-database-schema.md#7-configurable-organisation-hierarchy-editors-proposal-r-09) proposed the alternative.

## Decision

The hierarchy describes the customer organisation itself and sits **above** workspaces:

- `organisation.tenants` is the licensed customer and the isolation boundary, typed by `tenant_type` and `edition`.
- `organisation.organisations` are the bodies inside a tenant (ministries, subsidiaries, offices, and for an agency tenant its client organisations), with an optional parent.
- `organisation.unit_levels` names the levels per organisation. `organisation.units` form the tree, and a trigger keeps each unit below its parent's level and in the same organisation.
- `organisation.workspaces` belong to an organisation and optionally to a unit.
- An agency is one tenant type. It serves client organisations through `agency.client_engagements` (services, scope, content responsibility, dates).

## Consequences

- Replaces F's `agency.agencies` and `agency.clients` tables. F's SQL is kept verbatim in [06 §4](../06-database-schema.md#4-initial-sql-implementation-source-f) for the record.
- F's API paths `/agencies` and `/clients` map onto tenants of type `agency` and onto organisations with `is_agency_client`. The OpenAPI contract should reflect this.
- Composite keys `(id, tenant_id)` keep every reference inside one tenant (tested in `01_tenant_isolation.sql`).

## References

- [`0003_identity_organisation.sql`](../../../database/migrations/0003_identity_organisation.sql)
- [02 §7](../02-platform-architecture.md#7-configurable-institutional-hierarchy-source-d)
