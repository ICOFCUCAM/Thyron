# ADR-0016: Compliance agent reinstated as advisory only

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (implemented; owner ratification requested) |
| Date | 2026-12-21 |
| Reconciliation item | R-16 ([register](../README.md)) |
| Deciders | Specification editor; THYRON owner to ratify |

## Context

A and C each had a compliance agent. F's list does not, though F keeps the compliance service (R-16).

## Decision

Reinstate it as `compliance_advisory`. It flags platform and legal requirements on drafts (tools `draft.read` and `rule.check`), and it cannot approve, block or publish. Decisions stay with human reviewers and with the compliance service, which records them in `compliance.policy_decisions`.

## Consequences

- Keeps the early warning A and C had, without giving an agent a gate.
- `may_publish = false` is a database constraint on every agent.

## References

- [`0002_global_national.sql`](../../../database/migrations/0002_global_national.sql)
- [03 §5](../03-ai-agent-system.md#5-separation-of-recommendation-and-action-sources-c-f)
