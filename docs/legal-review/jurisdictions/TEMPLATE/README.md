# Jurisdiction: ‹country name› (‹ISO 3166-1 alpha-2›)

[← Legal review pack](../../README.md)

> **Template.** Copy this folder to `jurisdictions/<code>/` for each country THYRON is launched in, as described in [README §5.2](../../README.md#52-adding-a-jurisdiction). Replace every ‹placeholder›. Each national environment the platform is launched in needs its own signed assessment; a sign-off for one country never covers another.
>
> This is a factual briefing prepared by engineering, not legal advice.

## 1. National environment facts

Taken from the environment's stored configuration package (`national.configuration_package`) and its deployment registration. Engineering fills this table and updates it when the configuration changes.

| Item | Value | Where it is held |
|---|---|---|
| National environment (name, id, status) | ‹› | `national.environments` ([`0002`](../../../../database/migrations/0002_global_national.sql)) |
| Sub-national jurisdictions recorded | ‹states / provinces / regions› | `national.jurisdictions` |
| Data region | ‹› | `national.environments.data_region` |
| Processing regions | ‹› | `processing_regions` ([`0014`](../../../../database/migrations/0014_national_configuration_engine.sql)) |
| AI processing regions | ‹› | `ai_processing_regions` |
| Cross-border transfers | ‹prohibited / with_safeguards / permitted› | `cross_border_transfers` |
| Languages, time zones, currency | ‹› | `national.environments` |
| Deployment modes offered | ‹shared cloud / dedicated / private / hybrid / sovereign› | `commercial.deployment_registrations` ([`0023`](../../../../database/migrations/0023_deployments_portability.sql)) |
| Platforms marked available | ‹› | `national.platform_availability` |
| Modules marked available or restricted | ‹› | `national.service_availability` |

## 2. Jurisdiction profiles to be reviewed

The system knows ten profile types. Two are gates: the environment cannot be activated without an approved `data_protection` profile, and modules that need legal authorisation are unavailable without an approved `intelligence_law` profile ([ADR-0026](../../../spec/adr/0026-national-configuration-engine.md)). The others are stored and versioned but their rules are not evaluated by code ([03 §8](../../03-cross-jurisdiction-issues.md#8-what-counsels-approval-of-a-jurisdiction-profile-means-in-the-system)).

| Profile type | Template section | Gate in the system | Profile version reviewed | Approved (date, by) |
|---|---|---|---|---|
| `data_protection` | §2 | Environment activation | ‹› | ‹› |
| `privacy` | §2 | — | ‹› | ‹› |
| `intelligence_law` | §3, §4 | Availability of `crime_intel` and person-level collection | ‹› | ‹› |
| `evidence` | §5 | — | ‹› | ‹› |
| `records` | §6 | — | ‹› | ‹› |
| `accessibility` | §7 | — | ‹› | ‹› |
| `election` | §9 | — | ‹› | ‹› |
| `political_advertising` | §9 | — | ‹› | ‹› |
| `campaign_finance` | §9 | — | ‹› | ‹› |
| `platform_rules` | [03 §4](../../03-cross-jurisdiction-issues.md#4-platform-terms-of-service-and-api-terms) | — | ‹› | ‹› |

Areas with no profile type: procurement security certification (§8), minors (§10), biometrics (§11), breach notification (§12), AI rules (§13).

## 3. Questions

The question set is in [questions.md](questions.md). Cross-jurisdiction questions X-01 to X-34 ([03](../../03-cross-jurisdiction-issues.md)) are answered for this jurisdiction too, where the answer depends on the country.

## 4. Sign-off record

Completed by counsel (✎) and engineering, as described in [README §6](../../README.md#6-sign-off-record-one-per-jurisdiction).

| Field | Entry |
|---|---|
| Jurisdiction (and sub-national jurisdictions covered) | ✎ |
| National environment (name and id in THYRON) | |
| Pack version reviewed (commit id of `docs/legal-review/`) | |
| Reviewer (name, qualification and bar or professional registration) | ✎ |
| Firm or chambers (or in-house department) | ✎ |
| Date of sign-off | ✎ |
| Scope reviewed | ✎ |
| Outcome | ✎ |
| Conditions (numbered; who acts; by when) | ✎ |
| Jurisdiction profiles approved in THYRON on the basis of this review | |
| THYRON approver of those profiles | |
| Owner's acceptance of conditions not yet met | |
| Next review due | ✎ |

## 5. Change log

Facts in the pack that changed after the version counsel reviewed, and whether counsel asked for a fresh review.

| Date | Change (file and section) | Counsel informed | Fresh review needed |
|---|---|---|---|
| ‹› | ‹› | ‹› | ‹› |
