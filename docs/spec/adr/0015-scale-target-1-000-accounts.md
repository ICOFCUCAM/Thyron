# ADR-0015: Scale target 1,000+ accounts

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted |
| Date | 2026-12-21 |
| Reconciliation item | R-15 ([register](../README.md)) |
| Deciders | Specification editor; THYRON owner to ratify |

## Context

A and C state 1,000 accounts; C, D and F state "1,000+" (R-15).

## Decision

"1,000+" is the target, with 1,000 connected accounts as the first tested load. The growth stages up to 10,000 are NFR-SC-01 to NFR-SC-04 in [20](../20-non-functional-requirements.md).

## Consequences

- Load tests size for 1,000 accounts first, then for each growth stage.

## References

- [13 §5](../13-acceptance-tests.md#5-scale-acceptance-source-c)
