# THYRON Public API (v1 preview)

The public API lets a customer's own systems (a SIEM, a dashboard, a case board) read a small part of one workspace with a
**workspace API key**, without a person's sign-in. It is a **preview**: read-only, small, and off until the country's
configuration switches it on (D-43). The reference is generated from the contract:
[PUBLIC-API-REFERENCE.md](PUBLIC-API-REFERENCE.md), from
[`thyron-public-api-v1.yaml`](../../packages/contracts/openapi/thyron-public-api-v1.yaml). The SDKs (TypeScript and Python)
are generated from the same document: [packages/contracts/sdk](../../packages/contracts/sdk/README.md).

## What a key can read (the first scope)

| Scope | Operation | What it returns |
|---|---|---|
| `alerts:read` | `GET /api/v1/public/alerts` | Alerts of the workspace: id, module, severity, title, status, times |
| `incidents:read` | `GET /api/v1/public/incidents` | Incidents: number, title, severity, category, status, times |
| `cases:read` | `GET /api/v1/public/cases` | Cases' **metadata** only: number, type, classification, status, times. Never a title, party or evidence, and never confidential or secret cases (the database decides, `intelligence.api_case_metadata`) |
| `publications:read` | `GET /api/v1/public/publications` | Publishing jobs' status: queued, started, completed, failed, ambiguous, cancelled, with times |

Nothing in the preview writes. Every list is paged by cursor (`cursor`, `limit` up to 200) and may be filtered by `status`.

## Keys

- A workspace's administrator (`client_admin`) or the tenant owner creates a key in **Integrations → API keys**
  (`POST /api/v1/integrations/api-keys`), for one workspace, with one or more scopes, an optional expiry (at most a year)
  and an optional rate limit lower than the licence's.
- The key (`thyk_…`) is **shown once**. THYRON stores only its SHA-256 hash and a short prefix to recognise it in lists.
- **Rotate** gives a new key with the same scopes; the old one keeps working for a grace period (default 24 hours, 0 to end it
  at once). **Revoke** ends a key at once, with a reason. A key's scopes never change: make a new key instead.
- A key is not a person: it cannot call any other part of the API, and a person's token cannot call the public API.
- Every create, rotation and revocation is audited. `last_used_at` shows when a key was last used.

## Rate limits

The licence's request rate (`commercial.api_rate_limit`, the existing rate-limit registry) applies to every request of the
tenant, keys included. A key's own `rate_limit_per_minute`, when lower, is counted separately for that key. Answers carry
`RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`; a refused request is `429 request.rate_limited` with
`Retry-After`.

## Switching it on

The public API is off by default. A national administrator switches it on per country in the national configuration:
`feature_switches.public_api = true` (a configuration change with a reason, like any other). While it is off, no key can be
made and every existing key is refused (`401`). The workspace administrator then decides which keys exist.

## Versioning policy

- **Version in the path.** The public API is `/api/v1/public/…`; `Thyron-Api-Version` names the exact version on every answer
  (now `1.0.0-preview`).
- **Preview.** While the version ends in `-preview`, operations and fields may still change, with at least **30 days'** notice
  in the release notes and a `Deprecation` header on the affected operations. Clients should ignore fields they do not know.
- **Stable v1.** When the preview ends (an owner decision, recorded in the decisions log), v1 follows the platform contract's
  rules ([packages/contracts/README.md](../../packages/contracts/README.md#changing-a-contract)): additive changes only (new
  operations, optional fields, enum values clients can ignore); a breaking change needs `/api/v2` and an ADR; a v1 operation is
  marked `deprecated: true` and announced with `Deprecation` and `Sunset` headers at least **12 months** before it is removed.
- **New scopes** (including any write scope) are additive and need their own owner decision; a key never gains a scope.
- **SDKs** carry the API version they were generated from (`API_VERSION`); a regenerated SDK that changes nothing is a no-diff
  (CI checks it).
