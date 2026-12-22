# ADR-0030: Editorial governance: a status that only the workflow changes, decisions by authority on the exact text, and final withdrawal (M7)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (owner decision D-18, 2026-12-22; implemented in M7) |
| Date | 2026-12-22 |
| Reconciliation item | R-18 (see [ADR-0018](0018-approvals-record-decisions-review-requests-are-separate.md)) |
| Deciders | THYRON owner (D-18), on THYRON engineering's proposal |

## Context

Milestone M7 builds editorial governance ([09 §1 B](../09-governance-compliance.md): source verification, content provenance, human approval, correction and withdrawal procedures, disclosure of AI-generated media). C §3.5 requires the server to confirm that the reviewer has the authority to decide and that the version decided on has not changed. Acceptance test F-009 (an approved version is recorded) must pass, and S-004 (no unapproved publication) must keep passing.

Before M7, migration 0005 bound an approval to the version's SHA-256 and refused an approval by the version's author. Migration 0017 let only a content role write versions, and only while the item was a draft. But:

- The application role could still write an item's status directly, for example straight to `approved`.
- Anyone who could insert a row could record an approval. Nothing checked that the reviewer held `approval.decide`.
- Review requests were not linked to decisions.
- An approval of an old version could still publish after a newer version was written.
- There was no procedure for correcting or withdrawing content.

## Decision

1. **An item's status changes only through the workflow** (migration 0018).
   - The statuses are draft, in review, approved, published, withdrawn and archived. They change along fixed transitions, through one function (`content.move_item`). Each change is recorded in the append-only `content.status_history` with who made it and why.
   - The application role cannot update content items. Even the database owner cannot change a status outside the function, so the history is always complete.
2. **A review is asked for on the item's latest version, by a content role.**
   - The latest version must not be empty, and the item must be a draft.
   - The item is in review while the request is open. There is one open review at a time, and no version can be added during it.
   - The requester or a workspace manager may cancel the review; the item then returns to draft.
   - `POST /content/{id}/review-requests` emits `content.review.requested` (ADR-0018).
3. **A decision answers one open review and comes from a person holding `approval.decide` in the workspace** (`identity.actor_has_permission`). The database records the reviewer from the session; the caller cannot name the reviewer. In the M7 role catalogue only the editorial manager holds `approval.decide`.
   - **Exact text.** The decision carries the SHA-256 of the text the reviewer read. A different hash is refused with `editorial.version_mismatch`.
   - **Two-person rule.** Neither the version's author nor, for an AI draft, the person who asked for it can decide on it (`editorial.two_person_rule`).
   - **Verified sources.** An approval needs every source of the version verified (`editorial.sources_not_verified`).
   - **Reasons.** A rejection or a request for changes says why.
   - **Effect.** An approval moves the item to approved. Any other decision returns it to draft. Decisions are append-only.
   - **Frozen sources.** Sources are added and judged only while the item is a draft or in review, so an approval stands on the sources as they were.
4. **Publishing needs the approval of the item's latest version while the item is approved or published.** This is added to migration 0005's gate (exact version, verified and connected account, module, kill switch). An approval of a superseded version no longer publishes, nor does an approval of content that is being corrected.
5. **A correction reopens approved or published content.**
   - Anyone with a content role may open one, giving a reason and a public notice. The item becomes a draft, and the new version goes through review again.
   - Its approval closes the correction (`closed_approval_id`). One correction is open at a time, and a correction cannot be closed by hand.
6. **A withdrawal is final and comes from a person holding `approval.decide`.**
   - It gives a reason and a public notice. It is for approved, published or corrected content; a draft is archived instead.
   - It cancels the item's queued publishing jobs (their number is recorded on the withdrawal), ends its open review and correction, and moves the item to withdrawn.
   - Removing posts that are already live on a platform is left to the publishing workers (M8), where the platform allows it.
7. **Archiving is final.** It applies to a draft, to an approved item that was never published, or to withdrawn content, and it needs a reason.
8. **The API** (`EditorialController`, 11 operations under `/content/{id}`):
   - review requests: ask for one, list them, cancel one;
   - decisions: record one, list them;
   - corrections: open one, list them;
   - withdrawal: withdraw, read it;
   - archive;
   - status history.

   Events: `content.review.requested`, `content.approved` and `content.rejected` (F's catalogue), and the proposed `content.review.cancelled`, `content.correction.opened`, `content.withdrawn` and `content.archived`. The catalogue's write roles (tenant owner, client administrator, editorial manager, content creator) may ask for a review, beyond F's content creator, as for the M6 content paths.

## Consequences

- A defect in the API cannot approve content, publish unapproved or superseded text, skip a source check, let authors approve their own work, or change a status without leaving a record.
- AI drafts can be approved only by someone other than the person who asked for them, as with human authors.
- Decisions follow the role catalogue's permissions. Giving more roles `approval.decide` is a change to the catalogue, not to the code.
- The `published` status is set by the publishing workers when a job completes (M8). Until then content reaches approved and stops there.
- Taking down posts that are already published, and sending notices of corrections and withdrawals through the notifications service, belong to M8 and to the notifications service.

## Alternatives considered

- **Letting the API write the status after checking the rules itself.** Rejected: a defect would then be enough to publish unapproved content, and the history could be incomplete.
- **Allowing a decision without a review request.** Rejected: ADR-0018 separates asking from deciding, and linking each decision to its request records which review it answered and closes the request.
- **Allowing approved content to take new versions.** Rejected: edits after approval would leave published text without review. A correction makes the reopening explicit and gives it a public notice.

## References

- [`0018_editorial_governance.sql`](../../../database/migrations/0018_editorial_governance.sql), [`14_editorial_governance.sql`](../../../database/tests/14_editorial_governance.sql)
- [`editorial.controller.ts`](../../../services/core-api/src/content/editorial.controller.ts), [`editorial.test.ts`](../../../services/core-api/test/integration/editorial.test.ts)
- [ADR-0018](0018-approvals-record-decisions-review-requests-are-separate.md), [ADR-0029](0029-ai-orchestration-and-content-studio.md)
