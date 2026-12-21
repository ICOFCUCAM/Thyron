# ADR-0004: Commercial system: contracts, licences, entitlements, milestones and SLAs in the database

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (implemented) |
| Date | 2026-12-21 |
| Reconciliation item | R-10 ([register](../README.md)) |
| Deciders | Specification editor; THYRON owner to ratify |

## Context

Source E §17 requires contracts, perpetual licences, maintenance periods, deployment registrations, milestones and SLA records. C's and F's billing schemas had only subscriptions, invoices and module entitlements (R-10).

## Decision

Implement E's commercial model as tables and constraints in the `commercial` and `billing` schemas:

- contracts with an `approval_authority` from E §16, amendments, and the 14 programme documents of E §9.1;
- subscriptions of 12, 36 or 60 months, with a computed end date;
- perpetual licences with no end date and a licensed version scope, so they never expire;
- board approval required for exclusive, transferable, or perpetual national and sovereign licences (trigger);
- licence entitlements and module entitlements, enforced by `security.module_enabled()`;
- maintenance periods, and deployment registrations mapped to technical modes;
- usage limits and records, milestones, SLA commitments, renewal alerts and data export requests;
- milestone invoices refused until the milestone is accepted.

## Consequences

- Commercial rules hold even if an application bug or an operator tries to bypass them (tests in `03_commercial_rules.sql`).
- Prices stay configuration, not schema (see ADR-0012 and ADR-0022).

## References

- [`0004_commercial_billing.sql`](../../../database/migrations/0004_commercial_billing.sql)
- [`03_commercial_rules.sql`](../../../database/tests/03_commercial_rules.sql)
- [11](../11-commercial-architecture.md)
