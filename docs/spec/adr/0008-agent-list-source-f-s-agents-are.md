# ADR-0008: Agent list: source F's agents are current

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted |
| Date | 2026-12-21 |
| Reconciliation item | R-08 ([register](../README.md)) |
| Deciders | Specification editor; THYRON owner to ratify |

## Context

A, C and F name the agents differently. F lists a supervisor plus 11 agents and has no compliance agent (R-08).

## Decision

F's list is the current list, plus the advisory compliance agent of ADR-0016. C's list stays in [03 §1.2](../03-ai-agent-system.md#12-baseline-10-agent-list-source-c-kept-pending-r-16) for reference, and A's is in the appendix.

## Consequences

- `global.ai_agents` holds 13 agents, and `may_publish` is constrained to false for every one.

## References

- [`0002_global_national.sql`](../../../database/migrations/0002_global_national.sql)
