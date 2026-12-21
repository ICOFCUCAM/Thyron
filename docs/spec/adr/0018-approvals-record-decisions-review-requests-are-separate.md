# ADR-0018: Approvals record decisions; review requests are separate

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (implemented in the data model) |
| Date | 2026-12-21 |
| Reconciliation item | R-18 ([register](../README.md)) |
| Deciders | Specification editor; THYRON owner to ratify |

## Context

F lists `POST /content/:id/approvals` as "Request approval". C uses the same path to record a reviewer's decision (R-18).

## Decision

`POST /content/:id/approvals` records a decision (C's body), bound to the version's SHA-256. `POST /content/:id/review-requests` requests a review and emits `content.review.requested`. They are stored in `editorial.review_requests` and in the append-only `editorial.approvals`.

## Consequences

- The database enforces the two-person rule and the binding to the exact version (`02_publishing_controls.sql`).

## References

- [`0005_accounts_content_publishing.sql`](../../../database/migrations/0005_accounts_content_publishing.sql)
