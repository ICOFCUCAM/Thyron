# ADR-0007: Provider-independent LLM Provider Gateway

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted |
| Date | 2026-12-21 |
| Reconciliation item | R-07 ([register](../README.md)) |
| Deciders | Specification editor; THYRON owner to ratify |

## Context

C's and F's stack tables name the OpenAI API. F's principle 8, C's rule 10 and C's decisions table require provider-independent orchestration (R-07).

## Decision

All model calls go through an LLM Provider Gateway, with one adapter per provider; the OpenAI API is one adapter. No service calls a provider directly. The gateway applies the tenant's residency and retention rules, budgets and logging. It records `model_provider` and `model_name` on each `ai.tasks` row.

## Consequences

- Providers can be added or replaced without changing agents (NFR-PO-06).
- AI routing respects data residency (NFR-DRS-03).
- Prompt and response logging is centralised in `ai.execution_logs`.

## References

- [05 §2](../05-technical-architecture.md#2-technology-stack-source-f-engineering-baseline)
- [03](../03-ai-agent-system.md)
