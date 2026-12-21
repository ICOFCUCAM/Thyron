# ADR-0022: Self-service SaaS plans

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Proposed (owner decision required) |
| Date | 2026-12-21 |
| Reconciliation item | R-03 ([register](../README.md)) |
| Deciders | THYRON owner |

## Context

A, C and F use SaaS plans priced per month. E prices institutional licences from $50,000 to $25,000,000+ a year. F says plans and limits are configuration (R-03).

## Decision

Proposed: E governs prices. Plans and limits stay configuration (`commercial.usage_limits` and the licence entitlements), so a self-service tier can be offered later without a schema change. Recommendation: no self-service tier at launch.

## Consequences

- No code depends on the outcome.

## References

- [11 §5](../11-commercial-architecture.md#5-definitive-pricing-catalogue)
