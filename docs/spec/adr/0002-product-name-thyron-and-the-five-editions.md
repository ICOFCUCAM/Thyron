# ADR-0002: Product name THYRON and the five editions

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted |
| Date | 2026-12-21 |
| Reconciliation item | R-02 ([register](../README.md)) |
| Deciders | THYRON owner |

## Context

The drafts used an earlier working name. The owner chose THYRON. Source E's editions (Institutional, Enterprise, Agency, National, Sovereign) differ from the edition list first written in `docs/BRAND.md` (R-02).

## Decision

The platform is THYRON, decided by the owner on 2026-12-21. Source E's five editions are the editions everywhere, including the `edition` checks on `organisation.tenants` and `commercial.licences`.

## Consequences

- No document, file, identifier or commit uses the earlier working name.
- `docs/BRAND.md` lists E's five editions.
- Trademark clearance remains open ([NAME-CLEARANCE](../../NAME-CLEARANCE.md)).

## References

- [BRAND](../../BRAND.md)
- [`0003_identity_organisation.sql`](../../../database/migrations/0003_identity_organisation.sql)
