# Jurisdiction: United States (US)

[← Legal review pack](../../README.md)

The first completed instance of the [jurisdiction template](../TEMPLATE/README.md). The United States is THYRON's first launch market ([17 D-03, D-06](../../../spec/17-decisions-log.md)); milestone M12 is the initial US commercial deployment ([12 §2](../../../spec/12-roadmap.md)). This folder covers federal law and the law of each state (and, where relevant, locality) in which a customer is onboarded; counsel names the states covered in the sign-off record.

> Factual briefing prepared by engineering. Not legal advice. Each question states facts and asks; none states what a law requires.

## 1. National environment facts

| Item | Value | Source |
|---|---|---|
| National environment | **Not yet created.** No country or environment is seeded by the migrations; THYRON staff create it through the national API ([ADR-0026](../../../spec/adr/0026-national-configuration-engine.md)) | Repository search of `database/migrations` for seeded countries (2026-12-22) |
| Sub-national jurisdictions | To be recorded in `national.jurisdictions` (level `state`, `municipality` and others available) | [`0002_global_national.sql`](../../../../database/migrations/0002_global_national.sql) line 135 |
| Data region | `us-east-1` (AWS) in the production shared-cloud stack | [`infra/terraform/environments/prod/main.tf`](../../../../infra/terraform/environments/prod/main.tf) |
| Processing | `us-east-1` | same |
| Backups | `us-west-2` | same and `providers.tf` |
| Administrative access | `us` | same |
| AI processing | `us`; provider adapter: Anthropic (off by default); requests carry the optional `AI_INFERENCE_GEO` setting | same; [`config.ts`](../../../../services/core-api/src/config/config.ts); [`gateway.ts`](../../../../services/core-api/src/ai/gateway.ts) |
| Cross-border transfers | To be set; default `prohibited` | [`0014_national_configuration_engine.sql`](../../../../database/migrations/0014_national_configuration_engine.sql) line 108 |
| Interface languages planned | en-US among others | NFR-LC-02 ([20 §9](../../../spec/20-non-functional-requirements.md)) |
| US-only deployment | Required from M12 (NFR-DRS-04) | [20 §10](../../../spec/20-non-functional-requirements.md) |
| Platforms | Integration targets Meta, X, LinkedIn, TikTok, YouTube; none configured | [04 §7](../../../spec/04-accounts-connectors-publishing.md) |

## 2. Jurisdiction profiles to be reviewed

As in the [template §2](../TEMPLATE/README.md#2-jurisdiction-profiles-to-be-reviewed). For the United States the profiles will need a federal jurisdiction and one per state served; whether a single `data_protection` profile can describe a patchwork of state laws is question US-1.3.

| Profile type | Questions | Gate in the system | Version reviewed | Approved (date, by) |
|---|---|---|---|---|
| `data_protection`, `privacy` | US-2.x | Activation (`data_protection`) | — | — |
| `intelligence_law` | US-3.x, US-4.x | `crime_intel` and person-level collection | — | — |
| `evidence` | US-5.x | — | — | — |
| `records` | US-6.x | — | — | — |
| `accessibility` | US-7.x | — | — | — |
| `election`, `political_advertising`, `campaign_finance` | US-9.x | — | — | — |
| `platform_rules` | X-12 to X-15 | — | — | — |

## 3. Questions

[questions.md](questions.md), plus the cross-jurisdiction questions X-01 to X-34 in [03](../../03-cross-jurisdiction-issues.md) as they apply to the United States.

## 4. Sign-off record

| Field | Entry |
|---|---|
| Jurisdiction (and states and localities covered) | |
| National environment (name and id in THYRON) | Not yet created |
| Pack version reviewed (commit id of `docs/legal-review/`) | |
| Reviewer (name, qualification and bar admission) | |
| Firm (or in-house department) | |
| Date of sign-off | |
| Scope reviewed | |
| Outcome | |
| Conditions (numbered; who acts; by when) | |
| Jurisdiction profiles approved in THYRON on the basis of this review | |
| THYRON approver of those profiles | |
| Owner's acceptance of conditions not yet met | |
| Next review due | |

Status: **open**. The release gate for the United States ([README §5](../../README.md#5-the-release-gate-one-assessment-per-launch-jurisdiction)) is not met.

## 5. Change log

| Date | Change (file and section) | Counsel informed | Fresh review needed |
|---|---|---|---|
| 2026-12-22 | Pack first written | — | — |
