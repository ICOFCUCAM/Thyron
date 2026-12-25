# Uganda launch checklist

Every step from the owner's choice of Uganda to go-live, each linked to the tool, record or gate that evidences it. Milestone M18 ([12 §2.4](../spec/12-roadmap.md)); the owner chose Uganda as the **first launch country** on 2026-12-23, with a pilot customer there who is not yet named ([17 D-32](../spec/17-decisions-log.md)). THYRON remains a global platform: Uganda is configured from its own file, like any other country, and is never a default.

> Legal content is limited to pointing at the questions for Ugandan counsel. Nothing here states that a requirement applies or is met. Nothing below is applied to production until the steps before it are ticked; the national environment stays uncreated until step 5.

Roles as in the [onboarding checklist](onboarding-checklist.md): **Owner** THYRON's owner; **SA**/**SA2** two THYRON super administrators; **CA** commercial administrator; **NA** Uganda's national administrator; **Counsel** an advocate qualified in Uganda; **Eng** engineering lead; **On-call** platform on-call lead; **Int** integration lead. Times are UTC; Uganda (`Africa/Kampala`) is UTC+3 all year.

## 0. Decisions

- [x] 0.1 Owner decides that Uganda is the first launch country, recorded in [17 D-32](../spec/17-decisions-log.md) (2026-12-23). **Owner.**
Options and recommendations for 0.2 to 0.6: [uganda-owner-decisions.md](uganda-owner-decisions.md); all five approved by the owner on 2026-12-25 ([17 D-48](../spec/17-decisions-log.md)).

- [ ] 0.2 **Decided provisionally (D-48): data and processing at Contabo in Germany (`contabo-de-1`); final when counsel answers UG-2.4 to UG-2.6 and UG-8.2.** The cloud provider is decided: Contabo ([17 D-37](../spec/17-decisions-log.md), 2026-12-23, correcting D-32). Open: the owner chooses Contabo's locations for Uganda's data, processing and backups. Check them against Contabo's published locations, which may have none in Uganda; a location abroad needs counsel's answers to UG-2.4 to UG-2.6 and a transfer mechanism (7.1). Then engineering replaces the placeholder `ug-incountry-1` in [`ug.json`](../../tools/pilot/countries/ug.json) and [`pilots/ug-example.json`](../../tools/pilot/pilots/ug-example.json) with the real data, processing and AI locations, informed by counsel's answers to UG-2.4 to UG-2.6 and UG-8.2 if available. **Owner, Eng.** Evidence: a new `revision` of `ug.json`; `pilot-provisioning.test.ts` still validates it.
- [x] 0.3 **Decided (D-48): Hetzner in Helsinki (`hetzner-fi-hel1`), a second provider in another country, with the transfer mechanism counsel advises; set in `ug.json` revision `ug-2026-12-25.1`.** Owner decides the backup location (the options of [backup-locations.md §5](backup-locations.md#5-decisions-for-the-owner), written for Ghana, apply to any country without a second in-country location). **Owner.** Evidence: the decision in 17; `configuration.residency.backup_region` set in `ug.json`.
- [x] 0.4 **Decided (D-48): per country; `dr-drill` is per jurisdiction in `gates.json`, with a blank Uganda record.** Owner decides whether the disaster-recovery drill is evidenced per country (B-5). **Owner.** Evidence: `dr-drill.per` in [`gates.json`](../../tools/release-gates/gates.json), if changed.
- [ ] 0.5 **Category decided (D-48): a public institution or regulator, not a ministry; the owner still names the customer.** Owner names the Ugandan pilot customer (11 §14.4) and its category; the [pilot plan for Uganda](pilot-plan-ug.md) is filled in. **Owner.**
- [x] 0.6 **Decided (D-48): not required before the first pilot unless counsel (UG-7.3) or the customer requires it; the translation is commissioned now.** Owner decides whether Swahili must have a complete interface before the pilot (UG-7.3), and commissions the translation if so. **Owner.** Evidence: `sw` pack marked `available` by a super administrator once complete.

## 1. Legal review

- [ ] 1.1 Ugandan counsel instructed with the pack: [01](../legal-review/01-system-and-data-inventory.md)–[05](../legal-review/05-open-decisions.md) and [jurisdictions/ug/](../legal-review/jurisdictions/ug/README.md). **Owner.**
- [ ] 1.2 Counsel answers [questions.md](../legal-review/jurisdictions/ug/questions.md) (UG-1.1 to UG-15.3) and X-01 to X-34 as they apply to Uganda; engineering answers factual follow-ups in writing in the folder. **Counsel, Eng.**
- [ ] 1.3 PDPO registration made where counsel says it is needed (UG-2.3), for THYRON and, with the customer, for the pilot. **Owner, Counsel.** Evidence: registration reference in the sign-off record's conditions.
- [ ] 1.4 Country file updated from counsel's advice: draft rules completed, `cross_border_transfers` and regions confirmed (UG-2.6), module availability (`service_availability`) and platform notes revised (UG-15), additional languages listed if required (UG-7.3). **NA, SA.** Evidence: a new `revision` of [`ug.json`](../../tools/pilot/countries/ug.json).
- [ ] 1.5 Counsel signs the assessment; the sign-off record in [jurisdictions/ug/README.md §4](../legal-review/jurisdictions/ug/README.md#4-sign-off-record) is completed and the jurisdiction register ([legal-review README §5.1](../legal-review/README.md#51-jurisdiction-register)) updated. **Counsel, Eng.**
- [ ] 1.6 Release record `legal-compliance-assessment` for `UG` filled from [the blank record](../../tools/release-gates/templates/ug/records/legal-compliance-assessment.UG.json), approver role `legal_counsel`, signed assessment attached with its SHA-256. **Counsel, Eng.** Evidence: **gate G-06** for `UG`.

## 2. Infrastructure

- [ ] 2.1 Uganda's staging and production set up on the Contabo stacks ([`environments/contabo`](../../infra/terraform/environments/contabo/README.md), M19; country-neutral, placeholders only) with Uganda's allowed data, processing, backup, access and AI locations from the confirmed country file. **Eng.** Evidence: the deployment contract's plan-time checks ([`modules/deployment-contract`](../../infra/terraform/modules/deployment-contract/main.tf)) and `python3 -I infra/tools/check_policies.py` (gate G-03).
- [ ] 2.2 AI processing location confirmed: the provider processes in an allowed AI location for Uganda, or AI modules stay off, or the in-country model pack is used (UG-13.3). **Eng.** Evidence: the deployment's AI region configuration; refusals `ai.region_not_allowed`, `ai.region_not_registered` otherwise.
- [ ] 2.3 Platform deployment `ug-shared-1` (or its renamed code) built and moved to `active` once its checks pass (onboarding A9). **Eng.**
- [ ] 2.4 Backups and restore proven for that deployment: sample restore passed (`database/tests/restore_check.sh`) and the disaster-recovery drill run, restoring from the Hetzner copy (`deployments/hetzner_backup_target`, [modules/hetzner](../../infra/terraform/modules/hetzner/README.md), built 2026-12-25, not yet applied). **Eng, On-call.** Evidence: **gate G-08**, Uganda's own record (`dr-drill` per country since D-48: `tools/release-gates/templates/ug/records/dr-drill.UG.json`).
- [ ] 2.5 Every web image of the deployment signs in through Keycloak with `THYRON_OIDC_SCOPES=profile email`, without `offline_access`: asking Keycloak for it signs the person out at every reload ([guide-keycloak.md](../identity/guide-keycloak.md); found by the XT rehearsal on 2026-12-24). **Eng.** Evidence: each application's `/config.json` lists the scopes; a reload keeps the person signed in.

## 3. Monitoring and operations

- [ ] 3.1 Confirmed for this release: monitoring needs no country-specific change for Uganda. One rule set for every country; series carry `deployment_id`, `region` and `national_environment` (here `UG`); times are UTC and no route is muted by time of day ([`infra/monitoring/README.md`](../../infra/monitoring/README.md)). **Eng.** Evidence: suite `monitoring-config` (`check_monitoring.py`).
- [ ] 3.2 Residency monitoring sees the registered locations of `ug-shared-1`, including any backup abroad (`thyron_deployment_registered_location_info`; alert `ThyronResidencyDataLocation`). **Eng.**
- [ ] 3.3 Compliance duty and support hours cover Uganda (UTC+3; business hours 06:00–14:00 UTC if the customer works 09:00–17:00 local time, to be agreed in the pilot agreement). **Owner, Eng.**
- [ ] 3.4 Alerts loaded, a test page acknowledged through each receiver, SLO dashboards for `ug-shared-1`; release record `monitoring-operational` for `UG` filled from [the blank record](../../tools/release-gates/templates/ug/records/monitoring-operational.UG.json). **On-call.** Evidence: **gate G-10** for `UG`.

## 4. Platforms

- [ ] 4.1 For each platform offered in Uganda (Instagram, X, LinkedIn, TikTok, YouTube; Facebook `unavailable` in `ug.json`), reachability on Ugandan networks, app review, scopes and terms verified for Uganda (UG-14.3, UG-15.1, X-12). **Int.**
- [ ] 4.2 Each verified platform set to `verified_available` in the national environment by the person who checked it (onboarding A8). **Int, NA.**
- [ ] 4.3 Release records `platform-permissions` for each platform in `UG` filled from [the blank records](../../tools/release-gates/templates/ug/records/). **Int.** Evidence: **gate G-04** for each platform in `UG`.
- [ ] 4.4 If Facebook is later verified as reachable and lawful to use, `ug.json` is changed first, then its record is added. **Int, NA.**

## 5. National environment

- [ ] 5.1 Database at the release's migration level, including [`0039`](../../database/migrations/0039_language_packs_uganda.sql) (the `en-UG` pack); `database/tests/39_language_packs_ug.sql` passes. **Eng.** Evidence: suite `database`.
- [ ] 5.2 `node tools/pilot/provision.ts --national-config tools/pilot/countries/ug.json --pilot <pilot> --dry-run` lists the changes and no refusal. **SA.**
- [ ] 5.3 Applied: country registered, platform deployment planned, environment created (`pending_validation`), jurisdictions, draft rules, availability (onboarding A3). **SA.** Evidence: configuration version 1 and later in `national.configuration_versions`.
- [ ] 5.4 Profiles approved by a second super administrator who did not write them, naming counsel: `data_protection` (activation gate) and `intelligence_law` before any module needing legal authorisation (onboarding A5, A6). **SA2.**
- [ ] 5.5 **Before activation:** the environment's regions and transfer setting match decisions 0.2 and 0.3, because they are fixed once active (`national.residency_fixed`). **SA, Owner.**
- [ ] 5.6 Environment activated on the next tool run (`activate_when_approved`; onboarding A7). **SA.**

## 6. Release

- [x] 6.0 The launch rehearsal in the invented country XT passed its gate on the test site ([rehearsal-country.md §3](rehearsal-country.md#3-the-gate)) before Uganda's staging starts. **Eng.** On 2026-12-24 the automated items passed: 47 passed, 0 failed, 4 skipped for the reasons the gate allows ([results](rehearsal-results/2026-12-24-R2612242014-c439b7.md)). All eleven manual items pass: ten on 2026-12-24 and CFG-07 on 2026-12-25, after the time-zone gap G-1 it found was closed ([rehearsal-country.md §4](rehearsal-country.md#4-what-the-rehearsals-found)). The gate is met; the owner signed XT off on 2026-12-25 (D-47), so Uganda's staging may start. Evidence: `docs/pilot/rehearsal-results/<date>.md` and the manual items' evidence.
- [ ] 6.1 Release scope placed at `release-evidence/<release>/scope.json`, from [`scope-ug.example.json`](../../tools/release-gates/templates/scope-ug.example.json) (Uganda alone) or with further countries, platforms per country from the country files. **Eng.**
- [ ] 6.2 `python3 -I tools/release-gates/release_gates.py --release <version> --scope release-evidence/<version>/scope.json --run all` reports **ready**: every gate passed for `UG`, none with missing evidence. Release-wide evidence (G-01, G-03 including the external penetration test, G-07, G-08) is shared with any other launch jurisdiction. **Eng.** Evidence: `report/release-readiness.json` and `.md`; **gate G-12**.
- [ ] 6.3 Report and evidence in the signed release bundle; `bundle verify` passes ([`packages/release-tools`](../../packages/release-tools/README.md)). **Eng.**

## 7. Pilot customer and go-live

- [ ] 7.1 Pilot definition written from [`pilots/ug-example.json`](../../tools/pilot/pilots/ug-example.json) for the named customer, with the deployment's confirmed locations and, if a location is abroad, its `transfer_mechanism` as counsel advised. **CA.** Evidence: `validatePilot` (tool and unit test).
- [ ] 7.2 Onboarding sections B and C of the [onboarding checklist](onboarding-checklist.md), with the [agreement checklist](agreement-checklist.md) reviewed by Ugandan counsel (UG-14.1, UG-14.2, UG-14.4); contract in `UGX`. **CA, Owner (customer).** Evidence: the tool's run ends `complete`, and a second run reports nothing to change.
- [ ] 7.3 Deployment registration accepted by the database (no `commercial.residency_violation` or `commercial.transfer_mechanism_required`). **CA.**
- [ ] 7.4 Launch day per the [launch-day checklist](../runbooks/launch-day-checklist.md), including the smoke test in the Uganda national environment with the pilot or a test tenant. **Eng, product owner (go/no-go).**
- [ ] 7.5 Pilot go/no-go ([pilot plan for Uganda §8](pilot-plan-ug.md#8-gono-go)). **Owner.**

## Status on 2026-12-24

| Area | State |
|---|---|
| Decisions (0) | Uganda chosen (D-32); Contabo chosen as cloud provider (D-37); its locations for Uganda, the backup location and the pilot customer open |
| Legal pack (1) | Questions written ([jurisdictions/ug/](../legal-review/jurisdictions/ug/README.md)); counsel not instructed; G-06 for `UG` missing evidence |
| Infrastructure (2) | Contabo stacks written (M19), not yet set up for Uganda; data location is a placeholder; AI location unconfirmed; the Keycloak scope setting (2.5) is known |
| Monitoring (3) | No country-specific change needed; G-10 for `UG` missing evidence |
| Platforms (4) | Facebook unavailable; others unverified; G-04 for `UG` missing evidence |
| Environment (5) | Not created; `en-UG` pack added (migration 0039); `ug.json` provisioned end to end in the integration test (`us-pilot.test.ts`) |
| Release (6) | XT rehearsal: automated items passed on 2026-12-24; all 11 manual items pass (G-1 closed 2026-12-25); signed off by the owner on 2026-12-25 (D-47, 6.0); runner reports `UG` gates as missing evidence (`test_release_gates.py`) |
