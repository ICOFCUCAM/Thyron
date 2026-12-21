# ADR-0026: National configuration engine: national administrators bound to one environment, and one immutable version per change (M3)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Proposed (implemented in M3; awaiting owner approval) |
| Date | 2026-12-21 |
| Reconciliation item | — |
| Deciders | THYRON engineering; owner approval pending |

## Context

Milestone M3 builds the national configuration plane ([02 §1.2](../02-platform-architecture.md)). Source F requires one global platform with independently configurable national environments (F-001): each country has its own languages, time zones, currency, data residency, security settings, platform and service availability, and regulatory rules, and one country's configuration must never affect another's.

National roles cannot be tenant memberships: migration 0003 refuses them, because a national administrator configures a country, not a customer. The configuration also has to be auditable as a whole: a regulator or the owner must be able to see what the package was at any moment, who changed it and why.

## Decision

1. **National administrators are staff accounts bound to one environment.**
   - A `national_admin` is a person in `global.platform_operators` with exactly one `environment_id` (migration 0014). They sign in through THYRON's staff identity provider, always with multi-factor sign-in.
   - Their requests run as the database role `thyron_national_admin`, with `app.environment_id` set to their environment. Row-level security on every national table keeps them there: another country's environment answers 404.
   - Column-level grants limit what they may change: names, languages, time zones, currency, configuration, security settings, processing regions and cross-border transfers; jurisdictions; draft rules; platform and service availability. Residency (data region, deployment), the default language, activation and status changes stay with THYRON super administrators.
2. **One login, two roles, no inherited privileges.** The staff database login is a NOINHERIT member of `thyron_platform_admin` and `thyron_national_admin`. Each transaction takes one of them with `SET LOCAL ROLE`, so the login itself can do nothing.
3. **One immutable configuration version per committed change.**
   - Every change to an environment, its availability, jurisdictions or approved rules needs a reason of at least five characters (`app.change_reason`), refused otherwise with `national.change_reason_required`.
   - The first change in a transaction opens a new version; later changes in the same transaction join it. At commit a deferred trigger stores the whole package (`national.configuration_package`) with the reason and the actor. One API request is therefore one version.
   - Versions cannot be edited or deleted.
4. **A rules registry with a second person and named counsel.**
   - Jurisdiction profiles move draft → under review → approved → superseded or withdrawn. Submitted rules never change: a new version is drafted instead.
   - Only a THYRON super administrator who did not write the rules may approve them, naming the qualified counsel who reviewed them (`national.second_person_required`). Approval supersedes the previous approved version of the same type and jurisdiction.
   - A national administrator may withdraw drafts only.
5. **Gates in the database.**
   - Activation needs a supported country, an approved and effective data-protection profile, and, where a deployment is named, an active deployment in the environment's data region (`national.country_not_supported`, `national.no_approved_profile`, `national.deployment_mismatch`).
   - Residency is fixed once the environment has been active (`national.residency_fixed`); a retired environment cannot change.
   - A module that needs legal authorisation becomes available only under an approved, effective intelligence-law profile (`national.legal_basis_required`).
   - Language packs: the default language must be available; additional languages may be beta (`national.language_unavailable`).
   - Security settings can only make security stricter; multi-factor sign-in is always required.
6. **Stable problem codes from the database.** A trigger names its problem code in the RAISE HINT; the API passes it on as the problem's `code`, with the trigger's own message as `detail`.
7. **Accountability.** Every change is written, in the same transaction, to the platform audit chain and, where other services react, to the outbox: `national.environment.created`, `national.configuration.updated` (with the version), `national.environment.status_changed` and `national.rules.approved`.

## Consequences

- Countries are configured independently, and one country's administrator cannot see or change another country (F-001), enforced in the database and tested through the API.
- Any past configuration can be produced exactly, with its reason and author.
- Approved rules are configuration, not legal advice: they remain usable only because qualified counsel approved them, and the record names that counsel.
- Customer compliance officers do not yet read the rules registry through the API; that read comes with the compliance module.
- The configuration wizard and administration screens are not built (later milestone).

## References

- [02 — Platform architecture §1.2](../02-platform-architecture.md)
- [07 — API contracts](../07-api-contracts.md) and [packages/contracts](../../../packages/contracts/README.md)
- [09 — Governance and compliance](../09-governance-compliance.md)
- [ADR-0025](0025-global-control-plane-staff-access.md)
