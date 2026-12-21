# 14 — Repository and development governance

[← Specification index](README.md)

Source: C.

A monorepo initially, with clearly separated applications, services, libraries and infrastructure.

## 1. Suggested structure

```
thyron/
│
├── apps/
│   ├── web/
│   ├── admin/
│   ├── client-portal/
│   └── mobile/
│
├── services/
│   ├── identity/
│   ├── tenants/
│   ├── national-config/
│   ├── accounts/
│   ├── ai-orchestrator/
│   ├── content/
│   ├── editorial/
│   ├── publishing/
│   ├── intelligence/
│   ├── analytics/
│   ├── compliance/
│   ├── billing/
│   └── commercial/          (editor's addition: contracts, licences, entitlements)
│
├── workers/
│   ├── ai-workers/
│   ├── publishing-workers/
│   ├── media-workers/
│   └── analytics-workers/
│
├── packages/
│   ├── shared-types/
│   ├── api-contracts/
│   ├── permissions/
│   ├── platform-connectors/
│   ├── ai-sdk/
│   └── observability/
│
├── infrastructure/
│   ├── kubernetes/
│   ├── terraform/
│   ├── docker/
│   ├── cloud/
│   └── private-deployment/
│
├── database/
│   ├── migrations/
│   ├── schemas/
│   ├── seeds/
│   └── tests/
│
├── docs/
│   ├── architecture/
│   ├── security/
│   ├── compliance/
│   ├── api/
│   └── operations/
│
└── tests/
    ├── integration/
    ├── e2e/
    ├── load/
    └── security/
```

## 2. Development rules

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
