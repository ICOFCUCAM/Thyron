# ADR-0001: Positioning: institutional intelligence and digital operations

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted |
| Date | 2026-12-21 |
| Reconciliation item | R-01 ([register](../README.md)) |
| Deciders | Specification editor; THYRON owner to ratify |

## Context

Sources A–D and F position the platform for communications intelligence and operations. Source E positions it as institutional intelligence and digital operations, "not positioned primarily as a social media management application" (register R-01).

## Decision

Source E governs positioning. Communications operations become one module, Institutional Communications Operations (`comms_ops`). The account control plane ([04](../04-accounts-connectors-publishing.md)) is that module's technical basis. Source F's architecture serves both.

## Consequences

- Marketing, editions and the module catalogue follow E.
- `comms_ops` is licensed like any other module and gated in the database (`security.module_enabled('comms_ops')` in `publishing.check_job()`).
- The intelligence modules are specified in [19](../19-intelligence-modules.md).

## References

- [01 §2](../01-product-definition.md#2-current-positioning-source-e)
- [11](../11-commercial-architecture.md)
