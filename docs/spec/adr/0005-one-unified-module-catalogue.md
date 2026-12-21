# ADR-0005: One unified module catalogue

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (implemented; catalogue wording open to owner edits) |
| Date | 2026-12-21 |
| Reconciliation item | R-05 ([register](../README.md)) |
| Deciders | Specification editor; THYRON owner to ratify |

## Context

Source B lists 10 modules, C lists 10 different ones, and E lists 10 specialist modules with prices (R-05).

## Decision

Use the unified catalogue of [02 §9.4](../02-platform-architecture.md#94-unified-module-catalogue-proposal--gap-reconciliation-r-05): eleven codes (`platform_admin`, `psi`, `threat_detection`, `crime_intel`, `media_monitoring`, `evidence`, `incident`, `comms_ops`, `analytics`, `governance`, `integration`). Each has one entitlement code and one price line in E. `crime_intel` carries `requires_legal_authorisation = true`.

## Consequences

- One place per capability; no duplicated module.
- Entitlements reference `global.service_modules(code)`.

## References

- [`0002_global_national.sql`](../../../database/migrations/0002_global_national.sql)
