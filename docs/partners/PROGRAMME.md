# THYRON certified-partner programme and in-country support

Status: built in milestone M15 (workstream B). The commercial terms of the partner model are an **open owner decision** (see the last section).

THYRON is global. The United States is only the first market. A sovereign or customer-operated deployment (specification 10 §6.3) is run by the customer itself or by a **certified in-country partner**, and it is never run by THYRON with standing access. This programme sets out who those partners are, what each one is certified to do, and which national environments, customers and deployments each one supports. It also makes the platform refuse an assignment that the certification does not cover.

Nothing in the programme is tied to a country. The countries a partner serves are data (`global.countries`), and so are the national environments it supports (`national.environments`). The fixtures use synthetic partners in Testland, Qpland and the Ghana worked example.

## Where it lives

| Part | Where |
|---|---|
| Schema, rules, row-level security, log, expiry check | [`database/migrations/0030_partner_programme.sql`](../../database/migrations/0030_partner_programme.sql); tests in [`database/tests/25_partner_programme.sql`](../../database/tests/25_partner_programme.sql) |
| Staff API (global control plane, `staffBearer`) | `services/core-api/src/global/partners.controller.ts`; contract operations tagged `editor (M15)` in [`packages/contracts/tools/generate_openapi.py`](../../packages/contracts/tools/generate_openapi.py) |
| Scheduled expiry check | `services/core-api/src/global/partner-expiry.runner.ts` (`PARTNER_EXPIRY_INTERVAL_MS`, default hourly; `PARTNER_EXPIRY_NOTICE_DAYS`, default 60) |
| Staff console screens | `apps/global-admin/src/pages/Partners.tsx`, `SupportArrangements.tsx` |
| Events | `partner.*` in [`packages/contracts/events/catalogue.md`](../../packages/contracts/events/catalogue.md) |

## The model

```
partner (global.partners) ──< partner_countries ──> global.countries
   │
   ├──< partner_engineers (named, by the partner's staff reference)
   │
   ├──< partner_certifications (of the organisation, or of one engineer)
   │
   └──< support arrangements (commercial.partner_support_arrangements)
            ──> national environment, [customer], [deployment registration]
```

- **Partner**: an organisation with a stable code, a legal name, a company registration reference, a headquarters country, a contact reference (a role mailbox or desk, not a person's private details), and the countries it may serve.
- **Named engineer**: only a display name and the partner's own staff reference are kept. Personal data stays with the partner.
- **Certification record**: a holder (the organisation, or one engineer), a scope, a level, the support tiers (support scope only), the validity period, the evidence reference, the issuer, and a status with its reason and the people involved at each step.
- **Support arrangement**: a partner supporting one national environment, optionally one customer of that environment and one of that customer's deployment registrations. It also records the scopes, a support tier (required for the support scope), the period and an agreement reference. The table carries `tenant_id`, so it is exported with the customer's data and kept after exit with a reason (`compliance.deletion_rules`: retain).

### Scopes

| Scope | What the partner may do |
|---|---|
| `installation` | Install and verify a deployment on site (specification 10 §6.4 installation and verification kit) |
| `support` | In-country support at the certified tiers |
| `sovereign_operation` | Operate a sovereign or customer-operated deployment for the customer |
| `managed_operations` | Managed institutional operations |

### Levels

`associate`, `professional` and `expert`. The level is recorded and shown. **No rule depends on it yet.** Whether a level gates a scope or a tier is part of the open owner decision.

### Support tiers (specification 20, NFR-SU-01..04)

| Tier | NFR | Coverage |
|---|---|---|
| `standard` | NFR-SU-01 | Business hours, in the customer's time zone |
| `extended_hours` | NFR-SU-02 | 07:00–22:00 customer time, 7 days |
| `platform_24x7` | NFR-SU-03 | 24/7/365 |
| `national_managed` | NFR-SU-04 | 24/7/365, named team, optional in-jurisdiction staff |

A support certification names the tiers it covers. An arrangement with the support scope names exactly one tier.

## Lifecycles and rules

The database enforces every rule below. The API and the console only follow it.

**Partner**: `onboarding` → `active` ↔ `suspended` → `terminated` (final).

- A new partner is always onboarding, with no agreement.
- It becomes active only when its agreement is `signed` and it serves at least one country.
- A suspended or active partner keeps a signed agreement.
- A partner cannot be terminated while it supports a live (active or suspended) arrangement.
- A country cannot be withdrawn while a live arrangement in that country depends on it. The last country of an active partner cannot be withdrawn either.

**Engineer**: `active` ↔ `suspended` → `removed` (final).

**Certification**: `pending` → `active` ↔ `suspended`. The final states are `revoked`, `withdrawn` (pending only), `expired` and `superseded`.

- **Two-person rule.** One super administrator proposes a record and another issues it (409 `partner.second_person_required`).
- A suspended record is reinstated only by someone other than the person who suspended it.
- A record lasts at most three years (1,096 days) and cannot already have expired when it is issued.
- A holder has at most one pending record and one current (active or suspended) record per scope (409 `partner.certification_exists`).
- **Renewal** creates a new pending record for the same holder and scope. It can renew only an active or expired record. When the renewal is issued, the database supersedes the old record.
- **Expiry.** Staff never set `expired`. The expiry check sets it once the date has passed (see below).

**Support arrangement**: `planned` → `active` ↔ `suspended` → `ended`, or `cancelled` before it goes live.

- The partner, environment, customer and deployment never change.
- The customer must belong to the environment, and the deployment registration must be that customer's.

### When a partner covers an arrangement

`global.partner_cover_gaps(partner, environment, scopes, tier, day)` lists what is missing. All of the following must hold on the day:

1. The partner is `active` (`partner_not_active`).
2. The environment is open: pending, pending validation or active (`environment_not_open`).
3. The partner serves the environment's country (`country_not_served`).
4. For **each scope**, the **organisation** holds an active certification valid on the day, **and** at least one **active engineer** holds one too. For `support`, both certifications must cover the arrangement's tier. Otherwise the gap lists the scope.

The database checks this when an arrangement is created, when it goes live or resumes, and when its scopes or tier change. The refusals are 409 `partner.not_active`, `partner.country_not_served` and `partner.not_certified`. A partner that is expired, suspended, revoked or uncertified therefore cannot be assigned.

A **live** arrangement whose cover later lapses (a certification suspended, revoked or expired, or an engineer removed) is **flagged, not ended**. Its `cover_gaps` lists the gaps, it appears under `?coverage=lapsed`, and the expiry announcement carries `live_arrangements`. A commercial administrator decides what to do: suspend or end the arrangement, or wait for a renewal.

### The expiry check

`global.expire_partner_certifications(notice_days)` does two things:

- It marks active and suspended records past their expiry date as `expired`.
- It announces each record that expires within `notice_days`, once only (`expiry_notified_at`).

Each outcome emits `partner.certification.expired` or `partner.certification.expiring`, with the number of live arrangements in that scope. A super administrator can run it on demand (`POST /global/partner-certification-expiry/run`). `GET /global/partner-certification-expiry?within_days=N` is a read-only query for every staff role.

**On schedule (M16, migration 0032)** the check runs on the global control plane, where the registry lives, never on a data plane and never with the workers' login. The control plane's worker uses a login of its own (`PARTNER_EXPIRY_DATABASE_URL`), a member of `thyron_partner_expiry` only: it can run `global.run_partner_expiry_check`, read the programme's health counts and write the run's platform audit record, and nothing else. Every control-plane region schedules the check every `PARTNER_EXPIRY_INTERVAL_MS`; the database lets one of them run it:

- only on the writer (a replica answers `replica`);
- one run at a time (an advisory lock; a concurrent caller answers `busy`);
- at most once per spacing, 90% of the interval (a later caller answers `recent`).

Each run is recorded in `global.partner_expiry_runs` with its region and counts; the check stays idempotent whoever runs it. Each round publishes counts for the partner alerts: THY-MON-26 (certifications expiring within the notice period, or overdue) and THY-MON-27 (live arrangements without certified cover); see `infra/monitoring/rules/partners.yaml`.

## Who does what

| | Super administrator | Platform operator | Commercial administrator | National administrator |
|---|---|---|---|---|
| Read partners, engineers, certifications, the partner log | all | all | all | partners serving its country only |
| Register and change partners, countries and engineers | yes | — | — | — |
| Propose, issue, suspend, reinstate, revoke, withdraw and renew certifications | yes (two people for issuing and reinstating) | — | — | — |
| Record the partner agreement (reference and state) | — | — | yes | — |
| Create and change support arrangements | — | — | yes | — |
| Read support arrangements | all | all | all | its environment only |
| Run the expiry check now | yes | — | — | — |

Customers have no access: the customer-facing application role cannot read any partner table. Every change gives its reason. The database writes it to the append-only `global.partner_registry_changes` log with the values it replaced, and the API writes it to the platform audit chain.

## Evidence (M15 exit: partner certification records)

The certification records themselves are the evidence. Each one has its holder, scope, level, tiers, validity, evidence reference, issuer, proposer, issuer of record, and the people and reasons behind each suspension or revocation. The partner log keeps every change to them. `GET /global/partner-certifications` lists them, and `GET /global/partners/{id}/changes` shows their history.

## Open owner decisions

1. **The partner model and its commercial terms** (roadmap M15). Who may become a partner. Whether partners pay a certification fee, earn a revenue share, resell, or are subcontracted under the customer's contract. Liability and insurance. Exclusivity per country. The schema stores **only** the partner agreement's reference and state (`none`, `negotiation`, `signed`, `terminated`) and an arrangement's agreement reference. It stores no price, fee, discount or revenue share. Adding any of these needs the decision and a migration.
2. **Who certifies, and how.** The assessment content for each scope and level, the certifying body (THYRON or an accredited third party), and whether an engineer's certification needs an organisation certification first. Today `issuer` and `evidence_reference` are free references.
3. **What the levels gate.** For example, whether `sovereign_operation` or `national_managed` needs `expert`. Today no rule depends on the level.
4. **Validity and notice.** Three years at most is the database rule. The notice period defaults to 60 days and is configurable (`PARTNER_EXPIRY_NOTICE_DAYS`). Both are placeholders until the owner decides.
5. **Lapsed cover on a live arrangement.** It is flagged, not ended automatically. The owner may decide on an automatic suspension after a grace period.
6. **Customer visibility.** Customers do not see their partner arrangements in the client portal yet. Whether they should, and through which route, is open.
