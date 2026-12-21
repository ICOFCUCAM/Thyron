# 14 — Repository and development governance

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-14 |
| Version | 1.1 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-21 |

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
