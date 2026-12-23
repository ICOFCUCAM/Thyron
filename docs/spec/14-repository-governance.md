# 14 — Repository and development governance

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-14 |
| Version | 1.1 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-23 |

---

## 1. Repository structure (source F, engineering baseline)

A monorepo, with clearly separated applications, services, workers, packages, database, infrastructure, tests and documentation.

```text
thyron/
├── apps/
│   ├── web/
│   ├── global-admin/
│   ├── agency-portal/
│   ├── client-portal/
│   └── mobile/
│
├── services/
│   ├── identity/
│   ├── global-control/
│   ├── national-config/
│   ├── organisation/
│   ├── tenant/
│   ├── accounts/
│   ├── ai-orchestrator/
│   ├── content/
│   ├── editorial/
│   ├── publishing/
│   ├── intelligence/
│   ├── analytics/
│   ├── compliance/
│   ├── billing/
│   └── notifications/
│
├── workers/
│   ├── ai/
│   ├── media/
│   ├── publishing/
│   └── analytics/
│
├── packages/
│   ├── contracts/
│   ├── shared-types/
│   ├── permissions/
│   ├── platform-connectors/
│   ├── ai-sdk/
│   ├── audit-sdk/
│   └── observability/
│
├── database/
│   ├── migrations/
│   ├── schemas/
│   ├── seeds/
│   └── tests/
│
├── infrastructure/
│   ├── terraform/
│   ├── kubernetes/
│   ├── cloud/
│   ├── private/
│   └── hybrid/
│
├── tests/
│   ├── unit/
│   ├── integration/
│   ├── e2e/
│   ├── security/
│   └── load/
│
└── docs/
    ├── architecture/
    ├── api/
    ├── database/
    ├── security/
    ├── compliance/
    └── operations/
```

Editor's proposal (R-10): add `services/commercial/` for contracts, licences and entitlements, unless the owner prefers to extend `services/billing/`.

Source C's earlier structure is in the [appendix](appendix-superseded.md#8-baseline-10-repository-structure-source-c). F adds `global-control`, `organisation`, `notifications`, `audit-sdk`, `tests/unit`, `infrastructure/hybrid` and `docs/database`, splits the admin apps into `global-admin` and `agency-portal`, and renames `infrastructure/private-deployment` to `infrastructure/private` and `packages/api-contracts` to `packages/contracts`. Source C's `docker` folder is not in F's tree; container builds live with each app and service.

This specification set (`docs/spec/`) becomes the content of `docs/architecture/` when the code repository is created.

### 1.1 The repository as built (2026-12-23)

The tree above is source F's baseline. The repository as it stands on 2026-12-23 (M17 merged, M18 in progress) is below; the gap audit ([operations-website §4](../audit/2026-12-23/operations-website.md)) asked for it to be shown. Differences from the baseline are not approved deviations: they are listed for the owner, and the stack differences are recorded in [05 §2.0](05-technical-architecture.md#20-as-built-stack-deviations-pending-owner-decision-gap-audit-2026-12-23).

```text
thyron/
├── apps/                      Vite + React single-page applications
│   ├── client-portal/         customer portal (PWA, M15)
│   ├── agency-portal/         agency and multi-client portal (PWA)
│   └── global-admin/          THYRON staff console
│                              (apps/web, the public website: M18 in progress)
├── services/
│   ├── core-api/              NestJS modular monolith: every domain module of the baseline's
│   │                          services/ (identity, global, national, organisation, accounts, ai,
│   │                          content, publishing, intelligence, analytics, compliance, portability,
│   │                          events, metrics...) and the workers (AI, publishing, collectors) in src/
│   └── hybrid-link/           link between the two planes of a hybrid deployment (private CA, mTLS gateway, agent)
├── packages/
│   ├── contracts/             OpenAPI contract and tools (verify_case_export.py)
│   ├── audit-sdk/
│   ├── observability/
│   ├── release-tools/         signed release bundles, offline licence files, sovereignty kit
│   ├── ui/                    design system: tokens, accessible React components, bindings of web-core
│   └── web-core/              typed API client, OIDC sign-in, locale and formatting (no React)
├── database/
│   ├── migrations/            0001–0032, 0034, 0039 on this date (M18 adds more)
│   ├── scripts/               reset-db.sh
│   └── tests/                 SQL test files, run.sh, restore_check.sh, fixtures/
├── infra/                     (the baseline calls it infrastructure/)
│   ├── terraform/             environments/, modules/, deployments/, national_data_plane/
│   ├── k8s/                   base/, components/, overlays/, platform/
│   ├── docker/  identity/  migrate/  monitoring/  web/  tools/
│   └── test-site/             the hosted test site
├── tools/                     assurance, dev-idp, idp-conformance, pilot (country files),
│                              rehearsal, release-gates, sovereign-install, supply-chain
├── tests/
│   ├── e2e/                   Playwright
│   ├── load/                  k6 and seeds
│   └── reliability/
│                              (unit and integration tests live with each app, service and package)
├── release-evidence/          evidence for the release gates (README only until a release)
├── reference/                 reference material, not product code
├── docs/
│   ├── spec/                  this specification set (the baseline's docs/architecture/)
│   ├── architecture/  audit/  certification/  device-testing/  identity/  intelligence/
│   ├── legal-review/  partners/  pilot/  platforms/  runbooks/
│   └── BRAND.md, NAME-CLEARANCE.md
└── .github/workflows/
```

Not present compared with the baseline: separate `services/*` deployments (one modular service instead, as 05 §2.1 allows), `workers/` (the workers run in `core-api`), `apps/web` and `apps/mobile` (the website is M18 in progress; mobile is the installable PWA, 05 §3.1), `packages/shared-types`, `permissions`, `platform-connectors`, `ai-sdk` (their code is in `core-api` and `web-core`), `database/schemas` and `seeds` (fixtures in `database/tests/fixtures`), `tests/unit`, `tests/integration` and `tests/security` (kept with each component).

---

## 2. Development rules (source C)

1. Every service must have documented ownership and boundaries.
2. All database changes must be version-controlled migrations.
3. API contracts must be documented before implementation.
4. Every feature must have automated tests.
5. No direct database manipulation between services.
6. All AI actions must be permission-controlled.
7. No production credentials in development environments.
8. No feature is considered complete without acceptance evidence.
9. Every release must have a rollback procedure.
10. Core platform functionality must not depend on one particular AI provider.

Testing tools (source F): Jest for unit and integration tests, Playwright for end-to-end tests, k6 for load tests.
