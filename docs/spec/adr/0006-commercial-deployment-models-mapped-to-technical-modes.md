# ADR-0006: Commercial deployment models mapped to technical modes

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (implemented) |
| Date | 2026-12-21 |
| Reconciliation item | R-06 ([register](../README.md)) |
| Deciders | Specification editor; THYRON owner to ratify |

## Context

C and F list four technical modes (shared cloud, dedicated cloud, private, hybrid). E lists three commercial models (vendor-operated, customer-operated, hybrid) (R-06).

## Decision

The mapping ([10 §1](../10-deployment-infrastructure.md#1-commercial-deployment-models-mapped-to-technical-modes-r-06)):

- vendor-operated = shared or dedicated cloud;
- customer-operated = private deployment;
- hybrid = hybrid;
- sovereign = dedicated cloud or private, designed separately.

Every deployment is registered in `commercial.deployment_registrations`. Its CHECK refuses a commercial model paired with the wrong technical mode.

## Consequences

- Data, processing, backup and AI-processing locations are recorded separately, because hybrid does not imply residency.

## References

- [`0004_commercial_billing.sql`](../../../database/migrations/0004_commercial_billing.sql)
- [22](../22-data-governance.md)
