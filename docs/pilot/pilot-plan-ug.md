# Pilot plan for Uganda (template)

To be completed for the first Ugandan pilot customer, who is not yet named ([17 D-32](../spec/17-decisions-log.md)). This plan applies the [institutional pilot plan](README.md), which holds for every country, to Uganda: each section below gives only what is particular to Uganda and leaves blanks (`____`) for what is agreed with the customer. Nothing here is a default for any other country.

> Legal points are questions for Ugandan counsel ([jurisdictions/ug/questions.md](../legal-review/jurisdictions/ug/questions.md)); none is answered here. Fill this template only with what has been agreed and, where it has legal weight, reviewed by counsel.

| Item | Entry |
|---|---|
| Pilot customer (legal name) | ____ (not yet named, D-32) |
| Customer category (`tenant_type`) | ____ (decided, D-48: a public institution or regulator, not a ministry, for the first pilot; political organisations have enhanced vetting, D-13) |
| Edition | ____ (11 §2) |
| Customer's sponsor and contact | ____ |
| THYRON pilot lead and technical contact | ____ |
| Country file and revision | [`tools/pilot/countries/ug.json`](../../tools/pilot/countries/ug.json), revision ____ |
| Pilot definition | `tools/pilot/pilots/<customer>.json`, from [`ug-example.json`](../../tools/pilot/pilots/ug-example.json) (not committed with the customer's real names) |
| Launch checklist | [launch-ug.md](launch-ug.md) |

## 1. Objectives

As in the [pilot plan §1](README.md#1-objectives). Customer-specific objectives agreed: ____.

## 2. Scope

| Item | Uganda | Agreed for this pilot |
|---|---|---|
| Use cases | Two or three, one workspace each; the example has official communications and an incident exercise | ____ |
| Modules | Only those `ug.json` makes available: platform administration, communications operations, analytics, governance, incident; integration restricted. All intelligence modules, evidence and the own-mention add-on are **unavailable** until counsel has reviewed their profiles | ____ |
| Users | A small named group (owner, operator, compliance officer, evaluator as `auditor`, a lead per use case); licence term `institutional_users` | ____ |
| Connected accounts | Only on platforms verified for Uganda; Facebook is `unavailable` in `ug.json` (reported blocked since January 2021; UG-15.1); the others `unverified` until checked (launch-ug §4) | ____ |
| Languages | Interface in English (Uganda), `en-UG`. Swahili, the other official language, is listed but has no interface text yet; Luganda, Runyankore, Lusoga, Ateso and Acholi packs are beta with no text (migration 0039). Publications may be written in any language by the customer's staff | Swahili interface needed before start? ____ (owner decision, launch-ug 0.6) |
| Deployment | Vendor-operated, shared cloud, platform deployment `ug-shared-1`: data and processing at Contabo in Germany (`contabo-de-1`), provisional until counsel answers; backups at Hetzner in Helsinki (`hetzner-fi-hel1`) with the transfer mechanism counsel advises (D-48) | Transfer mechanism: ____ |
| Jurisdictions | `UG`, and sub-national ones the use cases need (Kampala `UG-102` and regions are in the file) | ____ |

## 3. Duration

As in the [pilot plan §3](README.md#3-duration): a 12-month subscription licence under a pilot contract for the operating period, terminated at the end unless the pilot converts. Dates: kick-off ____; onboarding complete ____; mid-point review ____; final evaluation ____; decision ____. Uganda observes public holidays that the schedule should avoid (to list with the customer).

## 4. Success criteria and metrics

Metrics M-1 to M-11 of the [pilot plan §4](README.md#4-success-criteria-and-metrics), measured from the platform's own data. Targets agreed with the customer:

| # | Metric | Target agreed |
|---|---|---|
| M-1 | Content items drafted, reviewed and approved per use case | ____ |
| M-2 | Time from review requested to decision (working hours in `Africa/Kampala`) | ____ |
| M-3 | Items published with approval and disclosure; publishing failures | 0 without approval (enforced); failures below ____ |
| M-4 | Corrections and withdrawals | Recorded with reasons |
| M-5 | Incident exercise acknowledged within target | ____ |
| M-6 | Active users | All named users active by ____ |
| M-7 | Access refused by the platform's rules | Reviewed with the customer |
| M-8 | Audit chain integrity | Verified at mid-point and end |
| M-9 | Residency and availability held | No location outside Uganda's configured locations without a recorded mechanism; no module outside national availability |
| M-10 | Exit export delivered and verified | Within 30 days of the request |
| M-11 | Support within targets | ____ |

## 5. Exit or conversion

As in the [pilot plan §5](README.md#5-exit-or-conversion). Conversion to a contract with a Ugandan public body follows its procurement rules (UG-14.1, UG-14.2); the pilot implies no commitment to procure. Contract currency `UGX` (migration 0027).

## 6. Support model

As in the [pilot plan §6](README.md#6-support-model). Business hours of the customer in `Africa/Kampala` (UTC+3): ____ local, that is ____ UTC. SEV1 and SEV2 handled at any hour. THYRON access to the customer's environment only just in time, granted by the customer and logged.

## 7. Data handling and exit export

As in the [pilot plan §7](README.md#7-data-handling-and-exit-export). For Uganda in particular:

- Data stays in the location confirmed for Uganda; any backup or support access abroad needs counsel's answer to UG-2.4 and UG-2.5 and, with `with_safeguards`, a documented transfer mechanism on the registration.
- PDPO registration for THYRON and the customer as counsel advises (UG-2.3), before personal data is processed.
- No monitoring of people or public sources in the pilot: the intelligence modules are unavailable in `ug.json`.

## 8. Go/no-go

The conditions G-1 to G-7 of the [pilot plan §8](README.md#8-gono-go), evidenced for `UG`:

| # | Condition | Evidence for Uganda | Done |
|---|---|---|---|
| G-1 | Release gates passed for the release the pilot runs on | `release_gates.py` with the Uganda scope reports ready | ☐ |
| G-2 | Uganda's legal compliance assessment completed by Ugandan counsel | Sign-off record in [jurisdictions/ug/README.md §4](../legal-review/jurisdictions/ug/README.md#4-sign-off-record); release record `legal-compliance-assessment.UG`; `data_protection` profile approved naming counsel; environment `active` | ☐ |
| G-3 | Platform availability verified for each platform the pilot connects | `verified_available` in the Uganda environment; release records `platform-permissions.<platform>.UG` | ☐ |
| G-4 | Pilot agreement signed under the right approval authority | Contract `signed` with `approved_by`, in `UGX` | ☐ |
| G-5 | Customer vetted | Tenant vetting fields | ☐ |
| G-6 | Onboarding checklist complete | [Onboarding checklist](onboarding-checklist.md) | ☐ |
| G-7 | Provisioning run complete with nothing left to change | The tool reports `complete`; a second run changes nothing | ☐ |

Decision: ____ (go / no-go), by ____ (owner), on ____.
