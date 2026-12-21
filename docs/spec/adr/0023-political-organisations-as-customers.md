# ADR-0023: Political organisations as customers

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (owner decisions D-12, D-13 and D-14, 2026-12-21) |
| Date | 2026-12-21 |
| Reconciliation item | R-04 ([register](../README.md)) |
| Deciders | THYRON owner |

## Context

D and F list political organisations among the customers. E's positioning names the government, enterprise and agency markets (R-04).

## Decision

The owner adopted all six customer categories (D-12):

| Customer category | Potential applications |
|---|---|
| National governments | Public information and government communications |
| Political organisations | Transparent political communications |
| Public institutions | Public announcements and information services |
| Communications agencies | Multi-client communications management |
| NGOs and international organisations | Public-interest information and campaigns |
| Enterprises | Corporate communications and media intelligence |

Each category gets its own configuration, available modules, permission model and governance requirements (source D).

`political_organisation` is already a value of `tenant_type` and `organisation_type` (migration 0003), so no schema change is needed.

## Consequences

- Sales may onboard political organisations.
- Political communications use the political-advertising controls ([09 §1 C](../09-governance-compliance.md#c-political-advertising-controls)): attribution and, for paid content, sponsor disclosure. These are already enforced on `publishing.campaigns`.
- Voter profiling of individuals stays prohibited for every category (NFR-PR-02, THR-084).
- **Per-category rules for political organisations (D-13, owner-approved):**
  - Barred from Public Source Intelligence (`psi`), Digital Threat Detection (`threat_detection`), Digital Crime Intelligence Support (`crime_intel`), Media and Information Monitoring (`media_monitoring`) and Digital Evidence Management (`evidence`). They may license communications operations, analytics, governance, incident management, integration and administration.
  - A political organisation cannot become active until enhanced vetting is recorded (`vetting_level = 'enhanced'`, who vetted it and when).
  - Enforced by migration 0009 in three places: the entitlement trigger, a guard on re-typing a tenant, and `security.module_enabled()`. Tested in `database/tests/06_customer_category_rules.sql`.
  - The barred list is data (`global.service_modules.barred_tenant_types`), so rules for the other five categories (O-15) need no code change.
- **Own-mention monitoring add-on (D-14, owner-approved):**
  - Off by default.
  - Only THYRON platform administration can switch it on for a political organisation (the admin tick box, `PUT /global/tenants/{tenantId}/addons/own_mention_monitoring`), before deployment or during it, and switch it off again.
  - It is a paid add-on: an entitlement must state its extra charge.
  - It searches only the organisation's own approved terms: its name, official accounts, slogans and campaign names, the names of candidates who have given recorded consent, and its own published communications (to monitor their coverage; owner instruction of 2026-12-21, migration 0012). Each term is approved by a second person.
  - Free-text searches, searches that target other individuals, and unapproved terms are refused by the database. Switching it off disables it at once.
  - Enforced by migrations 0011 and 0012 and tested in `database/tests/08_own_mention_addon.sql`.
- Political organisations therefore cannot use THYRON to monitor, investigate or build evidence against opponents, journalists or citizens.

## References

- [01](../01-product-definition.md)
