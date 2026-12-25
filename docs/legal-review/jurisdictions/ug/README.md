# Jurisdiction: Uganda (UG)

[← Legal review pack](../../README.md)

The third completed instance of the [jurisdiction template](../TEMPLATE/README.md), after the [United States](../us/README.md) and [Ghana](../gh/README.md). On 2026-12-23 the owner chose Uganda as THYRON's **first launch country**, with a pilot customer there who is not yet named ([17 D-32](../../../spec/17-decisions-log.md)). THYRON stays a global platform: Uganda is one national environment configured from its own file ([`tools/pilot/countries/ug.json`](../../../../tools/pilot/countries/ug.json)), and nothing in the platform defaults to it.

> Factual briefing prepared by engineering. Not legal advice. Each question states facts and asks; none states what a Ugandan law requires or whether THYRON or a customer complies. Ugandan laws and authorities are named only to frame questions; where engineering is unsure of a name, a citation, its current status or the effect of a court decision, the question says "counsel to confirm". Laws of Uganda were republished in a revised edition with new chapter numbers (engineering understands in 2023; counsel to confirm), so chapter numbers are not given here.

This folder covers the national law of Uganda and, where relevant, rules of the Kampala Capital City Authority and of district local governments in which customers are onboarded; counsel names the ones covered in the sign-off record.

## 1. National environment facts

From the national configuration file ([`ug.json`](../../../../tools/pilot/countries/ug.json), revision `ug-2026-12-23.1`), which the pilot tool applies through THYRON's API ([`tools/pilot/README.md`](../../../../tools/pilot/README.md)). Once applied, the stored configuration package (`national.configuration_package`, one immutable version per change) is the authority; engineering updates this table when it changes.

| Item | Value | Where it is held |
|---|---|---|
| National environment | **Not yet created.** "Uganda national", to be created from `ug.json`; status `pending` until an approved, effective `data_protection` profile exists (`national.no_approved_profile`) | `national.environments` ([`0002`](../../../../database/migrations/0002_global_national.sql)); activation gate in [`0014`](../../../../database/migrations/0014_national_configuration_engine.sql) |
| Country | `UG`, Uganda, status `supported` (to be registered) | `global.countries`; `ug.json` `country` |
| Sub-national jurisdictions | `UG` (national); regions `UG-C` Central, `UG-E` Eastern, `UG-N` Northern, `UG-W` Western; district `UG-102` Kampala — a representative subset of ISO 3166-2:UG, not every district or city | `national.jurisdictions`; `ug.json` `jurisdictions` |
| Data region | `contabo-de-1`: Contabo's own data centres in Germany, the owner's **provisional** choice (D-48, 2026-12-25). Neither Contabo nor Hetzner has a location in Uganda or Africa, so Ugandan data on the shared cloud would be held abroad. The environment is created only after counsel answers UG-2.4 to UG-2.6 and UG-8.2, because data and processing regions are fixed once it is active (`national.residency_fixed`); customers counsel requires to be hosted in Uganda would move to an in-country deployment | `national.environments.data_region`; `ug.json` `configuration.residency` |
| Processing regions | `contabo-de-1` | `processing_regions` ([`0014`](../../../../database/migrations/0014_national_configuration_engine.sql)) |
| AI processing regions | None: the AI processing location is not yet chosen (launch checklist 2.2), so AI tasks for Uganda are refused (`ai.region_not_allowed`, `ai.region_not_registered`) until the AI regions are set before activation (UG-13.3) or the in-country model pack is used | `ai_processing_regions`; [ADR-0029 decision 2](../../../spec/adr/0029-ai-orchestration-and-content-studio.md); [`0023`](../../../../database/migrations/0023_deployments_portability.sql) |
| Backup location | `hetzner-fi-hel1`: Hetzner's park in Helsinki, Finland, a second provider in another country (D-48). It is outside the environment's regions, so every deployment registration that keeps a backup there must record the transfer mechanism counsel advises (UG-2.5); without it the registration is refused (`commercial.transfer_mechanism_required`) | `ug.json`; [`pilots/ug-example.json`](../../../../tools/pilot/pilots/ug-example.json); [docs/pilot/uganda-owner-decisions.md](../../../pilot/uganda-owner-decisions.md) |
| Cross-border transfers | `with_safeguards` (working assumption for counsel): a deployment location outside the environment's regions is refused unless the registration records a `transfer_mechanism` (`commercial.transfer_mechanism_required`) | `cross_border_transfers`; [`0023`](../../../../database/migrations/0023_deployments_portability.sql) |
| Languages | Default `en-UG`, English (Uganda) ([`0039`](../../../../database/migrations/0039_language_packs_uganda.sql)); additional `sw`, Swahili (beta pack from `0014`). English and Swahili are, as engineering understands, Uganda's official languages (counsel to confirm). Beta packs exist for Luganda (`lg`, from `0014`), Runyankore (`nyn`), Lusoga (`xog`), Ateso (`teo`) and Acholi (`ach`) and may be listed. **No application ships Swahili or any Ugandan language interface text today** (apps hold English, French and Arabic) | `national.environments`; `global.language_packs` |
| Time zone | `Africa/Kampala` (UTC+3 all year) | `national.environments.time_zones` |
| Currency | `UGX`; contracts are recorded in the national environment's currency ([`0027`](../../../../database/migrations/0027_contract_currency_from_country.sql)) | `national.environments.default_currency` |
| Security requirements | Working assumptions: sessions time out after 30 minutes; IP allow-list required; phishing-resistant MFA required country-wide; customer-managed keys by edition, not country-wide. Multi-factor sign-in is always required and is not a setting | `security_requirements` ([`0014`](../../../../database/migrations/0014_national_configuration_engine.sql)) |
| Deployment modes offered | Shared cloud on platform deployment `ug-shared-1` in `contabo-de-1`. Dedicated, private, hybrid and sovereign deployments are possible in the platform; none is planned yet | `ug.json` `platform_deployments` |
| Infrastructure stack | **None exists for Uganda.** The only production Terraform environment is the US shared cloud | [`infra/terraform/environments/prod/main.tf`](../../../../infra/terraform/environments/prod/main.tf) |
| Platforms | Facebook `unavailable`: independent measurements report that access to it in Uganda has been blocked by regulatory order since January 2021 (not verified by THYRON). Instagram, X, LinkedIn, TikTok, YouTube `unverified`, each with what to verify; access to social platforms was also reported restricted around the January 2026 general election | `national.platform_availability`; `ug.json` `platform_availability` |
| Modules available | Platform administration, communications operations, analytics, governance, incident | `national.service_availability` |
| Modules restricted | Integration (API access only for integrations reviewed by THYRON) | same |
| Modules unavailable | Media monitoring, public-source intelligence, threat detection, evidence, crime intelligence, own-mention add-on — each "not offered until counsel has reviewed" the profile named in its note | same |
| Draft rules | Eleven profiles, all `pending_counsel_review` with `counsel_review_required: true`: all ten profile types for `UG`, and `records` for `UG-102` Kampala | `national.jurisdiction_profiles`; `ug.json` `jurisdiction_profiles` |

## 2. Jurisdiction profiles to be reviewed

As in the [template §2](../TEMPLATE/README.md#2-jurisdiction-profiles-to-be-reviewed).

| Profile type | Questions | Gate in the system | Draft in `ug.json` | Version reviewed | Approved (date, by) |
|---|---|---|---|---|---|
| `data_protection` | UG-2.x | Environment activation | `UG` | — | — |
| `privacy` | UG-2.x, UG-3.x | — | `UG` | — | — |
| `intelligence_law` | UG-3.x, UG-4.x | `crime_intel` and person-level collection | `UG` | — | — |
| `evidence` | UG-5.x | — | `UG` | — | — |
| `records` | UG-6.x | — | `UG`, `UG-102` | — | — |
| `accessibility` | UG-7.x | — | `UG` | — | — |
| `election` | UG-9.x | — | `UG` | — | — |
| `political_advertising` | UG-9.x | — | `UG` | — | — |
| `campaign_finance` | UG-9.3, UG-9.4 | — | `UG` | — | — |
| `platform_rules` | X-12 to X-15, UG-14.3, UG-15.x | — | `UG` | — | — |

Areas with no profile type: procurement security certification (§8), minors (§10), biometrics (§11), breach notification (§12), AI rules (§13), network and platform restrictions (§15).

## 3. Questions

[questions.md](questions.md), plus the cross-jurisdiction questions X-01 to X-34 in [03](../../03-cross-jurisdiction-issues.md) as they apply to Uganda. X-01 to X-04 (transfers, backups, AI region) are especially relevant until the hosting location is confirmed.

## 4. Sign-off record

Completed by counsel and engineering, as described in [README §6](../../README.md#6-sign-off-record-one-per-jurisdiction). This record is the evidence behind the release record `legal-compliance-assessment` for `UG` (gate G-06; blank record in [`tools/release-gates/templates/ug/records/`](../../../../tools/release-gates/templates/ug/records/legal-compliance-assessment.UG.json)).

| Field | Entry |
|---|---|
| Jurisdiction (and cities or districts covered) | |
| National environment (name and id in THYRON) | Not yet created |
| Pack version reviewed (commit id of `docs/legal-review/`) | |
| Reviewer (name, qualification and enrolment as an advocate in Uganda) | |
| Firm or chambers (or in-house department) | |
| Date of sign-off | |
| Scope reviewed | |
| Outcome | |
| Conditions (numbered; who acts; by when) | |
| Jurisdiction profiles approved in THYRON on the basis of this review | |
| THYRON approver of those profiles | |
| Owner's acceptance of conditions not yet met | |
| Next review due | |

Status: **open**. The release gate for Uganda ([README §5](../../README.md#5-the-release-gate-one-assessment-per-launch-jurisdiction)) is not met.

## 5. Sources engineering used to frame the questions (unverified)

Engineering read secondary summaries only, on 2026-12-23, to make the questions concrete. None is a legal source and none was checked against the official text; counsel should rely on the primary instruments.

- Data protection: summaries of the Data Protection and Privacy Act, 2019 (in force 3 May 2019) and the Data Protection and Privacy Regulations, 2021 (12 March 2021), the Personal Data Protection Office, registration of data collectors, processors and controllers (summaries differ on the regulation number), and 2025 reports of PDPO decisions on registration and cross-border transfers by offshore companies (for example [DLA Piper, Data Protection Laws of the World: Uganda](https://www.dlapiperdataprotection.com/index.html?t=law&c=UG); [DLA Piper Privacy Matters, August 2025](https://privacymatters.dlapiper.com/2025/08/uganda-data-protection-regulator-clarifies-compliance-requirements-for-offshore-entities); [Cliffe Dekker Hofmeyr, August 2025](https://www.cliffedekkerhofmeyr.com/en/news/publications/2025/Sectors/Technology-Communications/technology-and-communications-alert-13-august-to-register-or-not-to-register-the-ugandan-personal-data-protection-offices-decision-on-the-registration-of-data-controllers)).
- Computer misuse: reports that the Constitutional Court annulled the Computer Misuse (Amendment) Act, 2022 in March 2026 (for example [Global Freedom of Expression, Alternative Digitalk Limited v Attorney General](https://globalfreedomofexpression.columbia.edu/cases/alternative-digitalk-limited-v-attorney-general/)); whether an appeal is pending is unknown to engineering.
- Electronic evidence: a law-firm note on the Computer Misuse Act, 2011, the Electronic Signatures Act, 2011 and the Electronic Transactions Act, 2011 ([KTA Advocates](https://www.ktaadvocates.com/wp-content/uploads/2020/10/ELECTRONIC-EVIDENCE-LEGAL-ALERT-KTA.pdf)).
- Platform access: independent network measurements of blocks on social platforms (for example [OONI, 2026 general election](https://explorer.ooni.org/findings/2026-uganda-blocked-social-media-following-2026-general-election); [Internet Society Pulse, January 2026](https://pulse.internetsociety.org/en/shutdowns/internet-services-blocked-in-uganda-january-2026/)).

Not looked up (engineering's recollection only, counsel to confirm): the Regulation of Interception of Communications Act, 2010; the Access to Information Act, 2005; the National Records and Archives Act, 2001; the Public Procurement and Disposal of Public Assets Act, 2003 and its amendments; the Evidence Act; the Anti-Terrorism Act, 2002; the Uganda Communications Act, 2013; the National Information Technology Authority, Uganda Act, 2009; the Persons with Disabilities Act, 2020; the Children Act; the electoral and political-organisation statutes; constitutional Articles 6, 27, 29 and 41 of the 1995 Constitution.

## 6. Change log

| Date | Change (file and section) | Counsel informed | Fresh review needed |
|---|---|---|---|
| 2026-12-23 | Folder first written (M18, after D-32); `ug.json` revision `ug-2026-12-23.1`; language packs in migration 0039 | — | — |
