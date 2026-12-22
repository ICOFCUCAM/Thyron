# Jurisdiction: Ghana (GH)

[← Legal review pack](../../README.md)

The second completed instance of the [jurisdiction template](../TEMPLATE/README.md), after the [United States](../us/README.md). Ghana is the **candidate** second launch country for milestone M14 ("Multi-country and sovereign national deployment", [12 §2.1](../../../spec/12-roadmap.md); [17 D-25](../../../spec/17-decisions-log.md)). It is already the second worked example of the pilot kit ([`tools/pilot/countries/gh.json`](../../../../tools/pilot/countries/gh.json); [docs/pilot/countries.md](../../../pilot/countries.md)).

> **Launching in Ghana needs the owner's decision.** The roadmap lists "Which countries next" as a decision to take first for M14 ([12 §2.1](../../../spec/12-roadmap.md)), and the owner has not yet made it. This folder prepares counsel's review so that, if the owner chooses Ghana, the review can start at once. Nothing here is a market decision.
>
> Factual briefing prepared by engineering. Not legal advice. Each question states facts and asks; none states what a Ghanaian law requires or whether THYRON or a customer complies. Ghanaian laws and authorities are named only to frame questions; where engineering is unsure of a name or its current status, the question says "counsel to confirm".

This folder covers the national law of Ghana and, where relevant, rules of the regions and of metropolitan, municipal and district assemblies in which customers are onboarded; counsel names the ones covered in the sign-off record.

## 1. National environment facts

From the national configuration file ([`gh.json`](../../../../tools/pilot/countries/gh.json), revision `gh-2026-12-22.2`), which the pilot tool applies through THYRON's API ([`tools/pilot/README.md`](../../../../tools/pilot/README.md)). Once applied, the stored configuration package (`national.configuration_package`, one immutable version per change) is the authority; engineering updates this table when it changes.

| Item | Value | Where it is held |
|---|---|---|
| National environment | **Not yet created.** "Ghana national", to be created from `gh.json`; status `pending` until an approved, effective `data_protection` profile exists (`national.no_approved_profile`) | `national.environments` ([`0002`](../../../../database/migrations/0002_global_national.sql)); activation gate in [`0014`](../../../../database/migrations/0014_national_configuration_engine.sql) |
| Country | `GH`, Ghana, status `supported` (to be registered) | `global.countries`; `gh.json` `country` |
| Sub-national jurisdictions | `GH` (national); regions `GH-AA` Greater Accra, `GH-AH` Ashanti, `GH-NP` Northern, `GH-WP` Western — a representative subset, not every region | `national.jurisdictions`; `gh.json` `jurisdictions` |
| Data region | `af-south-1` (AWS). This region is **not in Ghana** (`gh.json` `configuration.residency.note`). THYRON's reference infrastructure is AWS ([ADR-0035 decision 1](../../../spec/adr/0035-hybrid-infrastructure-and-sovereign-delivery.md)), which engineering understands to have no region in Ghana; infrastructure to confirm the providers' current regions before launch | `national.environments.data_region` |
| Processing regions | `af-south-1` | `processing_regions` ([`0014`](../../../../database/migrations/0014_national_configuration_engine.sql)) |
| AI processing regions | `af-south-1`. Engineering has not confirmed that the AI provider configured by the gateway processes requests in that region; if it does not, AI tasks for Ghana are refused (`ai.region_not_allowed` against the environment, `ai.region_not_registered` against the deployment registration), unless the AI regions are changed before activation | `ai_processing_regions`; [ADR-0029 decision 2](../../../spec/adr/0029-ai-orchestration-and-content-studio.md); [`0023`](../../../../database/migrations/0023_deployments_portability.sql) |
| Backup location | **Open decision.** The example pilot keeps backups in `af-south-1`, the data region; `configuration.residency.backup_region` is `null`. The options and their consequences are in [docs/pilot/backup-locations.md](../../../pilot/backup-locations.md); a prepared variant with a backup abroad is [`gh-backup-abroad.example.json`](../../../../tools/pilot/countries/gh-backup-abroad.example.json) | `gh.json`; [`pilots/gh-example.json`](../../../../tools/pilot/pilots/gh-example.json) `deployment.backup_locations` |
| Cross-border transfers | `with_safeguards`: a deployment location outside the environment's regions is refused unless the registration records a `transfer_mechanism` (`commercial.transfer_mechanism_required`) | `cross_border_transfers`; [`0023`](../../../../database/migrations/0023_deployments_portability.sql) |
| Languages | Default `en-GH`, English (Ghana) ([`0029`](../../../../database/migrations/0029_language_packs_ghana.sql)); no additional languages. Packs for Akan (`ak`), Ewe (`ee`), Ga (`gaa`) and Dagbani (`dag`) exist as `beta` with no interface text yet, and may be listed as additional languages | `national.environments`; `global.language_packs` |
| Time zone | `Africa/Accra` | `national.environments.time_zones` |
| Currency | `GHS`; contracts are recorded in the national environment's currency ([`0027`](../../../../database/migrations/0027_contract_currency_from_country.sql)) | `national.environments.default_currency` |
| Security requirements | Sessions time out after 30 minutes; IP allow-list required; phishing-resistant MFA not required country-wide; customer-managed keys by edition, not country-wide. Multi-factor sign-in is always required and is not a setting | `security_requirements` ([`0014`](../../../../database/migrations/0014_national_configuration_engine.sql)) |
| Deployment modes offered | Shared cloud on platform deployment `af-shared-1` in `af-south-1`. Dedicated, private, hybrid and sovereign deployments are possible in the platform but none is planned for Ghana | `gh.json` `platform_deployments`; `commercial.deployment_registrations` ([`0023`](../../../../database/migrations/0023_deployments_portability.sql)) |
| Infrastructure stack | **None exists for Ghana.** The only production Terraform environment is the US shared cloud (`us-east-1`, backups `us-west-2`) | [`infra/terraform/environments/prod/main.tf`](../../../../infra/terraform/environments/prod/main.tf) |
| Platforms | Facebook, Instagram, X, LinkedIn, YouTube `unverified` (each with what to verify); TikTok `unavailable` in the example | `national.platform_availability`; `gh.json` `platform_availability` |
| Modules available | Platform administration, communications operations, analytics, governance, incident | `national.service_availability` |
| Modules restricted | Integration (API access only for integrations reviewed by THYRON) | same |
| Modules unavailable | Media monitoring, public-source intelligence, threat detection, evidence, crime intelligence, own-mention add-on — each "not offered until counsel has reviewed" the profile named in its note | same |
| Draft rules | Ten profiles, all `pending_counsel_review` with `counsel_review_required: true`: nine for `GH` (all profile types except `campaign_finance`) and `records` for `GH-AA` | `national.jurisdiction_profiles`; `gh.json` `jurisdiction_profiles` |

## 2. Jurisdiction profiles to be reviewed

As in the [template §2](../TEMPLATE/README.md#2-jurisdiction-profiles-to-be-reviewed). `gh.json` holds a draft for nine of the ten types; it has **no `campaign_finance` draft** (GH-9.4 asks whether one is needed).

| Profile type | Questions | Gate in the system | Draft in `gh.json` | Version reviewed | Approved (date, by) |
|---|---|---|---|---|---|
| `data_protection` | GH-2.x | Environment activation | `GH` | — | — |
| `privacy` | GH-2.x, GH-3.x | — | `GH` | — | — |
| `intelligence_law` | GH-3.x, GH-4.x | `crime_intel` and person-level collection | `GH` | — | — |
| `evidence` | GH-5.x | — | `GH` | — | — |
| `records` | GH-6.x | — | `GH`, `GH-AA` | — | — |
| `accessibility` | GH-7.x | — | `GH` | — | — |
| `election` | GH-9.x | — | `GH` | — | — |
| `political_advertising` | GH-9.x | — | `GH` | — | — |
| `campaign_finance` | GH-9.4 | — | **none** | — | — |
| `platform_rules` | X-12 to X-15, GH-14.3 | — | `GH` | — | — |

Areas with no profile type: procurement security certification (§8), minors (§10), biometrics (§11), breach notification (§12), AI rules (§13).

## 3. Questions

[questions.md](questions.md), plus the cross-jurisdiction questions X-01 to X-34 in [03](../../03-cross-jurisdiction-issues.md) as they apply to Ghana. X-01 to X-03 (transfers, backups) and X-04 (AI region) are especially relevant because the data region is outside Ghana.

## 4. Sign-off record

Completed by counsel and engineering, as described in [README §6](../../README.md#6-sign-off-record-one-per-jurisdiction). This record is the evidence behind the release record `legal-compliance-assessment` for `GH` (gate G-06; blank record in [`tools/release-gates/templates/gh/records/`](../../../../tools/release-gates/templates/gh/records/legal-compliance-assessment.GH.json)).

| Field | Entry |
|---|---|
| Jurisdiction (and regions or assemblies covered) | |
| National environment (name and id in THYRON) | Not yet created |
| Pack version reviewed (commit id of `docs/legal-review/`) | |
| Reviewer (name, qualification and enrolment as a lawyer in Ghana) | |
| Firm or chambers (or in-house department) | |
| Date of sign-off | |
| Scope reviewed | |
| Outcome | |
| Conditions (numbered; who acts; by when) | |
| Jurisdiction profiles approved in THYRON on the basis of this review | |
| THYRON approver of those profiles | |
| Owner's acceptance of conditions not yet met | |
| Next review due | |

Status: **open**. The release gate for Ghana ([README §5](../../README.md#5-the-release-gate-one-assessment-per-launch-jurisdiction)) is not met, and Ghana is not yet chosen as a launch country.

## 5. Change log

| Date | Change (file and section) | Counsel informed | Fresh review needed |
|---|---|---|---|
| 2026-12-22 | Folder first written (M14 preparation); `gh.json` default language changed from `en` to `en-GH` (migration 0029) | — | — |
