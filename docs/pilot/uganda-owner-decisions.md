# Uganda: the owner's open decisions

**Decided:** the owner approved all five recommendations on 2026-12-25 ([17 D-48](../spec/17-decisions-log.md)). Applied: `ug.json` revision `ug-2026-12-25.1` and the example pilot (locations), `dr-drill` per jurisdiction in `gates.json` with a blank Uganda record. The Hetzner backup module followed the same day ([`infra/terraform/modules/hetzner`](../../infra/terraform/modules/hetzner/README.md); planned with mocked providers, not yet applied to a Hetzner account). Still to do: counsel's answers, naming the customer, commissioning the Swahili translation, then the Hetzner account and keys and a restore from Hetzner (launch-ug 2.4).

Written 2026-12-25 for launch checklist items 0.2 to 0.6 ([launch-ug.md](launch-ug.md)), after the launch rehearsal XT was signed off ([17 D-47](../spec/17-decisions-log.md)). Each section gives the facts, the options, a recommendation and what happens once it is decided. Nothing here is legal advice: the legal points are questions for Ugandan counsel ([questions.md](../legal-review/jurisdictions/ug/questions.md)), and counsel's answers can change a recommendation.

The owner said on 2026-12-25 that Hetzner can be used. This paper treats it as a second infrastructure provider beside Contabo (D-37), not in its place; the owner says which.

## The facts that shape every decision

| Fact | Source |
|---|---|
| Contabo publishes nine regions: the EU (its own data centres in Germany), the UK, US East, US Central and US West, Singapore, Japan, India and Sydney. **None is in Uganda or anywhere in Africa.** | Contabo's own blog, checked 2026-12-25 ([regions](https://contabo.com/blog/hosting-provider-global-data-center-locations/), [network](https://contabo.com/blog/vps-network-performance-location/)) |
| Hetzner Cloud has six locations: Nuremberg, Falkenstein and Helsinki (its own parks), and Ashburn, Hillsboro and Singapore (colocation, cloud products only). **None is in Uganda or Africa.** | [Hetzner docs, locations](https://docs.hetzner.com/cloud/general/locations/) |
| Uganda's environment uses the placeholder `ug-incountry-1` for data, processing and AI, with `cross_border_transfers: with_safeguards` and no backup region | [`ug.json`](../../tools/pilot/countries/ug.json) |
| The environment's data, processing and AI regions are **fixed once it is active**, and the transfer setting can then only be tightened | migration 0014; ADR-0026 decision 5 |
| A vendor-operated deployment must keep a backup outside its data locations (Terraform refuses otherwise); a backup outside the environment's regions needs a documented transfer mechanism | ADR-0035 decision 1; [backup-locations.md](backup-locations.md) |
| THYRON has Terraform for Contabo (M19) and AWS. **There is no Hetzner infrastructure module.** Hetzner is used today only as the third AI fallback (the Hetzner Inference API, D-37) | `infra/terraform/modules/` |

So with either provider, Ugandan data on the shared cloud is held **outside Uganda**. Whether that is lawful, and with which safeguards, is counsel's question UG-2.4 to UG-2.6; whether government customers must be hosted in Uganda or in a government data centre is UG-8.2.

## 0.2 Where Uganda's data and processing live

| Option | What it means | For | Against |
|---|---|---|---|
| **A. Contabo, Germany (EU)** | Data and processing in Contabo's German data centres; `with_safeguards`, a transfer mechanism recorded | Built today (M19 stacks); EU data-protection standards help a transfer case; Contabo owns the German sites | Data outside Uganda; latency from East Africa to Germany (usable for a web application); depends on counsel allowing it |
| B. Hetzner, Germany or Finland | The same, on Hetzner | Hetzner owns its European parks | Needs a Hetzner Terraform module first (new engineering); no advantage over A for the data itself |
| C. In Uganda (hybrid Plane B, or a dedicated or private deployment) | The customer's data plane in a Ugandan data centre or on the customer's site; THYRON's control plane in the cloud | Data stays in Uganda; may be required for government (UG-8.2) | Per customer, not the shared cloud; needs a Ugandan site, an installation and a second in-country site for backups; longest to set up |
| D. Wait for counsel | Choose nothing until UG-2.4 to UG-2.6 and UG-8.2 are answered | No risk of fixing the wrong region | Staging cannot be built until then |

**Recommendation: A, decided provisionally now, final when counsel answers.** Build staging on Contabo Germany at once (staging holds no customer data), instruct counsel immediately (item 1.1) with UG-2.4 to UG-2.6 and UG-8.2 marked urgent, and create the production environment only after counsel confirms. If counsel requires data in Uganda, move to C for the customers it applies to. If the first pilot customer is government, ask UG-8.2 before anything else.

**Then:** engineering replaces `ug-incountry-1` in `ug.json` and `ug-example.json` with the chosen location's code (a new revision), and chooses the AI locations (item 2.2: Claude's processing location, or AI modules stay off, or the in-country model pack).

## 0.3 Where the backups live

| Option | What it means | For | Against |
|---|---|---|---|
| Backups only where the data is | One location | Simplest | Refused by Terraform; nothing survives the loss of the site (needs an ADR-0035 deviation). **Not recommended** |
| A second Contabo region | For example the UK, if the data is in Germany | Built today; one provider | One provider: an account, billing or provider-wide failure takes both copies |
| **Hetzner, in another country from the data** | For example Helsinki (Finland), if the data is in Contabo Germany | A different company and a different country: survives the loss of Contabo itself; Hetzner owns the Helsinki site | Needs a small Hetzner backup module (object storage and database backup copies); a second transfer to name in the mechanism |
| A second site in Uganda | Only with option C above | No transfer | Needs two Ugandan sites |

**Recommendation: Hetzner Helsinki for backups, with data on Contabo Germany.** This is what "we can use Hetzner" adds that Contabo alone cannot give: a copy at a different provider. Both locations are in the EU, so one transfer mechanism covers them, subject to counsel (UG-2.5). The backup region goes in `configuration.residency.backup_region` and is registered as a `backup` location with its transfer mechanism. It must **not** be added to `processing_regions`.

**Then:** engineering writes the Hetzner backup module (encrypted copies, keys destroyed on deletion as for Contabo) and the restore drill proves a restore from Hetzner (item 2.4).

## 0.4 Is the disaster-recovery drill evidenced per country?

The release gate `dr-drill` is now evidenced once per release, whatever the countries. The gate tool also supports `jurisdiction`, one record per country.

| Option | For | Against |
|---|---|---|
| Per release (as now) | One drill a release | A drill on the US stack would count for Uganda, which runs on different infrastructure |
| **Per country (`jurisdiction`)** | The drill runs on the stack that serves the country; matches M14's "restore and exit drills per country" and item 2.4 | One drill per country per release |

**Recommendation: per country.** Uganda's stack (and its Hetzner backups) is different from any other; a drill elsewhere proves nothing about it. **Then:** `"per": "jurisdiction"` for `dr-drill` in `tools/release-gates/gates.json`, and each country's release record carries its own drill.

## 0.5 The pilot customer

Only the owner can name the customer. What makes a good first pilot, given what Uganda's configuration allows today:

- **Modules available:** platform administration, communications operations, analytics, governance and incident. All intelligence modules and evidence are unavailable until counsel answers, so a customer whose need is mainly communications and incident readiness fits best.
- **Category:** a public institution, regulator, enterprise or NGO is the quickest. A ministry or other government customer may need in-country hosting (UG-8.2) and Swahili (0.6), which make the start longer. A political organisation has enhanced vetting (D-13).
- **Scale:** a small named group (owner, operator, compliance officer, evaluator, one lead per use case), two or three use cases.

**Recommendation:** a public institution or regulator in Kampala with a communications team and an incident-response duty, not a ministry, for the first pilot. **Then:** fill in [pilot-plan-ug.md](pilot-plan-ug.md) and a pilot definition from `ug-example.json` (with the real names kept out of the repository).

## 0.6 Swahili before the pilot?

The interface is in English (Uganda), `en-UG`. Swahili is listed but has no interface text; the other Ugandan language packs are beta and empty. Counsel's UG-7.3 asks whether government customers must offer Swahili or another language.

| Option | For | Against |
|---|---|---|
| **Not required for the first pilot; start the translation now** | The pilot is not delayed; Swahili is ready for later customers | Not available if the first customer needs it |
| Required before the pilot | Covers a government customer at once | Professional translation and review of the whole interface first (the client portal alone has about 3,000 messages, the agency portal about 500) |

**Recommendation: not required for the first pilot, unless counsel's answer to UG-7.3 or the chosen customer requires it; commission the Swahili translation now.** **Then:** a super administrator marks the `sw` pack `available` once it is complete and reviewed.

## Summary

| Item | Recommendation | Needs counsel first |
|---|---|---|
| 0.2 Data and processing | Contabo Germany, provisionally; final after counsel | Yes (UG-2.4 to UG-2.6, UG-8.2) |
| 0.3 Backups | Hetzner Helsinki (a second provider, another EU country) | Yes (UG-2.5) |
| 0.4 Disaster-recovery evidence | Per country | No |
| 0.5 Pilot customer | A public institution or regulator, not a ministry, first | No |
| 0.6 Swahili | Not before the first pilot; translate now | Yes, if the customer is government (UG-7.3) |

The first step whatever is decided: instruct Ugandan counsel (item 1.1).
