# ADR-0011: Intelligence modules specified and enforced in the database

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (implemented) |
| Date | 2026-12-21 |
| Reconciliation item | R-11 ([register](../README.md)) |
| Deciders | Specification editor; THYRON owner to ratify |

## Context

Source E sells Digital Threat Detection, Digital Crime Intelligence Support, Digital Evidence Management and Incident Management. No technical source specified them (R-11).

## Decision

The six intelligence and operations modules are specified in [19](../19-intelligence-modules.md). Their safeguards are implemented in the `intelligence` schema:

- legal authorisations are recorded by one person and verified by another;
- collection on individuals, and all `crime_intel` collection, runs only under an active authorisation that covers the module, purpose and period;
- consequential findings are released only after review by a second person;
- case access is need-to-know;
- evidence is immutable, with a hash-chained custody log;
- incident actions are append-only.

## Consequences

- Acceptance tests I-001 to I-012 and the I-017 closure rule ([13 §8](../13-acceptance-tests.md#8-intelligence-module-acceptance-r-11-editors-specification)) are automated in `04_intelligence_controls.sql`.
- Still to build: retention jobs, expiry handling and the API endpoints (19 §8, §11).

## References

- [`0006_intelligence.sql`](../../../database/migrations/0006_intelligence.sql)
- [`04_intelligence_controls.sql`](../../../database/tests/04_intelligence_controls.sql)
