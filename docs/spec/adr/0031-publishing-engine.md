# ADR-0031: Publishing engine: a database queue moved only by the worker's functions, one attempt at a time, and ambiguous results reconciled before any retry (M8)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (owner decision D-19, 2026-12-22; implemented in M8) |
| Date | 2026-12-22 |
| Reconciliation item | — |
| Deciders | THYRON owner (D-19), on THYRON engineering's proposal |

## Context

Milestone M8 builds publishing and integrations ([04 §6–8](../04-accounts-connectors-publishing.md), [07 §3.6](../07-api-contracts.md)). Its acceptance tests are:

- F-010: a publishing job enters a controlled queue;
- F-011: the platform's result is recorded;
- S-004 (no unapproved publication) must keep passing;
- the scale requirement of no duplicate publication.

Specification 04 §8.1 states the rule this ADR turns into design: *the system must not automatically retry an ambiguous publishing operation in a way that creates duplicate public posts. Use idempotency keys, and reconcile uncertain results against the platform before retrying.*

Before M8, migration 0005 and migration 0018 checked a job when it was created:

- an approved decision on this exact version;
- a verified and connected account in the same workspace;
- the `comms_ops` module;
- no kill switch;
- the approved latest version of an approved or published item.

Nothing ran the jobs. The application role could write a job's status, attempts and receipts directly, and no one could tell a failed attempt from one whose result was unknown.

## Decision

1. **People create and cancel jobs; only the worker moves them** (migration 0019).
   - **Creating.** Queueing needs `publishing.create`, held by the publishing operator. The database records the requester from the session.
     - A campaign must be in the same workspace.
     - A schedule runs from now to one year ahead.
     - A job always starts `queued`, with no progress recorded.
   - **What people may change.** A job's request never changes. The application role may change only `status`, and only from `queued` to `cancelled`. That is allowed for the requester, a holder of `publishing.create` or an editorial manager (`approval.decide`), and the database records who cancelled and when.
   - **What only the worker writes.** Progress columns, attempts, receipts and reconciliations are written only by `SECURITY DEFINER` functions granted to `thyron_worker`.
     - Those functions mark the transaction with a flag. Even the database owner cannot change progress without it.
     - Jobs, attempts, receipts and reconciliations are never deleted.
   - **Problem codes.** Each refusal of the request gate now names its problem code, for example `publishing.approval_mismatch`.
2. **The gate is checked again when the attempt starts** (`publishing.gate_reason`), not only when the job is queued.
   - Content corrected or withdrawn after queueing is not published. The job fails with the reason.
   - A kill switch on the tenant or the account holds the job, which stays queued. It is not failed.
   - A disconnected account, a module no longer licensed or a changed approval fails the job.
3. **Rate limits are respected before the platform is called.** `publishing.rate_ok` counts the account's attempts against two limits:
   - the platform's `per_account` `publish` limit in the rate-limit registry (M5);
   - the customer's own `posts_per_day`.

   A job over either limit is not taken. If it is already taken, it waits five minutes.
4. **One attempt at a time, committed before the platform is called.**
   - `publishing.next_job()` takes due jobs with `FOR UPDATE SKIP LOCKED`.
   - `publishing.start_attempt()` records the attempt and sets the job to `started` in its own transaction.
   - The worker then calls the platform and records the result with `publishing.finish_attempt()` in a new transaction.

   A crash between the call and the record therefore leaves a started attempt, never a silent second post. A job left `started` for 15 minutes is taken again and its attempt recorded as ambiguous (`publishing.worker_interrupted`).
5. **Each result is classified.** The connector sends the job's idempotency key with the request (`Idempotency-Key`).

   | Platform answer | Outcome | What happens next |
   |---|---|---|
   | A post id | `succeeded` | A receipt is recorded and the job completes. |
   | 429 or 503 | `failed`, retryable | The job is queued again after `Retry-After`, or after a backoff of 1, 2, 4 and 8 minutes. There are at most five attempts. |
   | Any other refusal (401, 403, 4xx) | `failed`, final | The job fails with the problem code, for example `publishing.content_rejected`. |
   | A timeout, no answer, 408, 500, 502 or 504, or a success without a post id | `ambiguous` | The job waits for reconciliation (decision 6). |

   The worker also refuses, without calling the platform, a post longer than the connector's maximum (`publishing.content_too_long`) and a platform with no publishing endpoint configured (`publishing.not_supported`).
6. **An ambiguous job is never retried blindly.** `start_attempt` refuses it. The worker asks the platform for a post with the job's idempotency key, and `publishing.reconcile()` records each answer in the append-only `publishing.reconciliations`.

   | Lookup answer | What happens next |
   |---|---|
   | `found` | The post found becomes the receipt. |
   | `not_found` | Only this queues the job again, while attempts remain. |
   | `unknown` | The job is asked about again in ten minutes. After a day without an answer it fails with `publishing.unreconciled`, for a person to check at the platform. |
7. **A receipt is recorded once and never changed** (F-011).
   - It holds the platform's post id, its https address and the time.
   - The first completed job moves the item from `approved` to `published`.
   - A post that is found after its item was withdrawn gets a receipt marked for takedown.
8. **Withdrawal takes posts down** (completing [ADR-0030](0030-editorial-governance.md) decision 6).
   - Withdrawing an item marks its receipts' `takedown_status` as `pending`.
   - The worker deletes each post through the connector and records the result: `removed`, `unsupported` (the platform or its configuration offers no deletion; someone must remove the post at the platform) or `failed`.
   - A post that is already gone counts as removed.
   - The receipt records when the post was taken down. The takedown is recorded once.
9. **Connectors publish only through the platform's official API, as configured.**
   - `OAuthConnector` adds `publishContent`, `findPublication` and `deletePublication`.
   - The endpoints come from the `CONNECTOR_<PLATFORM>_PUBLISH_URL`, `_PUBLISH_TEXT_FIELD`, `_PUBLISH_ID_FIELD`, `_PUBLISH_URL_FIELD`, `_LOOKUP_URL` (with `{key}`), `_DELETE_URL` (with `{id}`) and `_MAX_TEXT_LENGTH` settings. They must be https addresses and cannot follow redirects.
   - A request naming a platform without a publishing endpoint is refused when it is made (`publishing.connector_not_configured`).
   - The worker reads the account's token from the vault for each call. The token is never stored elsewhere or logged.
10. **The text published** is the version's title and body, then the campaign's attribution, the sponsor disclosure when the campaign is paid, and the AI disclosure for an AI draft ([09 §1 B](../09-governance-compliance.md)). Campaigns are part of the publication record and never change; a different attribution is a new campaign.
11. **The API.**
    - `PublishingController`:
      - `POST /publishing/jobs` with a required `Idempotency-Key`. Each job's key is `<key>:<account_id>`. The same key with the same request returns the same jobs; with a different request it returns 409 `request.idempotency_conflict`.
      - List the jobs.
      - Read one job, with its attempts, reconciliations and receipt.
      - Cancel a job, with a reason.
      - Read a job's receipts.
    - `CampaignsController`: create a campaign, list the campaigns.
    - Events:
      - `publishing.job.created` from the requester;
      - `publishing.job.started`, `.completed` and `.failed` from the worker (actor `service`, `publishing-worker`);
      - the proposed `publishing.job.cancelled`, `publishing.post.removed` and `publishing.post.removal_failed`.
12. **The worker** (`PublishingRunner`) runs on the AI worker's `thyron_worker` login.
    - It is woken by each new job and runs on a timer (`PUBLISHING_INTERVAL_MS`, `PUBLISHING_RUN_ON_REQUEST`).
    - The login's pool is closed only after both workers have stopped.

## Consequences

- **No duplicate posts.** A defect in the API cannot publish, record a publication or skip the gate. A crash or a timeout cannot produce a second post unless the platform says there is no first one.
- **Changes after queueing count.** Corrections, withdrawals and kill switches that come after queueing take effect at the next attempt.
- **Deduplication depends on the platform.** It works fully only where the platform accepts an idempotency key or can be searched by one. Where it cannot, an ambiguous attempt stays unresolved until a person checks it, rather than being retried.
- **Connector settings come from each platform.** The endpoints and field names for each platform come from its developer registration and app review (an M5 prerequisite). Until those are configured, publishing to that platform is refused.
- **Media and threads are not covered yet.** Posts carry text only. Media uploads, threads and per-platform formats are added per connector.
- **Metrics are not covered yet.** Metrics retrieval (`getAccountMetrics`) follows with analytics (M9).

## Alternatives considered

- **Retrying every failure with a backoff.** Rejected: a timeout after the platform accepted the post would publish it twice, which 04 §8.1 forbids.
- **A message broker for the queue.** Deferred: the database queue keeps the job, its gate and its attempts in one transaction. A broker can feed the same functions later if volume requires it.
- **Letting the API record receipts reported by the platform's webhooks.** Deferred: webhooks differ by platform and would need their own verification. Recording through the worker's functions keeps one path.

## References

- [`0019_publishing_engine.sql`](../../../database/migrations/0019_publishing_engine.sql), [`15_publishing_engine.sql`](../../../database/tests/15_publishing_engine.sql)
- [`publishing.controller.ts`](../../../services/core-api/src/publishing/publishing.controller.ts), [`runner.ts`](../../../services/core-api/src/publishing/runner.ts), [`connectors.ts`](../../../services/core-api/src/accounts/connectors.ts)
- [`publishing.test.ts` (integration)](../../../services/core-api/test/integration/publishing.test.ts), [`publishing.test.ts` (unit)](../../../services/core-api/test/unit/publishing.test.ts)
- [ADR-0028](0028-account-control-plane-and-credential-vault.md), [ADR-0030](0030-editorial-governance.md)
