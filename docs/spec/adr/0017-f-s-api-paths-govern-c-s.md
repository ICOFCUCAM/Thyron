# ADR-0017: F's API paths govern; C's bodies are the contract bodies

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted |
| Date | 2026-12-21 |
| Reconciliation item | R-17 ([register](../README.md)) |
| Deciders | Specification editor; THYRON owner to ratify |

## Context

C's contracts use `/api/v1/national-environments` and `/api/v1/clients`. F's catalogue uses `/national/environments`, `/agencies`, `/clients`, `/workspaces` and `/organisations/units` (R-17).

## Decision

F's paths govern, under the `/api/v1` base. C's request and response bodies are the contract bodies ([07 §3](../07-api-contracts.md#3-request-and-response-contracts-source-c)). `/agencies` and `/clients` follow ADR-0003.

## Consequences

- The OpenAPI contract uses F's paths.

## References

- [07](../07-api-contracts.md)
