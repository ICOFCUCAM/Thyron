# THYRON staff console (`@thyron/global-admin`)

The global control plane for **THYRON staff** (docs/spec/05 §3.1; ADR-0025,
ADR-0026, ADR-0027, ADR-0035, ADR-0037). Customers never use it. It runs only on
THYRON's internal instance and signs in at THYRON's **staff** identity provider
(core-api `PLATFORM_OIDC_*`), never a customer issuer.

THYRON is a global platform: nothing about a country, currency, language, time
zone or region is compiled in. Every value comes from the API (a national
environment's configuration package) or from the browser; the source-scan test
(`test/source-rules.test.ts`) enforces it. Ghana is used as the worked example in
tests and fixtures only.

## What it does

| Screen | Roles | API operations (contract `packages/contracts/openapi/thyron-api-v1.yaml`) |
| --- | --- | --- |
| Overview (`data-synthetic="dashboard-ready"`) | all | `GET /global/monitoring/deployments`, `/global/countries`, `/national/environments`, `/global/tenants`, `/global/licences`, `/global/deployment-registrations` |
| Countries and national environments | super, operator, national | `GET/POST /global/countries`, `PATCH /global/countries/{id}`, `GET/POST /national/environments`, `GET /global/language-packs` |
| National environment (configuration, jurisdictions, profiles, availability, history, activation) | super, operator (read), national | `GET/PATCH /national/environments/{id}`, `GET …/package`, `POST …/activate`, `POST …/status`, `GET/POST …/jurisdictions`, `GET/POST …/rules`, `PATCH …/rules/{p}`, `POST …/rules/{p}/submit|review|withdraw`, `PUT …/platforms/{id}`, `PUT …/modules/{id}`, `GET …/configuration-versions`, `GET /global/deployments` |
| Registries (modules, connectors, versions, deployments) | super (write), operator (deployment maintenance) | `GET/PATCH /global/modules`, `GET/POST/PATCH /global/platforms`, `GET/POST/PATCH /global/versions`, `POST /global/versions/{id}/release`, `GET/POST/PATCH /global/deployments` |
| Customers (onboarding, vetting, status) | super (write), operator, commercial | `GET/POST /global/tenants`, `PATCH /global/tenants/{id}` |
| Customer commercial (contracts, licences, terms, entitlements) | commercial | `GET/POST/PATCH /global/contracts`, `GET/POST/PATCH /global/licences`, `GET/PUT /global/licences/{id}/terms`, `GET/POST /global/entitlements`, `POST /global/entitlements/{id}/switch` |
| Deployment registrations | commercial | `GET/POST /global/deployment-registrations`, `GET/PATCH …/{id}`, `GET …/{id}/changes` |
| Partners (registry, countries served, named engineers, certification records, partner log, certifications expiring) — M15, [docs/partners/PROGRAMME.md](../../docs/partners/PROGRAMME.md) | super (write), operator, commercial (agreement reference), national (its country's partners) | `GET/POST /global/partners`, `GET/PATCH …/{id}`, `PUT …/{id}/agreement`, `PUT …/{id}/countries/{countryId}`, `GET/POST …/{id}/engineers`, `PATCH /global/partner-engineers/{id}`, `GET …/{id}/changes`, `GET/POST /global/partner-certifications`, `POST …/{id}/issue|suspend|reinstate|revoke|withdraw|renew`, `GET /global/partner-certification-expiry`, `POST …/run` |
| Support arrangements (in-country support, cover flags) — M15 | commercial (write), super, operator, national (its environment) | `GET/POST /global/support-arrangements`, `GET/PATCH …/{id}` |

Rules the console follows:

- **MFA**: a session without a second factor (or an API answer `auth.mfa_required`) stops at a step-up page.
- **Reasons**: every change the API records with a reason asks for one (at least 5 characters).
- **Second person**: a jurisdiction profile under review is shown as pending; its author is never offered the approval (the API also refuses it with `national.second_person_required`).
- **Partner certifications**: issuing and reinstating need a second super administrator; the console shows the API's `partner.second_person_required`. Commercial terms of partners are never entered (owner decision open): only the agreement's reference and state.
- **Activation** of a national environment is disabled, with the reasons and codes, until an approved data-protection profile is in force and the country is supported.
- **Currency**: a contract's currency is never chosen; the API takes the customer's national environment currency.
- **Refusals** show the problem code, the server's explanation and the request id.
- **Role**: there is no staff "who am I" route, so the role is found by probing read operations (`src/app/access.ts`); it only shapes navigation, the API decides.

## Scripts

```sh
npm run dev -w @thyron/global-admin        # Vite on 127.0.0.1:5174 (copy config.example.json to public/config.json)
npm run typecheck -w @thyron/global-admin
npm test -w @thyron/global-admin           # vitest, fetch mocked at the API client
npm run build -w @thyron/global-admin      # dist/, served by infra/web
```

End-to-end (real core-api, PostgreSQL and the development staff sign-in provider):

```sh
npm run build -w @thyron/global-admin
cd tests/e2e && npx playwright test -c playwright.global-admin.config.ts --trace off
```

The staff fixtures are `tests/e2e/fixtures/staff/staff.sql`; the staff test users are
`tools/dev-idp/staff-users.json` (`staff|super-a`, `staff|super-b`, `staff|operator`,
`staff|commercial`, `staff|national-gh`, and `staff|super-no-mfa` without a second factor).

## Deployment

`infra/k8s/components/global-admin/` is a copy of the web component with its own
name, image, configuration (staff issuer, client `thyron-global-admin`) and a
network policy admitting only the internal ingress namespace. It is wired into
no customer overlay.

Screenshots: `docs/screenshots/` (overview, national environment, pending approval).
