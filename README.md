# THYRON

**Institutional Intelligence Infrastructure**

*Intelligence Before Impact.*

THYRON is a global institutional intelligence company. It helps organisations understand emerging threats, keep situational awareness, and coordinate informed responses.

- Brand identity and positioning: [`docs/BRAND.md`](docs/BRAND.md)
- Platform specification (architecture, commercial model, licensing, financial plan): [`docs/spec/`](docs/spec/README.md)
- Pre-launch checks (trademark, domains, language): [`docs/NAME-CLEARANCE.md`](docs/NAME-CLEARANCE.md)

## Code

| Path | What it is |
|---|---|
| [`database/`](database/README.md) | PostgreSQL 16 migrations and their security test suite |
| [`packages/contracts/`](packages/contracts/README.md) | OpenAPI 3.1 contract and event schemas |
| `packages/observability/` | Logging with secret redaction, request ids, OpenTelemetry tracing |
| `packages/audit-sdk/` | Writes to the tamper-evident audit log |
| `services/core-api/` | The core API: OIDC sign-in, request context, memberships ([ADR-0024](docs/spec/adr/0024-core-api-modular-monolith.md)); the global control plane for THYRON staff ([ADR-0025](docs/spec/adr/0025-global-control-plane-staff-access.md)); the national configuration engine ([ADR-0026](docs/spec/adr/0026-national-configuration-engine.md)) |
| [`tools/dev-idp/`](tools/dev-idp/README.md) | Development sign-in provider (OIDC, PKCE): local development and tests only |
| [`tests/e2e/`](tests/e2e/README.md) | End-to-end browser tests (Playwright, axe-core) and the NFR-AV-05 synthetic check |
| [`infra/`](infra/README.md) | Terraform, Kubernetes manifests and images, including the web application image (`infra/web`) |

Run the tests locally (Node 22 and a PostgreSQL 16 superuser in the libpq variables `PGHOST`, `PGPORT`, `PGUSER` and `PGPASSWORD`):

```bash
npm ci
```

```bash
npm run typecheck && npm run build && npm test
```

```bash
npm run db:test && npm run test:integration
```

Health probes are `GET /health/live` and `GET /health/ready`. The API is served under `/api/v1`.
