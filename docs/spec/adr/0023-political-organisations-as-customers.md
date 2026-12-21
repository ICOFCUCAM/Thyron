# ADR-0023: Political organisations as customers

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (owner decision D-12, 2026-12-21) |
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
- **Still to define (proposal, not yet owner-approved):** the per-category configuration — which modules each category may license, its permission model and its governance requirements. The editor's recommendation is:
  - political organisations get communications and analytics modules but no intelligence modules (`psi`, `threat_detection`, `crime_intel`, `evidence`);
  - political organisations undergo enhanced customer vetting.

## References

- [01](../01-product-definition.md)
