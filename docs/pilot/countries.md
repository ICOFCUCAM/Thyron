# Country annex

Each country has its own national configuration file in [`tools/pilot/countries/`](../../tools/pilot/countries/). The pilot plan, checklists and tool are the same everywhere; only these files differ. To add a country, copy [`TEMPLATE.json`](../../tools/pilot/countries/TEMPLATE.json), which explains every field.

> Nothing in this annex or in the country files is a legal assessment. The rules are drafts with the requirement area and questions for counsel; each is marked `counsel_review_required`. Where a choice below has legal weight (residency, transfers, module availability), it is a working assumption **for counsel to confirm**.

The first launch country is chosen by the owner: currently **Uganda** ([17 D-32](../spec/17-decisions-log.md)). No country is a default; each is one file among the others.

## The examples side by side

| Setting | United States (first market planned before D-32) | Ghana (second worked example) | Uganda (first launch country, D-32) |
|---|---|---|---|
| File | [`us.json`](../../tools/pilot/countries/us.json) | [`gh.json`](../../tools/pilot/countries/gh.json) | [`ug.json`](../../tools/pilot/countries/ug.json) |
| Languages | `en-US` default; `en`, `es` | `en-GH` default (migration 0029); beta packs for Akan, Ewe, Ga and Dagbani available to list | `en-UG` default (migration 0039); `sw` (Swahili, beta) listed; beta packs for Luganda, Runyankore, Lusoga, Ateso and Acholi available to list |
| Time zones | Seven, Eastern to Hawaii | `Africa/Accra` | `Africa/Kampala` |
| Currency (contracts are recorded in it) | USD | GHS | UGX |
| Data region | `us-east-1` | `af-south-1` | `contabo-de-1`, Contabo in Germany, provisional until counsel answers (D-48); neither Contabo nor Hetzner has a location in Uganda |
| Processing and AI regions | `us-east-1`, `us-west-2` | `af-south-1` | `contabo-de-1`; AI regions empty, so AI is off until its location is chosen (launch-ug 2.2) |
| Backups | `us-west-2` (second US region) | `af-south-1` in the example, which Terraform refuses for a vendor-operated deployment; the options are in [backup-locations.md](backup-locations.md), with a prepared variant [`gh-backup-abroad.example.json`](../../tools/pilot/countries/gh-backup-abroad.example.json) | `hetzner-fi-hel1`, Hetzner in Helsinki: a second provider in another country, outside the regions, so every registration records a transfer mechanism (D-48) |
| Cross-border transfers | Prohibited: any other location is refused (`commercial.residency_violation`) | With safeguards: any other location needs a documented transfer mechanism (`commercial.transfer_mechanism_required`) | With safeguards (working assumption for counsel, UG-2.6) |
| Security | 60-minute sessions, phishing-resistant MFA | 30-minute sessions, IP allow-list required | 30-minute sessions, IP allow-list and phishing-resistant MFA required |
| Customer-managed keys | By edition (sovereign), not country-wide | By edition, not country-wide | By edition, not country-wide |
| Jurisdictions | Federal, six states and the District of Columbia (representative, not exhaustive) | National and four regions (representative) | National, four regions and Kampala (representative) |
| Draft rules | 19 profiles (federal areas of 09 §3, state privacy, records, election) | 10 profiles | 11 profiles (all ten types for `UG`, records for Kampala) |
| Platform availability | All six platforms `unverified`, with what to verify | Five `unverified`, TikTok `unavailable` in the example | Facebook `unavailable` (reported blocked since 2021); five `unverified` |
| Modules available | Communications, analytics, governance, incident, integration, administration | Communications, analytics, governance, incident, administration | Communications, analytics, governance, incident, administration |
| Modules restricted | Media monitoring, public-source intelligence, threat detection, evidence (public sources, lawful basis, counsel review); own-mention add-on (political organisations, D-14) | Integration (reviewed integrations only) | Integration (reviewed integrations only) |
| Modules unavailable | Crime intelligence (needs an approved intelligence-law profile) | All intelligence modules, evidence, the own-mention add-on | All intelligence modules, evidence, the own-mention add-on |
| Platform deployment | `us-shared-1`, shared cloud, `us-east-1` | `af-shared-1`, shared cloud, `af-south-1` | `ug-shared-1`, shared cloud, `contabo-de-1` |

The integration test `services/core-api/test/integration/us-pilot.test.ts` provisions a pilot in all three countries in one run and checks that each follows its own file and that they stay apart.

## United States: the first market planned before D-32

- 09 §3 requires a formal legal and compliance workstream and review by qualified US counsel before activation; 13 §9 has the gate "US legal compliance assessment completed". The legal review pack (`docs/legal-review/`) is prepared separately.
- Residency follows ADR-0035's reference implementation: data in `us-east-1`, backups in `us-west-2`.
- Open for counsel: every draft profile; whether the restricted modules can be offered to each customer category; election-period controls.
- Open for the owner: R-03 (whether any self-service plan survives; institutional pricing of 11 §5 governs a pilot); O-15 (module permissions per customer category other than political organisations); O-16 (price of the own-mention add-on); O-10 (the first pilot customer).

## Ghana: the second worked example, and the candidate second launch country (M14)

- Shows that nothing in the tool or the platform is US-specific: an English-speaking country whose language is configured on its own, another currency, one time zone, hosting in an African region and transfers allowed only with safeguards.
- Open for counsel: every draft profile; whether hosting outside Ghana and any backup elsewhere are allowed, and with which safeguards; which modules may ever be offered.
- Open for the owner, with counsel: the backup location (23 §7; ADR-0035 requires a vendor-operated deployment to keep a backup outside its data locations), set out in [backup-locations.md](backup-locations.md).
- M14 prepares Ghana as the candidate second launch country: the legal pack ([`docs/legal-review/jurisdictions/gh/`](../legal-review/jurisdictions/gh/README.md)), blank release records ([`tools/release-gates/templates/gh/`](../../tools/release-gates/templates/gh/README.md)) and the [launch checklist](launch-gh.md). **Launching in Ghana needs the owner's decision**, which has not been made (12 §2.1, M14 "decide first").

## Uganda: the first launch country (D-32, M18)

- Chosen by the owner on 2026-12-23, with a pilot customer not yet named. Uganda is one country file among the others; nothing in the tool, the gates or the platform defaults to it.
- Prepared in M18: the country file and an example pilot, the language packs (migration 0039), the legal pack ([`docs/legal-review/jurisdictions/ug/`](../legal-review/jurisdictions/ug/README.md)), blank release records ([`tools/release-gates/templates/ug/`](../../tools/release-gates/templates/ug/README.md)) and a scope example, the [launch checklist](launch-ug.md) and a [pilot plan template](pilot-plan-ug.md).
- Open for the owner: the cloud provider and its locations (the data region is a placeholder), the backup location, the pilot customer, whether a Swahili interface is needed before the pilot.
- Open for counsel: every draft profile; data localisation and transfers (UG-2.4 to UG-2.6); PDPO registration; which modules may ever be offered; publishing to platforms whose access is restricted in Uganda (UG-15).
