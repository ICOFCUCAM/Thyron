# 25 — Risk register

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-25 |
| Version | 1.0 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-21 |

---

## 1. Method

- **Likelihood (L)** and **impact (I)** are scored 1 (very low) to 5 (very high). **Score** = L × I.
- **Rating:** 1–5 Low, 6–11 Medium, 12–19 High, 20–25 Critical.
- Scores are **inherent** (before mitigation). Each risk has an owner, mitigations, an early-warning trigger and a status.
- The register is reviewed monthly by the product owner and at every milestone gate ([12](12-roadmap.md)). A Critical risk without an approved mitigation blocks the next milestone (THYRON standard).
- Status values: Open, Mitigating, Accepted, Closed.

---

## 2. Register

| ID | Category | Risk | L | I | Score | Rating | Owner | Mitigation | Trigger / early warning | Status |
|---|---|---|---|---|---|---|---|---|---|---|
| RSK-001 | Technical | A social platform withdraws or restricts API access, or changes publishing permissions | 4 | 4 | 16 | High | Integration lead | One connector per platform (source A); capability registry; positioning per source E so communications is one module among several; diversify platforms | Platform deprecation notices; developer policy changes; app review rejections | Open |
| RSK-002 | Legal/regulatory | Political-advertising or election rules change (EU political advertising framework, US federal and state rules) | 4 | 4 | 16 | High | Compliance officer | Versioned jurisdiction profiles and country rules registry (source B, D); counsel review before activation (source C) | Legislative calendars; regulator guidance | Open |
| RSK-003 | Commercial | Government procurement cycles are long (12–36 months) and delay revenue | 5 | 4 | 20 | Critical | Commercial director | Pilots with route to procurement (source E §14.4); enterprise and agency revenue in parallel; procurement frameworks (E §14.3) | Pipeline stage durations > plan | Open |
| RSK-004 | Commercial | Customer concentration: one national contract dominates revenue | 4 | 4 | 16 | High | CFO | Concentration metric tracked (source E §11.1); limit any customer to < 30% of ARR target by Year 3 | Single customer > 30% of ARR | Open |
| RSK-005 | Technical | AI provider dependency: price change, outage or terms change | 3 | 4 | 12 | High | AI engineering lead | Provider-independent gateway (source F principle 8); second provider tested each major release (NFR-PO-06) | Provider price or terms notices; outage frequency | Mitigating |
| RSK-006 | Misuse | A customer uses THYRON for covert influence, fabricated identities, artificial engagement or unlawful surveillance | 3 | 5 | 15 | High | Compliance officer | Customer vetting; purpose limitation; legal authorisations; anomaly detection; kill switch; termination rights ([21 §7](21-threat-model.md#7-abuse-cases-and-misuse-prevention)) | ALR-08, ALR-09; ownership verification failures | Open |
| RSK-007 | Security | Data breach exposing customer content or intelligence data | 3 | 5 | 15 | High | Security lead | FORCE RLS; non-owner roles; encryption; pen tests; threat model ([21](21-threat-model.md)) | Security alerts; pen-test findings | Open |
| RSK-008 | Security | Compromise of connected social accounts leads to unauthorised publication | 3 | 5 | 15 | High | Security lead | Token vault; approval-bound publishing trigger; emergency suspension runbook ([23 §6](23-operations.md#6-security-incident-and-account-compromise-runbook)) | ALR-08; platform security notices | Open |
| RSK-009 | Delivery | Key staff dependency: small founding team holds critical knowledge | 4 | 4 | 16 | High | Product owner | ADRs and specification set; pair ownership of every service; documented runbooks | Single owner for a service; attrition | Open |
| RSK-010 | Commercial | Cash flow: costs incurred long before procurement payments (milestone payments, source E §9.4) | 4 | 5 | 20 | Critical | CFO | Separate cash-flow model (source E §12.2); mobilisation payment (10%); staged hiring tied to contracted demand; financing plan | Cash runway < 12 months | Open |
| RSK-011 | Delivery | Sovereign deployment cost overrun | 3 | 4 | 12 | High | Delivery director | Separate design phase priced first (source E §5.5); fixed scope and change control (E §7); reference architecture | Design estimate > 20% above budget | Open |
| RSK-012 | Security | Supply-chain compromise via dependency or base image | 3 | 5 | 15 | High | Security lead | SBOM, signed images, scanning (source F), pinned versions, staged roll-out (THR-053) | Advisory for a used dependency | Mitigating |
| RSK-013 | Legal/regulatory | Export-control or sanctions exposure when selling intelligence capabilities to governments | 3 | 5 | 15 | High | Legal counsel | Sanctions and end-user screening before contract; export classification of intelligence modules; board approval for national contracts (source E §16) | New customer in a high-risk jurisdiction; regulatory changes | Open |
| RSK-014 | Reputational | THYRON is associated publicly with a customer's controversial use | 3 | 5 | 15 | High | Product owner | Vetting; acceptable use policy; transparency reporting; right to terminate | Media enquiries; NGO reports | Open |
| RSK-015 | Legal/regulatory | Data protection non-compliance (GDPR, US state privacy laws) | 3 | 4 | 12 | High | Compliance officer | Data governance ([22](22-data-governance.md)); DPAs (source E §9.1); retention automation | DSR backlog; regulator enquiry | Open |
| RSK-016 | Product | AI-generated content contains false statements that are published | 3 | 4 | 12 | High | Editorial product lead | Verification agent, sources required, human approval (source A, C); THR-073 | Corrections rate per 1,000 publications > 2 | Mitigating |
| RSK-017 | Technical | Tenant isolation defect | 2 | 5 | 10 | Medium | Engineering lead | FORCE RLS, composite foreign keys, isolation test suite every build (NFR-SE-02, -03) | Any S-001 failure | Mitigating |
| RSK-018 | Commercial | Pricing bands (source E) prove wrong for target markets | 3 | 4 | 12 | High | Commercial director | Customer discovery and procurement research as E requires; pricing as configuration (source F) | Win/loss data; repeated discount requests > 30% | Open |
| RSK-019 | Product | Scope too broad: communications, intelligence, evidence and incident modules at once | 4 | 4 | 16 | High | Product owner | Build order per source F; intelligence modules specified before build; milestone gates | Milestone slip > 1 month | Open |
| RSK-020 | Delivery | Platform API approvals (app review) delay connectors | 4 | 3 | 12 | High | Integration lead | Apply for platform approvals at M1; sandbox testing; phased connector roll-out | Approval pending > 60 days | Open |
| RSK-021 | Legal/regulatory | Evidence is challenged in proceedings for weak chain of custody | 2 | 5 | 10 | Medium | Compliance officer | SHA-256 at intake; append-only custody events; object lock; export with manifest ([22 §2](22-data-governance.md#2-classification-scheme)) | Custody verification failure | Open |
| RSK-022 | Technical | Data residency breach (data or AI processing outside the registered region) | 2 | 5 | 10 | Medium | Platform lead | Deployment registration, region pinning, gateway routing (NFR-DRS) | Residency audit finding | Open |
| RSK-023 | Commercial | Partner or prime contractor circumvents THYRON or misuses IP | 3 | 4 | 12 | High | Commercial director | Partnership terms: lead registration, IP protection, non-circumvention (source E §14.2) | Partner engages customer directly | Open |
| RSK-024 | Legal/regulatory | IP ownership disputes over customer-funded development | 3 | 3 | 9 | Medium | Legal counsel | Explicit IP schedule per contract (source E §10.3); board approval for assignments (E §16) | Customer requests IP assignment | Open |
| RSK-025 | Technical | Cost of AI and media processing exceeds pricing assumptions | 3 | 4 | 12 | High | CFO | Usage metering; budgets per tenant; usage priced separately (source A, E) | Gross margin below plan (source E §12.2) | Open |
| RSK-026 | Delivery | Trademark conflict forces a name change | 2 | 4 | 8 | Medium | Product owner | Name clearance checklist ([../NAME-CLEARANCE.md](../NAME-CLEARANCE.md)) before launch | Opposition or conflicting filing | Open |
| RSK-027 | Security | Malicious insider with production access | 2 | 5 | 10 | Medium | Security lead | No standing access; just-in-time, dual approval; session recording; hash-chained audit (THR-054) | Unusual access patterns | Mitigating |
| RSK-028 | Reputational | Hostile state actor targets a national deployment to manipulate public communications | 3 | 5 | 15 | High | Security lead | Sovereign isolation; customer-managed keys; approval-bound publishing; 24/7 monitoring | Threat intelligence reports; targeted phishing | Open |
| RSK-029 | Commercial | Foreign-exchange exposure on non-USD contracts | 3 | 3 | 9 | Medium | CFO | FX monitoring (source E §13); pricing in USD where possible; hedging for large contracts | Contract in non-USD currency > $1m | Open |
| RSK-030 | Legal/regulatory | Liability from managed intelligence services exceeds contract value | 2 | 5 | 10 | Medium | Legal counsel | Liability caps; defined scope; no unlimited investigations (source E §8); professional indemnity insurance | Contract without cap | Open |

---

## 3. Summary by rating

| Rating | Count | Risks |
|---|---|---|
| Critical | 2 | RSK-003, RSK-010 |
| High | 20 | RSK-001, 002, 004, 005, 006, 007, 008, 009, 011, 012, 013, 014, 015, 016, 018, 019, 020, 023, 025, 028 |
| Medium | 8 | RSK-017, 021, 022, 024, 026, 027, 029, 030 |
| Low | 0 | — |
| **Total** | **30** | |

## 4. Top risks requiring owner attention

1. **RSK-010 Cash flow** and **RSK-003 procurement cycles** (Critical): approve a cash-flow model and financing plan before hiring beyond the core team (source E §12.2 requires this before investment or hiring commitments).
2. **RSK-006 Misuse** and **RSK-013 export control**: approve the customer-vetting procedure and sanctions screening before the first intelligence-module sale.
3. **RSK-019 Scope**: confirm the build order and that intelligence modules are specified before M9.
