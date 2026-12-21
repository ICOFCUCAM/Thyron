# ADR-0023: Political organisations as customers

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Proposed (owner decision required) |
| Date | 2026-12-21 |
| Reconciliation item | R-04 ([register](../README.md)) |
| Deciders | THYRON owner |

## Context

D and F list political organisations among the customers. E's positioning names the government, enterprise and agency markets (R-04).

## Decision

Proposed: keep `political_organisation` as a configuration type; it exists in `tenant_type` and `organisation_type`. Sell to political organisations only under a separately approved policy with political-advertising controls ([09 §1 C](../09-governance-compliance.md#c-political-advertising-controls)), and never for individual voter profiling.

## Consequences

- Until the owner decides, sales does not onboard political organisations.

## References

- [01](../01-product-definition.md)
