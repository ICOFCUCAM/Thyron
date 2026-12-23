# ADR-0042: Working product: AI switched on in the test site, public-information collectors, social platforms ready for sandbox publishing, analytics within target under load, and the efficiency test environment (M17)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (owner decision D-35, 2026-12-23; implemented in M17) |
| Date | 2026-12-23 |
| Reconciliation item | — |
| Deciders | THYRON owner (D-35), on THYRON engineering's proposal |

## Context

The owner adopted M17 (D-33): M1 to M16 built the engines, but three of them could not do their real job because nothing connected them to the outside world (no AI provider, no social platform, no collectors), and the analytics reports failed under load. M17 makes the product work end to end and measures how efficient it is.

The owner has not yet chosen the AI provider and its key, which platforms and sources come first, or where the test environment runs. The work is built so that each choice plugs in later; nothing names a provider, platform, source, country or model as a default.

The work ran on four branches in parallel; each was reviewed and merged, and every suite passes on the merged code.

## Decision

1. **AI in the test site.** The hosted test site reads its AI settings from the deployment (`infra/test-site/core/ai-settings.sh`): provider, an opaque model name, the processing region (required, no default) and the key, which is removed from the start script's environment before anything else starts and reaches only the API process. Without a key AI stays off. A deterministic synthetic stand-in (`tools/synthetic-model`, every output marked `[SYNTHETIC]`) lets the whole AI path run with no provider account; an integration test runs drafting, the editorial rules, summaries and prompt-injection reporting through it.
2. **Public-information collectors** (migration 0034). A registry of public sources per national environment records legal basis, terms of use, collection method, rate limits, language and credibility; an entry is approved by a second staff member and an entry whose terms forbid automated collection is never approved. A workspace switches collection on for a source linked to an approved entry. Feed, web-page and platform-public-API collectors (the last against a simulator only) fetch through two allow-lists with SSRF and DNS-rebinding protection, honour robots.txt, store content in the evidence store, deduplicate by hash and feed the existing analysis and alerts. Alerts THY-MON-34 and THY-MON-35.
3. **Social platforms** ready for sandbox publishing. Profiles for the six platforms in spec 04 are configuration templates that apply only when a deployment names one with its own registration; adapters exist only where the generic connector cannot express a flow. Simulators cover connect, approval, publish, receipt, withdrawal, refresh, revocation, rate limits and the ambiguous outcome for each. Facebook Pages, X and LinkedIn can publish text; Instagram, YouTube and TikTok need media, which content does not yet hold. Owner guides explain each developer registration. Three defects found on the way were fixed (X's platform code refused, every deployment's callback path wrong, expired tokens never refreshed by the health check).
4. **Analytics within target** (migration 0033). Typed account and item columns with indexes that row-level security can use, and an index on publishing jobs by version; the per-account and per-item sums now match on workspace. Locally the analytics routes fell from 5–6 s to under 10 ms, and the 100-user dashboard and mixed runs pass NFR-PF-04. Recording a metric for an account or item outside the current workspace is now refused.
5. **Efficiency test environment** (`infra/efficiency`). A Docker Compose bundle for any host (not the test-site hosting service) with the API, worker replicas, PostgreSQL, Prometheus and the tools to seed the multi-country data, run the load test, the AI throughput driver and the M16 rehearsal, and summarise a run into a report with a cost model whose prices must be supplied. The first local report is `infra/efficiency/reports/2026-12-23-local.md`.

## Consequences

- The product does its work end to end with synthetic data: an AI-assisted draft is approved by a second person and published to a simulated platform with its receipt, and collected public items are analysed and raise an alert.
- Local measurements are not production capacity: all of them ran on one shared four-core machine, and a run while the machine was saturated failed and is recorded as such.
- Platform facts are written from knowledge, not live documentation (the documentation sites could not be reached), and are marked unverified until checked.
- Media on content versions, a scheduled token-refresh worker, a shared rate limiter across collector replicas and a daily rollup for the analytics overview are not built.
- Migration 0033 rewrites the metrics table under an exclusive lock: apply it in a maintenance window where the table is large.

## Owner decisions still open

The AI provider, key, model and region; which platforms first and THYRON's developer registrations (business verification at Meta and Google; the X API plan is a cost decision); which public sources first in each country's registry, the production egress allow-list and the retention of collected content; where the efficiency environment runs, the prices for its cost model and an AI latency target.

## Alternatives considered

- **Calling a real AI provider in tests:** rejected; tests must not depend on an account or send data out. The synthetic stand-in exercises the same interface.
- **Built-in default sources or platforms:** rejected; sources and platforms are data that a country's administrators and the owner approve.
- **A rollup table for analytics now:** deferred; typed columns and usable indexes met the target without a second copy of the data.
