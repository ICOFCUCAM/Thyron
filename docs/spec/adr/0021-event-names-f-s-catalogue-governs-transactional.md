# ADR-0021: Event names: F's catalogue governs; transactional outbox

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (outbox implemented) |
| Date | 2026-12-21 |
| Reconciliation item | R-21 ([register](../README.md)) |
| Deciders | Specification editor; THYRON owner to ratify |

## Context

C's and F's event names differ, for example `account.connected` vs `account.authorised`, and `tenant.created` vs `workspace.created` (R-21).

## Decision

F's catalogue governs, and C's list is kept in the appendix. Commercial and intelligence events are added as proposals ([05 §4.3](../05-technical-architecture.md#43-proposed-additional-events-editors-proposal--gap), [19 §11.2](../19-intelligence-modules.md#112-events-)).

Each event is written to `events.outbox` in the same transaction as the change. The relay (role `thyron_relay`) delivers it to NATS JetStream. Consumers record the events they have processed, so each is handled effectively once.

## Consequences

- Services can insert into the outbox but cannot read it. The relay can only mark events as published. Both are tested in `05_audit_and_outbox.sql`.

## References

- [`0007_analytics_compliance_events.sql`](../../../database/migrations/0007_analytics_compliance_events.sql)
