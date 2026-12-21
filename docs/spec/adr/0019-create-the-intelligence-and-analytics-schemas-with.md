# ADR-0019: Create the intelligence and analytics schemas with their first tables

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (implemented) |
| Date | 2026-12-21 |
| Reconciliation item | R-19 ([register](../README.md)) |
| Deciders | Specification editor; THYRON owner to ratify |

## Context

F's schema table lists `intelligence` and `analytics`, but F's SQL does not create them (R-19).

## Decision

Migration 0001 creates all 17 schemas. Migrations 0006 and 0007 add their first tables.

## Consequences

- Grants and RLS cover the new schemas from the start.

## References

- [`0001_roles_schemas_security.sql`](../../../database/migrations/0001_roles_schemas_security.sql)
