# THYRON partner portal (M21)

Engineers of THYRON-certified partners (the partner programme, M15) read their own organisation's certifications, the
countries it serves and the deployments it supports. Read-only; no commercial terms; no customer data.

## Why a separate application

Partners are neither customers nor THYRON staff: their records are in the global control plane (`partners.*`), which the
customer portals never read, and the staff console is for THYRON's own people on its internal network only. A small
application of its own keeps both boundaries: partners sign in through **their own** sign-in service (an OIDC issuer
separate from the customers' and staff's: `PARTNER_OIDC_ISSUER`, `PARTNER_OIDC_AUDIENCE`, `PARTNER_OIDC_JWKS_URI` on the
API), and the API answers `GET /api/v1/partner-portal/overview` through the narrow, read-only database role
`thyron_partner_portal` (migration 0056), which sees only the signed-in engineer's partner.

## Running

`/config.json` next to the build names the API and the partners' sign-in service (`apiBaseUrl`, `issuer`, `clientId`,
`audience`), as for the other applications. Nothing is compiled in.

```bash
npm run dev -w @thyron/partner-portal     # http://127.0.0.1:4178
npm test -w @thyron/partner-portal
npm run build -w @thyron/partner-portal
```

The API answers 404 while the partner sign-in is not configured, and 403 `partners.portal_access_required` for an account
that is not an active engineer of an onboarding or active partner.
