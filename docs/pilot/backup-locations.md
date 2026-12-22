# Backup locations for a country without its own cloud region: Ghana

Prepared for milestone M14, in which Ghana is the **candidate** second launch country. **Launching in Ghana needs the owner's decision** ([12 §2.1](../spec/12-roadmap.md), M14 "decide first"), and so does the choice below. This document lays out the options factually: what each means in the platform, which checks pass or refuse it (with their codes), and what counsel and the owner must answer. It contains no legal conclusions; the legal questions are in the [Ghana legal pack](../legal-review/jurisdictions/gh/questions.md).

## 1. The problem

| Fact | Source |
|---|---|
| Ghana's national configuration stores and processes data in `af-south-1`, which is not in Ghana; THYRON's reference infrastructure is AWS, which engineering understands to have no region in Ghana | [`tools/pilot/countries/gh.json`](../../tools/pilot/countries/gh.json) `environment`, `configuration.residency`; [ADR-0035 decision 1](../spec/adr/0035-hybrid-infrastructure-and-sovereign-delivery.md) |
| The backup location is open: `configuration.residency.backup_region` is `null`, and the example pilot keeps its backups in the data region (`backup_locations: ["af-south-1"]`) | `gh.json`; [`tools/pilot/pilots/gh-example.json`](../../tools/pilot/pilots/gh-example.json) |
| Database backups are "copied to a second region (shared cloud)" | [23 §7](../spec/23-operations.md) |
| **Terraform refuses a vendor-operated deployment that keeps no backup outside its data locations** (shared cloud and dedicated cloud are vendor-operated) | [ADR-0035 decision 1](../spec/adr/0035-hybrid-infrastructure-and-sovereign-delivery.md); [`infra/terraform/modules/deployment-contract/main.tf`](../../infra/terraform/modules/deployment-contract/main.tf) |
| The AWS database and object-storage modules also require the backup or replica region to differ from the primary region and to be an allowed backup location | [`modules/aws/postgres/main.tf`](../../infra/terraform/modules/aws/postgres/main.tf); [`modules/aws/object-storage/main.tf`](../../infra/terraform/modules/aws/object-storage/main.tf) |
| The database checks every registered storage, processing and **backup** location against the environment's `data_region` and `processing_regions`. A location outside them is refused where transfers are `prohibited` (`commercial.residency_violation`) and needs a `transfer_mechanism` on the registration where they are `with_safeguards` (`commercial.transfer_mechanism_required`). Ghana is `with_safeguards` | [`0023_deployments_portability.sql`](../../database/migrations/0023_deployments_portability.sql) (registration rules); [`0014`](../../database/migrations/0014_national_configuration_engine.sql) |
| The database has no separate list of allowed backup regions, and it does **not** apply Terraform's "backup outside the data locations" rule | same |
| The environment's data region, processing regions and AI processing regions cannot change once it has been active, and the transfer setting can then only be tightened to `prohibited` (`national.residency_fixed`) | [`0014`](../../database/migrations/0014_national_configuration_engine.sql); [ADR-0026 decision 5](../spec/adr/0026-national-configuration-engine.md) |
| The pilot tool runs the database's residency rule before calling the API (`residencyProblem`), so a dry run shows the same refusals | [`tools/pilot/provision.ts`](../../tools/pilot/provision.ts) |
| No Terraform environment exists for Ghana; the only production stack is the US shared cloud | [`infra/terraform/environments/prod/main.tf`](../../infra/terraform/environments/prod/main.tf) |

So the backup location must be decided **before the Ghana environment is first activated**, because some options change the environment's regions, which are fixed from then on.

## 2. The options

### Option A — Backups only in the data region (`af-south-1`)

What it is: the example pilot as written. Backups stay in the same cloud region as the data.

| Check | Result |
|---|---|
| Pilot tool (`residencyProblem`) | Passes: no location outside the environment's regions |
| Database, deployment registration | Accepted: same reason |
| Terraform deployment contract (shared or dedicated cloud) | **Refused at plan time**: "a vendor-operated deployment keeps at least one backup location that is not a data storage location." |
| Terraform AWS modules | **Refused**: "the backup provider must be in a different region from the database"; "the replica region must be an allowed backup location other than the primary region" |
| Specification | Does not meet 23 §7 (second region) |

Consequence: the registration can be recorded, but the shared-cloud stack serving it cannot be built. Adopting A would need the owner to change ADR-0035's rule for countries without a second region (a recorded deviation), and it would leave no copy that survives the loss of the region (NFR-DR-01 is measured by the disaster-recovery gate G-08).

### Option B — A second region abroad with a documented transfer mechanism

What it is: data and processing stay in `af-south-1`; database and object-storage backups are copied to a second region outside the environment's regions. Prepared, **not applied as the default**, as [`tools/pilot/countries/gh-backup-abroad.example.json`](../../tools/pilot/countries/gh-backup-abroad.example.json). Its backup region (`eu-west-1`) is illustrative only; the owner chooses the region with counsel.

| Check | Result |
|---|---|
| National configuration | Unchanged regions and transfer setting (`with_safeguards`); only `configuration.residency` records the backup region and that a transfer mechanism is required. Validated by the pilot tool's validator (`services/core-api/test/unit/pilot-provisioning.test.ts`, "Ghana (M14)") |
| Pilot tool and database, registration **without** `transfer_mechanism` | **Refused**: `commercial.transfer_mechanism_required` ("locations outside the country's regions (…) need a documented transfer mechanism") |
| Pilot tool and database, registration **with** `transfer_mechanism` | Accepted. The database records the text (5 to 500 characters); it does not judge it |
| If counsel's advice leads to `cross_border_transfers = 'prohibited'` | **Refused** whatever the mechanism: `commercial.residency_violation` |
| Terraform deployment contract | Passes, provided the Ghana stack lists the region in `allowed_backup_locations` |
| Terraform AWS modules | Pass: backup region differs from the primary and is allowed |
| Monitoring | The backup region is a registered `backup` location (`thyron_deployment_registered_location_info`), so `ThyronResidencyDataLocation` stays silent for it and fires for any other location |

Consequences: Ghanaian data has a copy in a third country, which is a transfer (questions GH-2.4, X-01, X-02). The backup region must **not** be added to `processing_regions`: the database would then treat it as inside the environment, ask for no transfer mechanism, and also allow processing there. Backups of deleted tenants are made unreadable by destroying their keys ([22 §7](../spec/22-data-governance.md)), which applies in the backup region too.

### Option C — In-country data centre, sovereign or private deployment

What it is: the data is held in Ghana, in a data centre of a Ghanaian provider, a government facility or the customer's own site. Either THYRON operates it (dedicated, vendor-operated) or the customer does (private, customer-operated); the sovereign edition uses one of these two modes.

| Check | Result |
|---|---|
| National configuration | The in-country locations need location codes (for example a code for each site; none is chosen) and must be in the environment's `data_region`/`processing_regions`. Otherwise every in-country registration counts as a transfer under `with_safeguards` (`commercial.transfer_mechanism_required`) or is refused under `prohibited` (`commercial.residency_violation`). After activation the regions cannot change (`national.residency_fixed`) |
| Vendor-operated in-country (dedicated cloud) | Terraform requires a backup outside the data locations: a **second in-country site** satisfies it and, if listed in the environment's regions, needs no transfer mechanism. There is no Terraform module for a provider other than AWS; a second provider or a reference on-premises build is in M14's scope ([12 §2.1](../spec/12-roadmap.md)) |
| Customer-operated (private) | Terraform's backup rule does not apply (it covers vendor-operated deployments only); the private stack refuses to run in THYRON's accounts; THYRON has no standing access (`commercial.standing_access_forbidden`). Backups are the customer's, but their locations are still registered and checked |
| Sovereign edition | Dedicated cloud or private only (`commercial.sovereign_mode_invalid`); contract approved by executive, legal and security or the board (`commercial.sovereign_approval_required`); customer-managed keys (`commercial.customer_managed_keys_required`) |
| Going live | A dedicated, private or hybrid deployment needs its own active platform deployment that serves one customer (`commercial.deployment_not_dedicated`, `commercial.deployment_not_active`) |
| AI | AI processing must be in a registered AI location (`ai.region_not_registered`). In-country AI needs the self-hosted model pack (M14 scope); otherwise AI modules stay off or AI processing is a transfer |

Consequences: keeps data in Ghana for the customers who use it, but is per customer, not the shared cloud; it needs a second provider or an on-premises build and an installation kit, none of which is merged today. The shared cloud for other Ghanaian customers still needs option A, B or D for its own backups.

### Option D — Hybrid, with Plane B in Ghana

What it is: THYRON's cloud control plane (Plane A, no customer data) runs in THYRON's cloud; the customer's data plane (Plane B) runs in Ghana and connects out to Plane A over mutual TLS ([10 §2](../spec/10-deployment-infrastructure.md); [ADR-0035 decision 1](../spec/adr/0035-hybrid-infrastructure-and-sovereign-delivery.md)).

| Check | Result |
|---|---|
| Terraform | Hybrid is not vendor-operated, so the backup rule does not apply; Plane B must have customer-managed keys (refused otherwise) |
| Database | The registration lists what Plane A holds (`cloud_plane_data`; otherwise `commercial.cloud_plane_data_invalid`); no standing access (`commercial.standing_access_forbidden`); Plane B's storage, processing and backup locations are checked like any other, so the in-country codes must be in the environment's regions (as in option C) |
| Specification | "Hybrid does not by itself establish legal data residency or sovereign control" ([22 §6](../spec/22-data-governance.md)) |
| Build status | The hybrid gateway and Plane B agent are in M14's scope ([12 §2.1](../spec/12-roadmap.md)), not merged today |

Consequences: customer data and its backups can stay in Ghana while THYRON operates the control plane; what Plane A holds (configuration, metadata) is still outside Ghana and is listed on the registration, which counsel may treat as a transfer (X-01).

## 3. Summary of consequences

| | A: same region | B: second region abroad | C: in-country site | D: hybrid, Plane B in Ghana |
|---|---|---|---|---|
| Data in Ghana | No | No | Yes | Yes (Plane B) |
| Backup outside the data region | No | Yes (abroad) | Only with a second site | Customer's choice |
| Database registration | Accepted | Needs `transfer_mechanism` | Accepted if in-country codes are in the environment's regions | Same as C |
| Terraform | Refused | Passes | Vendor-operated: second site needed; private: rule not applied | Rule not applied; customer keys needed |
| Change to `gh.json` | None | Variant prepared | New regions before activation | New regions before activation |
| Built today | Yes (but cannot be applied) | Yes | No (second provider or on-premises build: M14) | No (hybrid link: M14) |
| Counsel's questions | GH-2.4 | GH-2.4, X-01, X-02 | GH-2.4, GH-8.2, GH-6.3 | GH-2.4, X-01, X-05 |

Engineering's recommendation, for the owner's decision and subject to counsel's answer to GH-2.4: plan the shared cloud on **option B** (it is the only option that both the database and Terraform accept with what is built today), and offer **C or D** to customers who need data held in Ghana, once those M14 components are merged. If the in-country route is likely, list the in-country location codes in the environment's `processing_regions` **before** activation, since they cannot be added afterwards. This is an engineering assessment, not legal advice.

## 4. Questions for counsel

Asked in the [Ghana question set](../legal-review/jurisdictions/gh/questions.md):

1. GH-2.4: may personal data of people in Ghana be stored and backed up outside Ghana, by customer category, and what must a transfer mechanism record (also X-01, X-02)?
2. GH-4.2 and GH-5.5: does hosting or backing up law-enforcement data or evidence outside Ghana matter?
3. GH-6.3: must public records be kept in Ghana?
4. GH-8.2: do certification or government cloud policies require in-country hosting?
5. GH-13.3: is AI processing outside Ghana acceptable, or is in-country AI expected?

## 5. Decisions for the owner

| # | Decision | Needed before |
|---|---|---|
| B-1 | Whether Ghana is a launch country at all (M14 "decide first") | Everything below |
| B-2 | Which option for the shared cloud's backups (A needs an ADR-0035 deviation; B needs a region) | Building the Ghana stack; first activation |
| B-3 | If B: which backup region, chosen with counsel | Same |
| B-4 | Whether in-country codes are added to the environment's regions now, to allow C or D later | First activation (residency is then fixed) |
| B-5 | Whether the disaster-recovery evidence (gate G-08, today one record per release) should be recorded per country or per deployment, since M14 calls for "restore and exit drills per country" | The first release targeting Ghana |
