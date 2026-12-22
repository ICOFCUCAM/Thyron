# ADR-0038: User applications: three web applications on one foundation, every country's formats from data, and the API as the only authority (M13)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (owner decision D-27, 2026-12-22; implemented in M13) |
| Date | 2026-12-22 |
| Reconciliation item | — |
| Deciders | THYRON owner (D-27), on THYRON engineering's proposal |

## Context

Until M13, THYRON was an API with no screens. The owner adopted M13 (D-25) to build the applications named in [05 §3.1](../05-technical-architecture.md). THYRON is a global platform: the screens must work in any country's language, script direction and formats, and nothing may default to one country.

The work ran in two phases with agents on separate branches, and each branch was merged after review. Phase 1 built the foundation and the browser plumbing. Phase 2 built three applications.

## Decision

1. **One foundation for every application.**
   - **`packages/web-core`**, with no user-interface code:
     - a typed API client generated from the contract. It unwraps the envelope, turns problems into typed errors, and follows cursor pagination. It retries only safe requests, and requests that carry an `Idempotency-Key`. It never logs a token.
     - browser sign-in by OpenID Connect with PKCE. Tokens are held in memory only and renewed before they expire. When the API asks for a second factor (`auth.mfa_required`), the user signs in again with one.
     - runtime configuration read from `/config.json` at start-up, so one build serves every deployment.
     - language, direction, time zone and currency from the national environment and the user's choice, with formatting on the browser's `Intl` and ICU message catalogues. English is only the fallback catalogue.
   - **`packages/ui`**, the design system:
     - accessible React components that work right to left: forms bound to problem details, tables with cursor pagination, dialogs, live announcements, and a confirm step that asks for a reason;
     - a provisional neutral theme, pending the owner's palette and typography (BRAND.md). A new theme replaces it without touching components, and must pass the contrast test.
2. **The browser reaches the API only from listed origins.**
   - Each deployment lists its web origins (`WEB_ALLOWED_ORIGINS`). An empty list admits no browser.
   - Only the methods and headers in the contract are allowed. No credentials mode is used: tokens are bearer tokens, never cookies.
   - API responses are never cached, can't be framed, and carry a deny-all content security policy.
   - Each application is one static image, configured at deployment time. Its content security policy allows no inline script or style, and connects only to the API and the identity provider.
3. **Three applications** (`apps/`), each wired only to routes in the contract:
   - **The client portal:**
     - a dashboard;
     - the editorial studio: drafts, versions and comparison, AI drafts marked for human review with their disclosure, review requests, and decisions bound to the exact version;
     - corrections and withdrawal;
     - publishing, with an `Idempotency-Key` reused across retries;
     - accounts, analytics and reports;
     - incidents, compliance and settings;
     - the owner's data export.
   - **The agency portal:**
     - a dashboard across clients and workspaces;
     - organisation structure;
     - people and invitations, where nobody grants more than they hold;
     - an account manager, including registration of many accounts with all or none accepted;
     - a campaign calendar by day, week or month that works by keyboard and screen reader;
     - analytics.
   - **The staff console**, for THYRON staff only:
     - deployments with heartbeat;
     - countries and national environments, with jurisdictions and draft rules. The author of a draft is never offered its approval, and activation shows why it is blocked;
     - the registries;
     - customers, contracts in the environment's currency, licences with their standing, and entitlements;
     - deployment registrations, with their problem codes.

     It runs only on THYRON's internal instance, behind the staff identity provider and an internal-only network policy. It is never part of a customer deployment.
4. **The API stays the only authority.** Navigation is shown or hidden from the roles and modules in the contract (`x-thyron-roles`, `x-thyron-module`), checked against it by tests. Every action is still decided by the API, and a refusal shows its problem code and request id.
5. **Development sign-in is for development and tests only.**
   - `tools/dev-idp` refuses to start without an explicit flag, or in production.
   - It listens only on the local machine, generates its key at start-up, and accepts only S256 PKCE.
   - It refuses a reused code or refresh token.
   - Production identity providers are chosen by the owner and by each customer.
6. **What is tested on every change:**
   - unit tests for each package and application, with requests faked at the API client;
   - browser tests against the real API, database and development sign-in, including the flow from draft to review, approval, publication and analytics, and the staff two-person approval;
   - the automated accessibility check (axe, WCAG 2.2 AA) with no serious or critical findings on any screen, in English and in Arabic, right to left;
   - source scans that fail on any compiled-in country, currency, language, time zone or region, on hard-coded text, inline style or token storage, and on the old product name.

## Consequences

- **Customers and staff can use THYRON through screens**, in any language the platform has a catalogue for (English, French and Arabic today), in each country's formats.
- **Gaps the applications found in the API** (listed in each app's README):
  - customers can't read their national environment's languages, time zones and currency, so the apps use the browser's regional settings until they can;
  - there is no route for a user's preferences;
  - tenant owners can't read publishing jobs or analytics;
  - publishing jobs can't be filtered by item, date, account or workspace;
  - memberships carry no names, and invitations can't be resent;
  - there is no staff "who am I" route, operator directory, licence standing field, staff export overview or single-customer read;
  - some list responses are described in the contract as one object while the API returns an array.
- **Restoring a session after a reload is not built.** Tokens live only in memory, so a reload asks the user to sign in again.
- **Not built yet:**
  - the intelligence screens (monitoring, cases and evidence; ADR-0032/0033);
  - the public `web` application and mobile access;
  - splitting the applications into smaller downloads, which would speed up loading;
  - an internal overlay that deploys the staff console.
- **Decisions for the owner:**
  - the brand palette, typography and logo;
  - whether tenant owners read jobs and analytics;
  - the production identity providers.

## Alternatives considered

- **A CSS framework or component library.** Rejected: logical properties for right-to-left, a replaceable brand theme and a strict content security policy are simpler with design tokens the project owns.
- **Tokens in browser storage, or a cookie session through a server-side gateway.** Rejected for now: memory-only tokens keep no secret at rest in the browser. A gateway may come later for silent restore after a reload.
- **One application with every area.** Rejected: staff screens must never ship to customer deployments.

## References

- [`packages/web-core/README.md`](../../../packages/web-core/README.md), [`packages/ui/README.md`](../../../packages/ui/README.md)
- [`apps/client-portal/README.md`](../../../apps/client-portal/README.md), [`apps/agency-portal/README.md`](../../../apps/agency-portal/README.md), [`apps/global-admin/README.md`](../../../apps/global-admin/README.md)
- [`tools/dev-idp/README.md`](../../../tools/dev-idp/README.md), [`tests/e2e/README.md`](../../../tests/e2e/README.md), [`infra/web/`](../../../infra/web/), [`.github/workflows/web.yml`](../../../.github/workflows/web.yml)
- [05 §3.1](../05-technical-architecture.md), [08](../08-security.md), [20](../20-non-functional-requirements.md), [ADR-0025](0025-global-control-plane-staff-access.md), [ADR-0026](0026-national-configuration-engine.md), [ADR-0027](0027-tenant-management-and-membership-authority.md)
