# Gap audit: commercial architecture (spec 11), intellectual property (spec 15), group ecosystem (spec 16)

Read-only audit of `/home/user/Thyron`, 2026-12-23. Nothing in the repository was edited.

Status key:
- **BUILT+TESTED**: implemented and covered by a database test (`database/tests`) or an API/UI test.
- **BUILT-UNTESTED**: implemented, with no test found.
- **PARTIAL**: some of it exists. Typically a table with no API or UI, a field with nothing that enforces it, or an API with no staff screen.
- **DOC-ONLY**: written in docs, but nothing in the software enforces or supports it where software support is expected.
- **MISSING**: absent.
- **NOT-SOFTWARE**: a business or legal activity. It may need a document or template.

Short paths used below:
- `M04` = `database/migrations/0004_commercial_billing.sql`
- `M15` = `0015_tenant_management_iam.sql`
- `M23` = `0023_deployments_portability.sql`
- `M24` = `0024_licence_grace_period.sql`
- `M30` = `0030_partner_programme.sql`
- `TC` = `services/core-api/src/global/tenants.controller.ts`
- `OC` = `services/core-api/src/organisation/organisation.controller.ts`
- `OAS` = `packages/contracts/openapi/thyron-api-v1.yaml`
- `GA-C` = `apps/global-admin/src/pages/tenant/Commercial.tsx`

## Headline findings

1. The **commercial schema of M04 is broad, but only 5 of its 15 commercial tables can be reached through the API**: contracts, licences, licence terms, module entitlements and deployment registrations, plus data exports.
   - These tables have **no route and no screen at all**: `contract_amendments`, `contract_documents`, `maintenance_periods`, `usage_limits`, `usage_records`, `usage_status` (view), `contract_milestones`, `sla_commitments`, `renewal_alerts`, `billing.invoices`, `billing.payments`.
   - Search: `grep -rli` over services, packages, apps and tools finds no code that uses `maintenance_period`, `usage_limit`, `usage_record`, `sla_commit`, `renewal_alert` or `contract_document`.
2. **OAS declares three operations that the API does not implement**: `getUsageStatus` (`/commercial/usage`, OAS:9022), `listMilestones` (`/commercial/milestones`, OAS:9063) and `acceptMilestone` (OAS:9104).
   - No controller has these routes.
   - `services/core-api/test/unit/contract.test.ts` checks only that implemented routes appear in the contract, not the reverse. The gap therefore passes CI.
3. **No money is stored on licences, maintenance periods or module entitlements**, except the add-on `charge_minor` (0011:64). There is **no price catalogue as data** anywhere.
   - As a result, ARR, ACV, maintenance attachment, the 3–5× perpetual formula and the 18–22% maintenance rule **cannot be computed or validated from the data**.
4. The **approval authority (§16) is a value the commercial administrator types in**.
   - `approval_authority` is a free choice (TC:29; GA-C:61) and `approved_by` is free text (TC:33).
   - Only two rules depend on it:
     - exclusive, transferable or perpetual national/sovereign licences need `board` (M04:90–104);
     - sovereign registrations need `executive_legal_security` or `board` (M23:211).
   - Nothing maps a contract type to its authority, and no second person approves.
5. **Financial operations (§11–§13), the partner commercial terms (§14.2), procurement frameworks (§14.3), the contract templates (§9.1) and the financial scenario model (§12) do not exist in software.**
   - The partner commercial terms are explicitly out of the schema: `M30:31–33`; `docs/partners/PROGRAMME.md:139`.

---

## §1 Executive commercial strategy

| Ref | Requirement | Status | Evidence | What is missing |
|---|---|---|---|---|
| §1 | Positioned as institutional intelligence and operations, not social media management | NOT-SOFTWARE | ADR-0001 | — |
| §1.1 | Three markets: government, enterprise, agency | BUILT-UNTESTED | `organisation.tenants.tenant_type` (0003:14) has 8 categories; `edition` has 5 | No `market` attribute grouping tenant types into the 3 markets; reporting by market is not possible without a mapping |
| §1.2 | Five commercial objectives (recurring revenue, implementation contracts, managed operations, partners, IP retention) | NOT-SOFTWARE | — | The KPIs behind them (ARR, backlog, managed-services revenue) are missing; see §11 |

## §2 Editions

| Ref | Requirement | Status | Evidence | What is missing |
|---|---|---|---|---|
| §2 | Five editions: Institutional, Enterprise, Agency, National, Sovereign | BUILT+TESTED | `licences.edition` CHECK (M04:63); `tenants.edition` (0003:17); sovereign rules in M23:205–214, tested in `database/tests/19_deployments_portability.sql:77` | Nothing checks that the licence edition matches the tenant edition |
| §2 | One platform foundation; capabilities set by configuration and entitlements | BUILT+TESTED | `security.module_enabled()` (M24:31); `database/tests/03_commercial_rules.sql:33–34` | — |
| §2 | No separate product per country | BUILT+TESTED | National configuration engine (0014); country-neutral pilot tool (`tools/pilot/provision.ts:7`) | — |

## §3 Deployment models

| Ref | Requirement | Status | Evidence | What is missing |
|---|---|---|---|---|
| §3 | Vendor-operated, customer-operated and hybrid, each mapped to technical modes | BUILT+TESTED | `deployment_registrations` CHECK (M04:177–197); M23:111–292; `03_commercial_rules.sql:62–72`; `deployments-portability.test.ts:76–147` | — |
| §3.1 | Vendor-operated commercial structure: subscription, implementation fee, optional managed operations, infrastructure and storage allowances, SLAs | PARTIAL | Subscription licence ✓; `usage_limits.metric` includes `storage_gb` (M04:199); `invoice_type` includes implementation, managed_service and infrastructure (M04:301) | No implementation-project or managed-service contract records; allowances cannot be set through the API; SLAs are table-only (§17) |
| §3.2 | Customer-operated: perpetual or subscription licence, deployment packages, updates, maintenance, specialist modules, training | PARTIAL | Signed offline licence files and release bundles (`packages/release-tools/src/licence.ts`, `bundle.ts`), tested (`packages/release-tools/test/licence.test.ts`) | Maintenance is not tied to updates (see §4.2, C-003); no training or certification record for the customer |
| §3.3 | The hybrid agreement states exactly where data is stored, processed, backed up and accessed | BUILT+TESTED | Four location arrays plus AI locations (M04:186–190); validation (M23:39–46); append-only change log (M23:72–97) | — |
| §3.3 | Hybrid does not automatically establish residency or sovereignty: verify against the real architecture | PARTIAL | Runtime residency refusals (`services/core-api/src/region/residency.ts`); hybrid location-drift runbook; on-site sovereignty check (D-23) | Verification is technical only; no link to the contract's Security and Data Residency Schedule (the document table has no API) |

## §4 Licensing

| Ref | Requirement | Status | Evidence | What is missing |
|---|---|---|---|---|
| §4.1 | Subscription terms of 12, 36 or 60 months | BUILT+TESTED | `licence_term_rules` (M04:80); `03_commercial_rules.sql:6–26` (C-001) | — |
| §4.1 | Only the expressly specified capabilities, capacity, users, environments and support | PARTIAL | Modules enforced (M24:31); environment count enforced (M23:195–202, tested in `19_…sql:138`); AI tokens/month enforced from `usage_limits` (0017:370–376) | Users (`institutional_users`), connected accounts, API rate (`api_requests_per_minute`) and `data_limits` are recorded but **not enforced** anywhere. Searching core-api finds them only in TC. The AI-token limit has no test, and `usage_limits` has no API to set it |
| §4.1 | Prefer annual or multi-year agreements | NOT-SOFTWARE | — | — |
| §4.1 | 30-day grace period; no new activation or go-live during grace; stop on day 31 | BUILT+TESTED | M24; `database/tests/21_licence_grace.sql`; licence file grace (`release-tools/src/licence.ts:212–224`); GA standing (`apps/global-admin/src/lib/licence.ts`, `test/licence.test.ts`) | The API does not return `standing`; the console recomputes it (`licence.ts:21` comment) |
| §4.1 | Renew-by date for disconnected deployments; cancellation list | BUILT+TESTED | `refresh_by` (`licence.ts:120`); `revocation.ts`; `release-tools/test/signing-and-cancellation.test.ts` | No contract field and no API to set a renew-by date (it exists only in the licence-file tool) |
| §4.2 | Perpetual licence: a defined version scope, never expires | BUILT+TESTED | `licence_term_rules` perpetual branch (M04:80); version-scope check at start-up (`licence.ts:109–111`); C-002 in `03_…sql` | — |
| §4.2 | Perpetual excludes future major releases, hosting, managed operations, unlimited support and unlimited AI or data use | PARTIAL | Semver scope blocks major releases (`licence.ts:40`) | Nothing in software separates hosting, managed operations or AI consumption for a perpetual customer (no consumption contracts). AI is capped only if someone inserts a `usage_limits` row by SQL |
| §4.2 | Perpetual price ≈ 3–5× the annual subscription (guidance) | MISSING | No fee field on `licences` (M04:63–89) | Licence fee, equivalent annual subscription price, multiplier, and a warning outside 3–5× that needs an approval note |
| §4.2 | Maintenance at 18–22% of the perpetual fee | PARTIAL | `maintenance_periods.fee_percentage` CHECK 0–100 (M04:163–175) | No API, no UI, no 18–22% guidance or approval, no base-fee amount; no link from maintenance to update or support entitlement (acceptance C-003 is **not implemented and not tested**); `status` (lapsed/renewed) is never changed by any job |
| §4.2 | Major upgrades, custom development and infrastructure changes are separate agreements | NOT-SOFTWARE | — | Needs a custom-development or IP schedule record (§10.3) |
| §4.3 | Licensed legal entity | BUILT+TESTED | `licences.licensed_entity`; `us-pilot.test.ts` | — |
| §4.3 | Permitted operating jurisdictions | PARTIAL | `licence_entitlements.jurisdictions` (M04:110) | Not compared with the tenant's environment or with deployment registration locations |
| §4.3 | Number of environments | BUILT+TESTED | M23:199–202; `19_…sql:138` | — |
| §4.3 | Permitted institutional users | PARTIAL | Field only | Membership or invitation count is not checked against it |
| §4.3 | Connected accounts | PARTIAL | Field only | The account control plane (0016) does not check it |
| §4.3 | Licensed modules | BUILT+TESTED | `module_entitlements`; `tenants.test.ts:208–223` | — |
| §4.3 | API capacity | PARTIAL | `api_requests_per_minute` field | No per-tenant rate limiter reads it |
| §4.3 | Data and processing limits | PARTIAL | `data_limits` jsonb; `usage_limits` | Nothing enforces them, except AI tokens |
| §4.3 | Deployment model | BUILT+TESTED | M23:195–198 | — |
| §4.3 | Affiliates and subsidiaries | PARTIAL | `affiliates text[]` (free text) | Not linked to tenants or organisations; access by affiliates is not enforced |
| §4.3 | Subcontracting and partner rights | PARTIAL | `subcontracting_rights`, `partner_rights` (free text) | Partner support arrangements (M30) do not check the licence's `partner_rights` |
| §4.3 | Term and renewal conditions | PARTIAL | `renewal_terms` (free text) | Renewal options, price-adjustment and review dates are not structured |
| §4.3 | Support entitlement | PARTIAL | `support_entitlement` (free text) | Not tied to support tiers (M30 uses tiers) or to SLAs |
| §4.3 | Audit rights | PARTIAL | `audit_rights` (free text) | — |
| §4.3 | "Every licence must specify" all of the above | PARTIAL | Terms recorded separately with `PUT /global/licences/{id}/terms` (TC:247) | A licence can become active and enable modules **with no terms row**. `check_entitlement` (M15:521) does not require one |
| §4.3 | A national licence covers several government entities only where named | MISSING | — | No list of covered tenants or organisations per licence; no cross-tenant national licence |

## §5–§8 Pricing catalogue, modules, services, managed services

| Ref | Requirement | Status | Evidence | What is missing |
|---|---|---|---|---|
| §5.1–5.4 | Price bands by category (institutional, enterprise, agency, national) | DOC-ONLY | Spec 11 only; `grep pricing/price_band` finds no code | A versioned price-catalogue table (edition × category × band min/max, currency USD, validity, status "proposed"), and a quote or contract value checked against the band with an approval for out-of-band prices |
| §5.3 | Agency contracts define client workspace entitlements, client numbers, data separation, sublicensing | PARTIAL | Per-workspace module entitlements (M04:128; tested in `tenants.test.ts:208`); agency clients and engagements (OC:186–206) | No permitted-client count and no check on it; no sublicensing flag |
| §5.4 | Bands are planning bands, not benchmarks | NOT-SOFTWARE | — | Label the catalogue "proposed" |
| §5.5 | Sovereign design, implementation and infrastructure operations quoted separately | DOC-ONLY | `invoice_type` includes infrastructure | No quote or line-item model |
| §5.5 | The sovereign fee must not duplicate the implementation agreement | DOC-ONLY | R-12 / ADR-0012 open | Owner decision; then one catalogue line |
| §6 | Ten specialist modules, sold alone or in a bundle | BUILT+TESTED | `global.service_modules` seed (0002:34–45), names exactly as spec 11 §6 | No indicative price per module |
| §6 | Backend-enforced entitlements; a module activates only what is contracted | BUILT+TESTED | M15:521–560; M24:31; `03_…sql:33–38`; `tenants.test.ts:208–229` | — |
| §7 | Implementation is a separate commercial line | PARTIAL | `invoice_type = implementation`; `contract_milestones` | No implementation-project entity |
| §7 | Each project has scope, deliverables, milestones, acceptance criteria, dependencies, named responsibilities, change control, payment schedule and warranty | PARTIAL | Milestones with `acceptance_criteria` and `payment_percentage` (M04:243–258) | No project, deliverables, dependencies, RACI, change requests or warranty period; milestones have no API or UI |
| §7 | Custom integrations are not unlimited in the standard licence | NOT-SOFTWARE | — | — |
| §8 | Separate managed-services business with six service lines | MISSING | Only `invoice_type = managed_service`; partner scope `managed_operations` (M30) | No managed-service contract record: service line, coverage hours, staffing, incident volumes, SLA |
| §8 | Never unlimited analysis or support for a fixed fee | NOT-SOFTWARE | — | Capacity fields on a managed-service record would support it |
| §8 | Lawful sources, purposes, authorisation, minimisation, audit | BUILT+TESTED | Collection authorisations and intelligence controls (0006, 0020, 0021; `database/tests/04_intelligence_controls.sql`, `16_…`, `17_…`) | Not re-audited in depth here |

## §9 Government procurement

| Ref | Requirement | Status | Evidence | What is missing |
|---|---|---|---|---|
| §9 | A programme contract, not a software purchase | PARTIAL | `contract_type` includes `programme` (M04:9) | No programme structure: allocation lines (§9.3), SOW link |
| §9.1 | The 14 contract documents | PARTIAL | `contract_documents.document_type` enumerates all 14, with SHA-256 (M04:41–60) | **No API, no UI** (also stated in `docs/pilot/agreement-checklist.md`, last paragraph); `thyron_commercial_admin` has no grant on it (M15:604–606); **no document templates** in `docs` (searching for "Master Services Agreement" finds only spec and legal-review text); no "required set per contract type" check before signing |
| §9.2 | Durations of 12/36/60 months | BUILT+TESTED (licence) / PARTIAL (contract) | Licence terms enforced | Contract `term_start`/`term_end` are free dates |
| §9.2 | Renewal options stated in advance; price adjustments, review dates, termination rights and performance obligations | PARTIAL | `renewal_terms` text | No structured price-adjustment or review-date fields, and no reminder for them |
| §9.3 | Example allocation of a $25M programme | MISSING | — | Contract value lines by component (platform, implementation, modules, infrastructure, managed operations, training) summing to TCV |
| §9.4 | Payment milestones (10/15/20/20/15/10/10) | PARTIAL | `contract_milestones` (M04:243) | No template for the illustrative 7-milestone structure; **no check that percentages sum to ≤ 100%**; no API to create milestones (`listMilestones` and `acceptMilestone` are in OAS but not implemented); no staff or customer screen |
| §9.4 | No charge for unaccepted deliverables where acceptance is a payment condition | BUILT+TESTED (DB) | Trigger `billing.check_milestone_acceptance` (M04:312–331); `03_…sql:46–58` (C-007) | No invoice API, so it is never exercised in operation. A milestone's `accepted_by` is free text; any tenant user with the column grant can accept (M15:596), with no role check |
| §9.4 | Recurring licence and managed fees invoiced on their own schedules | MISSING | — | Billing schedules and invoice generation |

## §10 IP and customer data (also spec 15)

| Ref | Requirement | Status | Evidence | What is missing |
|---|---|---|---|---|
| §10.1 / 15 §1–2 | THYRON owns source, architecture, schemas, frameworks, docs, trademarks | PARTIAL | `"license": "UNLICENSED"`, `"private": true` in every `package.json` | No LICENSE or NOTICE file and no proprietary or copyright headers in the repository; no trademark register (`docs/NAME-CLEARANCE.md` exists) |
| §10.2 | No claim on customer data | BUILT+TESTED | Full customer export in open formats (`deployments-portability.test.ts:171–272`); commercial staff cannot read content (`11_tenant_management.sql:215`) | Contract wording is NOT-SOFTWARE |
| §10.3 | Custom development under an agreed IP schedule; assignment needs a written agreement and valuation | MISSING | No IP-schedule record; no `ip_assignment` flag | IP schedule per contract (deliverable, ownership, licence-back, valuation, board approval) |
| §10.4 | Processing only as authorised | BUILT+TESTED | RLS, purposes and authorisations (0006, 0020) | — |
| §10.4 | No training of general models on customer data | DOC-ONLY | 22 §8:148–149; NFR-PR-05 (`docs/spec/20…:168`); `docs/legal-review/02…:84` says "No provider contract is in the repository" | No per-provider "no training / zero retention" attestation in the AI provider registry, and no gateway refusal when it is absent; no training pipeline exists, so the risk is with providers |
| §10.4 | Administrative access controlled, logged and limited to its purpose | BUILT+TESTED | Staff audit chain (`global/staff-actions.ts`); no standing access to customer-operated deployments (`commercial.standing_access_forbidden`, M23; `deployments-portability.test.ts:89`) | — |
| §10.5 | Restrictions: sublicensing, redistribution, reverse engineering, notices | NOT-SOFTWARE | — | Licence agreement template |
| §10.5 | Circumvention of licensing controls; access to other customers; use outside scope | BUILT+TESTED | Signed licence and cancellation list (`release-tools`); RLS isolation suite (`database/tests/20_isolation_suite.sql`); environment and version scope | — |
| §10.5 | Government rights: audit, escrow, continuity | PARTIAL | `audit_rights` text | No escrow record or escrow release procedure |
| 15 §3 | Contracts separate platform, content, account ownership, processing, AI material and third-party IP | PARTIAL | AI outputs marked and disclosed (`content.versions.ai_generated`, 0017:449) | Contract templates; third-party licence inventory comes from the SBOM (`tools/supply-chain`), not a rights register |
| 15 §4 | Software can be bought without managed services | BUILT-UNTESTED | Licences are independent of any service | No managed-service record exists to separate |

## §11 Revenue architecture and metrics

| Ref | Requirement | Status | Evidence | What is missing |
|---|---|---|---|---|
| §11 | Six revenue streams with classifications | PARTIAL | `invoice_type` (M04:301) has 7 types | No recurring vs non-recurring classification and no revenue-stream table; perpetual licence revenue is not distinguished from subscription (both `licence`) |
| §11 | Report recurring and non-recurring revenue separately | MISSING | — | Reporting view |
| §11.1 | ARR | MISSING | No annual fee on licences or entitlements | Annualised fee per licence, module and maintenance period |
| §11.1 | ACV | MISSING | Only `total_contract_value_minor` | Contract years and value lines |
| §11.1 | TCV | BUILT-UNTESTED | `contracts.total_contract_value_minor` | Not reconciled to the value lines (none exist) |
| §11.1 | Subscription renewal rate | MISSING | `renewal_alerts.status` exists but nothing writes it | Renewal records linking old and new licence |
| §11.1 | Perpetual licence revenue | MISSING | — | Fee field |
| §11.1 | Maintenance attachment rate | MISSING | — | Can be computed only once maintenance periods are used |
| §11.1 | Implementation and managed-services gross margin | MISSING | — | Cost records |
| §11.1 | Customer acquisition cost | MISSING | — | Sales cost records (could be NOT-SOFTWARE, in an accounting system) |
| §11.1 | Customer concentration | MISSING | — | Can be computed from ARR by tenant once ARR exists |
| §11.1 | Contract backlog | MISSING | — | TCV minus recognised or invoiced |
| §11.1 | Renewal and expansion revenue | MISSING | — | — |
| §11 | Five-year TCV not confused with earned or collected revenue | MISSING | — | See §13 |

## §12 Financial projections

| Ref | Requirement | Status | Evidence | What is missing |
|---|---|---|---|---|
| §12.1–12.4 | Base case, profitability, three scenarios, cumulative totals | DOC-ONLY | Spec 11 tables only | A scenario model as data (year × category × scenario) with computed EBITDA and cumulative totals, checked against spec figures (42 / 97 / 171); "illustrative" label; comparison with actual contracted ARR |
| §12.2 | Separate cash-flow and accounting model before investment | NOT-SOFTWARE | — | Finance spreadsheet |

## §13 Financial and operational controls

| Ref | Requirement | Status | Evidence | What is missing |
|---|---|---|---|---|
| §13 | Separate contracted, recognised, invoiced and collected | MISSING | Contracted (TCV) and invoices and payments tables exist, with no API | Revenue recognition schedule; invoice and payment API; payment ≤ invoice check (none: `billing.payments` M04:333 has no sum or currency check); automatic paid/overdue status |
| §13 | Project budgets; contract profitability; implementation cost control | MISSING | — | Budget and cost records per contract |
| §13 | Licence renewal forecasting | PARTIAL | GA overview lists ending or in-grace licences (`apps/global-admin/src/pages/Overview.tsx:64`); Prometheus alerts (`infra/monitoring/rules/commercial.yaml`) | The `thyron_licence_*` metrics are "to be emitted" (`infra/monitoring/METRICS.md:113–115`): **the alert rules have no data source**; no forecast of renewal value |
| §13 | Infrastructure cost allocation | MISSING | — | — |
| §13 | AI and data-provider usage monitoring | PARTIAL | Per-task token budgets and monthly contracted limit (0017:14–16, 366–376); AI spend runbook | Usage not written to `usage_records`; `usage_status` view unused; `/commercial/usage` not implemented |
| §13 | Managed-services staffing budgets | MISSING | — | — |
| §13 | Procurement and subcontractor controls | PARTIAL | Partner registry with certification two-person rule (M30; `partners.test.ts`) | No subcontract approval record (§16 "major subcontracting") |
| §13 | FX exposure | MISSING | Contract currency defaults to the country's currency (0027), so contracts are not USD | No FX rates, no USD-normalised value, no exposure report |
| §13 | Receivables and payment risk | MISSING | — | Ageing; overdue job |
| §13 | Contractual liability tracking | MISSING | — | Liability cap and service-credit exposure (`sla_commitments.service_credit` is text) |
| §13 | No large government implementation without funding plan, scope and acceptance framework | MISSING | Registration gating checks licence, residency and keys, not funding (M23:183–214) | A gate before a national or sovereign registration goes live: signed SOW and acceptance-schedule documents and a funding-plan reference |

## §14 Sales channels

| Ref | Requirement | Status | Evidence | What is missing |
|---|---|---|---|---|
| §14.1 | Direct institutional procurement | NOT-SOFTWARE | — | Sales materials (Phase 3) not in the repository |
| §14.2 | Prime-contractor partnerships | PARTIAL | Partner registry, countries, engineers, certifications, support arrangements (M30, M32; `partners.controller.ts`; `apps/global-admin/src/pages/Partners.tsx`, `SupportArrangements.tsx`; `partners.test.ts`) | Built for in-country *support* partners, not prime contractors or resellers |
| §14.2 | Customer ownership and lead registration | MISSING | — | Lead or opportunity registry with the registering partner, protected period and conflict check |
| §14.2 | Revenue-sharing terms | MISSING (deliberately) | M30:31–33: "never a price, fee or revenue share"; `PROGRAMME.md:139` owner decision open | Owner decision, then revenue-share terms and calculation |
| §14.2 | Delivery responsibilities, security obligations, subcontracting permissions | PARTIAL | Arrangement scopes and support tier (M30:166–198); `agreement_reference` | No security-obligation or subcontract-permission fields; not checked against licence `partner_rights` |
| §14.2 | IP protection; non-circumvention | NOT-SOFTWARE | — | Partner agreement template |
| §14.3 | Procurement framework eligibility | MISSING | — | Register of frameworks or approved-supplier listings per country (status, expiry, lots), plus a procurement readiness pack. ISO 27001 and SOC 2 readiness maps exist (`docs/certification`) |
| §14.4 | Pilots: use cases, limited data, period, measurable criteria, evaluation, route to procurement | PARTIAL | `contract_type = pilot`; `tools/pilot/provision.ts`; `docs/pilot/README.md` (objectives, scope, duration, success criteria, exit or conversion); `docs/pilot/agreement-checklist.md`; `us-pilot.test.ts` | No pilot record in software (use cases, criteria with measured results, evaluator, decision); the shortest pilot licence is 12 months (owner question C-6); conversion is not linked |
| §14.4 | A pilot does not imply a national commitment | NOT-SOFTWARE | `agreement-checklist.md` C-2 | — |

## §15 Compliance and trust

| Ref | Requirement | Status | Evidence | What is missing |
|---|---|---|---|---|
| §15 | Lawful monitoring, provenance, evidence, role-based case access, human review, minimisation, retention, audit, authorisation, incident reporting, customer governance | BUILT+TESTED (other specs) | 0006, 0020–0022, 0028; tests 04, 16, 17, 18, 23 | Not re-audited here |
| §15 | No covert influence, fabricated identities or artificial engagement | PARTIAL | Own-communications coverage (0012); agents may not publish (0002:53) | Not audited in depth |
| §15 | Distinguish public-source from restricted personal data | BUILT-UNTESTED (here) | Personal-data flag on observations (`legal-review/03`:94) | — |

## §16 Approval authority

| Ref | Requirement | Status | Evidence | What is missing |
|---|---|---|---|---|
| §16 | Standard agency contract → commercial management | DOC-ONLY | Enum value exists (M04:11) | No mapping from `contract_type` to authority |
| §16 | Standard enterprise contract → commercial and legal | DOC-ONLY | as above | — |
| §16 | Institutional government contract → executive and legal | DOC-ONLY | as above; there is no `institutional` contract type | — |
| §16 | National contract → board or delegated | DOC-ONLY | no `national` contract type | — |
| §16 | Perpetual national licence → board | BUILT+TESTED | M04:90–104; `03_…sql` | Only checks the authority *label* the same administrator entered |
| §16 | Exclusive licence → board | BUILT+TESTED | M04:96 | same |
| §16 | IP assignment → board | MISSING | — | No IP-assignment record |
| §16 | Sovereign deployment → executive, legal and security | BUILT+TESTED | M23:211; `19_…sql:77` | same caveat |
| §16 | Major subcontracting → contract and security approval | MISSING | — | — |
| §16 | No salesperson grants perpetual, exclusive, unrestricted or transferable rights without formal approval | PARTIAL | Only `thyron_commercial_admin` writes contracts (M15:592–616) | `approved_by` is free text by the same actor; no approval records (who, role, date, evidence of board minute), no two-person rule as for partner certifications |

## §17 Dedicated systems (one by one)

| System | Status | DB | API | Staff UI | Customer UI | Tests | Missing |
|---|---|---|---|---|---|---|---|
| Customer organisations | BUILT+TESTED | 0003, 0015 | `POST/GET/PATCH /global/tenants` (TC:97–131); organisations (OC:78–147) | `Tenants.tsx` | agency and client portals | `tenants.test.ts`, `11_tenant_management.sql` | — |
| Contracts | BUILT+TESTED | M04:5; lifecycle M15:457–487 | TC:151–186; customer read OC:315–325 | GA-C:347 | none | `11_…sql:218–227`; `commercial.test.tsx` | Customer screen; contract value lines |
| Amendments | PARTIAL | M04:27 | **none** (signed terms "change only by amendment", M15:476, but no amendment can be recorded) | none | none | none (C-008 untested) | API and UI; effective-date application of entitlement or value changes |
| Licence entitlements | BUILT+TESTED (record) / PARTIAL (enforcement) | M04:107 | `GET/PUT /global/licences/{id}/terms` (TC:229–280) | GA-C:191 | none | `us-pilot.test.ts` | Enforcement of users, accounts, API rate, data limits, jurisdictions |
| Perpetual licence records | BUILT+TESTED | M04:63–89 | TC:188–226 | GA-C:126 | read only via API | `03_…sql`; `release-tools/test/licence.test.ts` | Fee; maintenance link |
| Subscription periods | BUILT+TESTED | term rules; grace M24 | as above | GA standing | — | `21_licence_grace.sql` | Renewal chain (new licence ← old) |
| Maintenance periods | PARTIAL | M04:163 | **none** | none | none | none | Everything above the table; C-003 |
| Module activation | BUILT+TESTED | M04:128; M15:521 | TC:283–335; customer OC:337 | GA-C:367 | portals gate on it (`client-portal/src/app/session.tsx:62`; `agency-portal/src/app/Session.tsx:50`) | `tenants.test.ts:208–229` | — |
| Deployment registrations | BUILT+TESTED | M04:177; M23 | `registrations.controller.ts`; customer read `portability.controller.ts:56–66` | `Registrations.tsx` | none | `19_…sql`; `deployments-portability.test.ts` | — |
| Usage limits | PARTIAL | M04:199–241 | **none** (OAS `getUsageStatus` not implemented) | none | none | none | Write `usage_records` from metering; API; alert at `alert_threshold_pct` (C-006 untested) |
| Invoices and payments | PARTIAL | M04:295–341 | **none** | none | none | milestone gating only (`03_…sql:46–58`) | Invoice and payment API; numbering; tax; status jobs; receivables |
| Renewal alerts | PARTIAL | M04:271 (never written) | none | client-side list (`Overview.tsx:64`; 90 days, `licence.ts:11`) | none | `licence.test.ts` (client rule) | Job that creates and closes `renewal_alerts`; exporter for `thyron_licence_*` metrics |
| Contract milestones | PARTIAL | M04:243 | **none** (OAS has 2 operations, not implemented) | none | none | `03_…sql:46–58` | API, UI, customer acceptance screen with role check, percentage-sum rule |
| SLA commitments | PARTIAL | M04:260 | none | none | none | none | API, UI; link to SLOs (`infra/monitoring/slos`) and service-credit computation |
| Customer data export and termination | BUILT+TESTED (API) | M23:396–578; 0028 tenant deletions | `portability.controller.ts:86–165`; `tenant-deletions.controller.ts:65–200` | **no tenant-deletion screen** in global-admin | `client-portal/src/screens/Settings.tsx:87` | `deployments-portability.test.ts:171–272`; `tenant-deletion.test.ts`; `23_verified_deletion.sql` | Staff screen for exit and deletion; contract termination does not start the exit workflow |
| Perpetual ≠ auto-expiring subscription | BUILT+TESTED | M04:80; M24:20–27 | — | — | — | `03_…sql`; `licence.test.ts` | — |

§17 roadmap phases:

| Phase | Status | Notes |
|---|---|---|
| 1 Pricing, licensing, templates | DOC-ONLY | No templates |
| 2 Billing and entitlements | PARTIAL | See table above |
| 3 Sales materials | MISSING | — |
| 4 Procurement documentation | PARTIAL | `docs/certification`, `docs/legal-review` |
| 5 Partner agreements | PARTIAL | Registry built; agreements are references only |
| 6 Sovereign and government acceptance package | PARTIAL | `tools/sovereign-install`; `release-evidence` |
| 7 Revenue recognition, profitability, forecasting | MISSING | — |

## §18 Final policy

| Area | Status | Notes |
|---|---|---|
| Proprietary; IP retained | PARTIAL | No LICENSE or NOTICE file |
| Markets and buyers | BUILT | `tenant_type` |
| Three deployment models | BUILT+TESTED | — |
| Subscription and perpetual | BUILT+TESTED | — |
| Customer data owned by the customer | BUILT+TESTED | Export and deletion |
| National licensing individually negotiated | NOT-SOFTWARE | — |
| Enterprise annual and multi-year | BUILT+TESTED | Licence terms |
| Agency annual partner and workspace licensing | PARTIAL | Workspace entitlements, no client cap |
| Maintenance separate or included by tier | MISSING | No tier rule |
| Implementation separately scoped | PARTIAL | Milestones only |
| Managed services separate | MISSING | — |
| Sovereign separately priced | DOC-ONLY | — |
| 1/3/5 years | BUILT+TESTED | Licence |
| Three scenarios | DOC-ONLY | — |
| Own-mention add-on (D-14) | BUILT+TESTED | 0011; `08_own_mention_addon.sql`; `admin.controller.ts:326–360`; price O-16 open |

## Spec 16 Group ecosystem

| Ref | Requirement | Status | Evidence | What is missing |
|---|---|---|---|---|
| 16 §1–2 | Proposed group (parent and three sibling products) and their use | DOC-ONLY (by design: proposal) | ADR-0014 "Proposed (owner decision required)" | Owner decision |
| 16 §3 | THYRON keeps its own database, security boundaries, agreements and policies; customers have no access to group systems | BUILT (by absence) | No code or configuration refers to any group product (search over the repository excluding `.git` finds none) | — |
| 16 §4 | Deployable without group systems (sovereign and customer-operated) | BUILT+TESTED | Offline install and licence (`tools/sovereign-install`, `release-tools`) with no group dependency | — |

---

## Prioritised gaps and proposed builds

### P1: core to selling and operating

1. **Implement the three contract operations that are declared but missing, and make the contract test two-way.**
   - Operations: `GET /commercial/usage`, `GET /commercial/milestones`, `POST /commercial/milestones/{id}/acceptance`.
   - Add a test that fails when an OAS operation has no route, or that keeps an explicit, owner-visible allow-list.
   - Restrict acceptance to the tenant owner or a named customer approver role, enforced in the database. Record the acceptor's membership id, not free text.
2. **Staff commercial API and admin screens for every §17 table that has none**: amendments, contract documents, maintenance periods, usage limits, milestones, SLA commitments, invoices, payments.
   - Each needs staff routes under `/global/...` with audit and outbox events, and a section in `GA-C`.
   - Grant `thyron_commercial_admin` on `contract_documents`; it is missing from M15:604.
   - Amendments: `effective_at`, plus structured changes (value, term, entitlement) applied on that date (C-008).
3. **Money on licences and pricing guidance.**
   - Add an `annual_fee_minor` or `licence_fee_minor` with currency to licences.
   - Add `fee_minor` and a computed base to maintenance periods.
   - Validation that warns, and needs a recorded approval note:
     - perpetual fee outside 3–5× the equivalent annual subscription;
     - maintenance outside 18–22% of the perpetual fee.
   - Tie maintenance to entitlements: a perpetual licence with no current maintenance period stays valid, but its update and support entitlement is withheld, in the licence file and in the API (C-003).
4. **Invoices, payments and the separation of §13.**
   - Invoice API with numbering and status jobs (overdue, paid when payments cover the amount).
   - Payment checks: same currency, sum ≤ invoice.
   - A `revenue_schedule` table (recognised by period).
   - One reporting view per contract: contracted (TCV), recognised, invoiced, collected, backlog.
5. **Enforce the §16 approval matrix.**
   - Add `institutional` and `national` contract types, or a `contract_scope` column.
   - A database mapping from type or scope to the minimum authority.
   - `commercial.approvals` records: authority, approver name and role, decision reference such as a board minute, date.
   - Signing needs an approval at the required authority from a person other than the drafter (two-person rule, as for partner certifications).
   - Extend to IP assignment and major subcontracting.
6. **Enforce the licence capacity fields.**
   - Membership and invitation count against `institutional_users`.
   - Connected accounts against `connected_accounts`.
   - A per-tenant API rate limiter from `api_requests_per_minute`.
   - `jurisdictions` checked against the tenant's environment and registration locations.
   - Require a terms row before a licence's modules can be enabled.
   - Write `usage_records` from metering so `usage_status` and its alerts work (C-006). Add the missing tests, including the AI-token monthly limit.
7. **Renewal alerts in operation.**
   - A scheduled job that creates and closes `renewal_alerts` (lead time per ADR-0037, 90 days proposed).
   - Return `standing` from the licence API.
   - The commercial exporter for the `thyron_licence_*` metrics that `infra/monitoring/rules/commercial.yaml` already expects (C-011).
8. **Contract document templates for the 14 documents of §9.1**, for counsel review (NOT-SOFTWARE content, but needed to sell).
   - A per-contract-type required set checked before `signed`, for example: programme needs MSA, SLA, SOW, implementation and acceptance schedule, DPA, security and residency schedule, exit schedule.
   - Upload with hash through the API.

### P2: needed for programme delivery, partners and reporting

9. **Pricing catalogue as versioned data**: §5.1–5.5, §6, §7 and §8 bands, labelled "proposed".
   - A staff screen.
   - An out-of-band check when recording contract value lines.
   - Resolve R-12 (ADR-0012) first.
10. **Contract value lines and a programme allocation** (§9.3). Add a 7-step milestone template (§9.4) with a sum ≤ 100% rule, and ACV/TCV derived from the lines.
11. **Implementation-project and managed-service records.**
    - Project: scope, deliverables, dependencies, responsible parties, change requests, warranty end.
    - Managed service: service line, coverage hours, staffing, incident volume cap, SLA link.
12. **SLA commitments linked to SLOs and service credits**, with a monthly SLA report per contract.
13. **Financial metrics views**: ARR, ACV, TCV, renewal rate, perpetual revenue, maintenance attachment, concentration (top-N share of ARR), backlog, renewal and expansion. Add a finance dashboard in global-admin.
14. **FX**: a rates table, a USD-normalised value on contracts and invoices, and an exposure report by currency.
15. **Termination workflow and staff exit screen.**
    - A tenant-deletion and exit screen in global-admin.
    - Contract termination opens the exit case and offers the export (API exists).
16. **Funding or acceptance gate (§13)**: a national or sovereign registration cannot go live without the SOW and implementation-acceptance documents and a funding-plan reference.
17. **Partner commercial terms (§14.2)**, after the owner decision (`PROGRAMME.md:139`): lead registration (partner, customer, protected period, conflict check), revenue-share terms, subcontract permissions checked against licence `partner_rights`.
18. **Pilot record (§14.4)**: use cases, limited modules and data, operating period, acceptance criteria with measured results, evaluator, decision (convert / extend / end), link to the successor contract. Owner decision on pilot licence terms shorter than 12 months.
19. **No-training attestation**: per AI provider in the global registry (no training, retention, location); the gateway refuses providers without one for tenant data (§10.4, NFR-PR-05).

### P3: completeness

20. **Financial scenario model** (§12) as data, with a check test reproducing 42 / 97 / 171 and the EBITDA table, compared to contracted ARR.
21. **IP schedule records** (§10.3) per custom-development deliverable; escrow records (§10.5).
22. **Procurement framework register** (§14.3) and a procurement and sales material pack (Phases 3–4).
23. **LICENSE and NOTICE file and proprietary headers**; a trademark register entry (§10.1, 15 §1).
24. **Market attribute** (government, enterprise, agency) on tenant types for reporting (§1.1); a check that licence edition matches tenant edition.
25. **Customer-facing commercial screen** in client and agency portals: contracts, licences, standing, milestones to accept, invoices. Today the customer sees entitlements only, as gating.
26. **Group ecosystem**: none until ADR-0014 is decided. Keep the "no dependency" property under test (for example, a source rule that forbids group product endpoints).
