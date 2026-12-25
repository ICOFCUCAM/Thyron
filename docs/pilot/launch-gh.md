# Ghana launch checklist

Every step from the owner's decision to launch in Ghana to go-live, each linked to the tool, record or gate that evidences it. Milestone M14 ([12 §2.1](../spec/12-roadmap.md)); Ghana is the **candidate** second launch country.

> **Launching in Ghana needs the owner's decision.** M14 lists "which countries next" as a decision to take first, and the owner has not yet made it. Until step 0 is recorded, this checklist is preparation only: nothing below is to be applied to production, and the national environment stays uncreated.
>
> Legal content is limited to pointing at the questions for Ghanaian counsel. Nothing here states that a requirement applies or is met.

Roles as in the [onboarding checklist](onboarding-checklist.md): **Owner** THYRON's owner; **SA**/**SA2** two THYRON super administrators; **CA** commercial administrator; **NA** Ghana's national administrator; **Counsel** counsel qualified in Ghana; **Eng** engineering lead; **On-call** platform on-call lead; **Int** integration lead. Times are UTC; Ghana (`Africa/Accra`) is UTC+0 all year.

## 0. Decision

- [ ] 0.1 Owner decides that Ghana is a launch country, recorded as a decision in [17](../spec/17-decisions-log.md) (M14 "decide first"). **Owner.**
- [ ] 0.2 Owner decides the backup location option for the shared cloud (B-2 to B-4 in [backup-locations.md §5](backup-locations.md#5-decisions-for-the-owner)), with counsel's answer to GH-2.4 if available. **Owner.** Evidence: the decision in 17; the chosen country file (`gh.json` or [`gh-backup-abroad.example.json`](../../tools/pilot/countries/gh-backup-abroad.example.json) adopted as `gh.json`).
- [x] 0.3 **Decided for every country on 2026-12-25 (D-48): per country; `dr-drill` is per jurisdiction in `gates.json`, so Ghana needs its own drill record.** Owner decides whether the disaster-recovery drill is evidenced per country (B-5). **Owner.** Evidence: [`tools/release-gates/gates.json`](../../tools/release-gates/gates.json) `dr-drill.per`, if changed.
- [ ] 0.4 Owner names the first Ghanaian pilot customer (11 §14.4), if any. **Owner.**

## 1. Legal review

- [ ] 1.1 Ghanaian counsel instructed with the pack: [01](../legal-review/01-system-and-data-inventory.md)–[05](../legal-review/05-open-decisions.md) and [jurisdictions/gh/](../legal-review/jurisdictions/gh/README.md). **Owner.**
- [ ] 1.2 Counsel answers [questions.md](../legal-review/jurisdictions/gh/questions.md) (GH-1.1 to GH-14.5) and X-01 to X-34 as they apply to Ghana; engineering answers factual follow-ups in writing in the folder. **Counsel, Eng.**
- [ ] 1.3 Country file updated from counsel's advice: draft rules completed, module availability (`service_availability`) and platform notes revised, a `campaign_finance` draft added if counsel says one is needed (GH-9.4), additional languages listed if required (GH-7.3). **NA, SA.** Evidence: a new `revision` of [`gh.json`](../../tools/pilot/countries/gh.json); `services/core-api/test/unit/pilot-provisioning.test.ts` still validates it.
- [ ] 1.4 Counsel signs the assessment; the sign-off record in [jurisdictions/gh/README.md §4](../legal-review/jurisdictions/gh/README.md#4-sign-off-record) is completed and the jurisdiction register ([legal-review README §5.1](../legal-review/README.md#51-jurisdiction-register)) updated. **Counsel, Eng.**
- [ ] 1.5 Release record `legal-compliance-assessment` for `GH` filled from [the blank record](../../tools/release-gates/templates/gh/records/legal-compliance-assessment.GH.json), approver role `legal_counsel`, signed assessment attached with its SHA-256. **Counsel, Eng.** Evidence: **gate G-06** for `GH`.

## 2. Infrastructure

- [ ] 2.1 Ghana shared-cloud stack written under `infra/terraform/environments/` (none exists today; the prod stack is US only) with Ghana's allowed data, processing, backup, access and AI locations from the chosen country file. **Eng.** Evidence: the deployment contract's plan-time checks ([`modules/deployment-contract`](../../infra/terraform/modules/deployment-contract/main.tf)) and `python3 -I infra/tools/check_policies.py` (suite `infra-policies`, gate G-03).
- [ ] 2.2 AI processing region confirmed: the provider processes in an allowed AI region for Ghana, or AI modules stay off, or the in-country model pack is used ([jurisdictions/gh/README.md §1](../legal-review/jurisdictions/gh/README.md#1-national-environment-facts)). **Eng.** Evidence: `AI_PROVIDER_REGION` in the deployment's configuration; database refusals `ai.region_not_allowed`, `ai.region_not_registered`.
- [ ] 2.3 Platform deployment `af-shared-1` built and moved to `active` once its checks pass (onboarding A9). **Eng.**
- [ ] 2.4 Backups and restore proven for that deployment: sample restore passed (`database/tests/restore_check.sh`, suite `restore-check`) and the disaster-recovery drill run. **Eng, On-call.** Evidence: **gate G-08** (and per country if decided in 0.3).

## 3. Monitoring and operations

- [ ] 3.1 Confirmed for this release: monitoring needs no country-specific change for Ghana. One rule set for every country; series carry `deployment_id`, `region` and `national_environment` (here `GH`); alerts are grouped per deployment and national environment; times are UTC and no route is muted by time of day ([`infra/monitoring/README.md`](../../infra/monitoring/README.md); [`alertmanager.yaml`](../../infra/monitoring/alertmanager/alertmanager.yaml)). The runbooks assume no country, region or time zone ([docs/runbooks/README.md](../runbooks/README.md)); none names a US region or US time (checked 2026-12-22). **Eng.** Evidence: suite `monitoring-config` (`check_monitoring.py`, rule M6 keeps `national_environment` in every aggregation).
- [ ] 3.2 Residency monitoring sees the registered locations of `af-shared-1`, including the backup region if option B (`thyron_deployment_registered_location_info`; alert `ThyronResidencyDataLocation`). **Eng.**
- [ ] 3.3 Compliance duty covers Ghana: 23 §4 gives it "business hours"; the rota states which hours cover Ghana (UTC+0). **Owner, Eng.**
- [ ] 3.4 Alerts loaded, a test page acknowledged through each receiver, SLO dashboards for `af-shared-1`; release record `monitoring-operational` for `GH` filled from [the blank record](../../tools/release-gates/templates/gh/records/monitoring-operational.GH.json). **On-call.** Evidence: **gate G-10** for `GH`.

## 4. Platforms

- [ ] 4.1 For each platform offered in Ghana (Facebook, Instagram, X, LinkedIn, YouTube; TikTok unavailable in `gh.json`), app review, scopes and terms verified for Ghana (GH-14.3, X-12). **Int.**
- [ ] 4.2 Each verified platform set to `verified_available` in the national environment by the person who checked it (onboarding A8). **Int, NA.**
- [ ] 4.3 Release records `platform-permissions` for each platform in `GH` filled from [the blank records](../../tools/release-gates/templates/gh/records/). **Int.** Evidence: **gate G-04** for each platform in `GH`.

## 5. National environment

- [ ] 5.1 Database at the release's migration level, including [`0029`](../../database/migrations/0029_language_packs_ghana.sql) (the `en-GH` pack); `database/tests/24_language_packs_gh.sql` passes. **Eng.** Evidence: suite `database` (gates G-01, G-02, G-05, G-09, G-11).
- [ ] 5.2 `node tools/pilot/provision.ts --national-config tools/pilot/countries/gh.json --pilot <pilot> --dry-run` lists the changes and no refusal (residency checked by `residencyProblem`). **SA.**
- [ ] 5.3 Applied: country registered, platform deployment planned, environment created (`pending_validation`), jurisdictions, draft rules, availability (onboarding A3). **SA.** Evidence: configuration version 1 and later in `national.configuration_versions`.
- [ ] 5.4 Profiles approved by a second super administrator who did not write them, naming counsel: `data_protection` (activation gate, `national.no_approved_profile`) and `intelligence_law` before any module needing legal authorisation (`national.legal_basis_required`) (onboarding A5, A6). **SA2.**
- [ ] 5.5 **Before activation:** the environment's regions and transfer setting match the backup decision (0.2), because they are fixed once active (`national.residency_fixed`). **SA, Owner.**
- [ ] 5.6 Environment activated on the next tool run (`activate_when_approved`; onboarding A7). **SA.**

## 6. Release

- [ ] 6.1 Release scope for the release targeting Ghana (with the United States, as in [`scope.example.json`](../../tools/release-gates/templates/scope.example.json)) placed at `release-evidence/<release>/scope.json`, platforms per country from the country files. **Eng.**
- [ ] 6.2 `python3 -I tools/release-gates/release_gates.py --release <version> --scope release-evidence/<version>/scope.json --run all` reports **ready**: every gate passed for `US` and `GH`, none with missing evidence. Release-wide evidence (G-01 architecture review, G-03 security assessment, G-07 load test, G-08 disaster recovery) is shared with the other launch jurisdictions. **Eng.** Evidence: `report/release-readiness.json` and `.md`; **gate G-12**.
- [ ] 6.3 Report and evidence in the signed release bundle; `bundle verify` passes ([`packages/release-tools`](../../packages/release-tools/README.md)). **Eng.**

## 7. Pilot customer and go-live

- [ ] 7.1 Pilot definition written from [`pilots/gh-example.json`](../../tools/pilot/pilots/gh-example.json), with the deployment's backup locations and, if option B, its `transfer_mechanism` as counsel advised. **CA.** Evidence: `validatePilot` (tool and unit test).
- [ ] 7.2 Onboarding sections B and C of the [onboarding checklist](onboarding-checklist.md), with the [agreement checklist](agreement-checklist.md) reviewed by Ghanaian counsel (GH-14.1, GH-14.2); contract in `GHS`. **CA, Owner (customer).** Evidence: the tool's run ends `complete`, and a second run reports nothing to change.
- [ ] 7.3 Deployment registration accepted by the database (no `commercial.residency_violation` or `commercial.transfer_mechanism_required`). **CA.** Evidence: `/deployment-registrations/{id}/changes`.
- [ ] 7.4 Launch day for the Ghana deployment per the [launch-day checklist](../runbooks/launch-day-checklist.md), including the smoke test in the Ghana national environment with a pilot or test tenant. **Eng, product owner (go/no-go).**
- [ ] 7.5 Pilot go/no-go ([pilot plan §8](README.md)). **Owner.**

## Status on 2026-12-22

| Area | State |
|---|---|
| Owner's decision (0) | Not taken |
| Legal pack (1) | Questions written; counsel not instructed; G-06 for `GH` missing evidence |
| Infrastructure (2) | No Ghana stack; backup location undecided; AI region unconfirmed |
| Monitoring (3) | No country-specific change needed; G-10 for `GH` missing evidence (no component emits metrics yet) |
| Platforms (4) | All unverified; G-04 for `GH` missing evidence |
| Environment (5) | Not created; `en-GH` pack added (migration 0029) |
| Release (6) | Runner reports `GH` gates as missing evidence (`test_release_gates.py`) |
