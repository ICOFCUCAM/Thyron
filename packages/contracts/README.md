# THYRON contracts

Machine-readable contracts of the THYRON platform. They are the source of truth for implementation; [specification 07](../../docs/spec/07-api-contracts.md) and [specification 05 §4](../../docs/spec/05-technical-architecture.md#4-event-architecture-source-f) explain them.

| File | What it is |
|---|---|
| [`openapi/thyron-api-v1.yaml`](openapi/thyron-api-v1.yaml) | OpenAPI 3.1 contract of the Platform API v1. It has 264 operations on 199 paths: global, national, organisation, accounts, content, AI tasks, publishing, analytics, commercial, intelligence and compliance. |
| [`tools/generate_openapi.py`](tools/generate_openapi.py) | Generator for the YAML. Edit this file, not the YAML, then regenerate. |
| [`events/event-envelope.schema.json`](events/event-envelope.schema.json) | JSON Schema 2020-12 of the event envelope. It maps to the rows of `events.outbox`. |
| [`events/catalogue.md`](events/catalogue.md) | Every event type, with its producer, consumers and payload fields. |

## Conventions the API follows

- **Envelope.** Responses have the form `{ "data": …, "meta": { "request_id", "next_cursor", "has_more" } }`.
- **Errors.** Errors use `application/problem+json` (RFC 9457) with a stable `code`, for example `editorial.two_person_rule`.
- **Pagination.** Collections are paged by cursor, with `cursor` and `limit` (at most 200).
- **Headers.**
  - `X-Request-Id` correlates a request.
  - `X-Workspace-Id` selects the workspace for workspace-scoped work.
  - `Idempotency-Key` is required on every POST that creates a job, task, report, evidence item or export.
  - `RateLimit-*` and `Retry-After` report rate limits.
- **Authorisation markers.**
  - `x-thyron-roles` lists the roles that may call an operation. The values are the role codes in `identity.roles`.
    `provider_signed` marks the one operation an outside service calls without a THYRON token, authenticated by its signature instead: the e-mail provider's delivery reports (`receiveEmailDeliveryReport`, M19; `security: []`).
  - `credential` (M21) marks operations called with a secret URL or token instead of a person's sign-in; `x-thyron-credential` names which: `calendar_feed`, `share_link`, `scim_token` or `partner_portal`.
  - `api_key` (M21) marks the public API's operations, called with a workspace API key; `x-thyron-api-scopes` lists the scopes the key needs.
  - `x-thyron-module` names the licensed module the tenant needs. The values are the codes in `global.service_modules`.
  - `x-thyron-source` records where an operation comes from: source F's catalogue, source C's bodies, or an editor addition that closes a gap.
- **Tenant.** The tenant always comes from the token, never from the path, query or body.

Schemas use the column names and enum values of `database/migrations/*.sql`, so an API value can be stored without translation.

## Validating

```bash
pip install pyyaml openapi-spec-validator jsonschema
python3 packages/contracts/tools/generate_openapi.py packages/contracts/openapi/thyron-api-v1.yaml
python3 -c "from openapi_spec_validator import validate; from openapi_spec_validator.readers import read_from_filename; validate(read_from_filename('packages/contracts/openapi/thyron-api-v1.yaml')[0]); print('openapi valid')"
python3 -c "import json, jsonschema; s = json.load(open('packages/contracts/events/event-envelope.schema.json')); jsonschema.Draft202012Validator.check_schema(s); [jsonschema.Draft202012Validator(s).validate(e) for e in s['examples']]; print('envelope valid')"
```

Regenerating must leave the YAML unchanged (`git diff --exit-code`). If the YAML changes, the generator and the YAML were out of step.

## Public API and SDKs (M21)

`generate_openapi.py` also writes `openapi/thyron-public-api-v1.yaml`, the public API v1 preview (the `api_key`
operations only). `tools/generate_sdks.py` generates the TypeScript SDK (`sdk/typescript`), the Python SDK
(`sdk/python`) and `docs/api/PUBLIC-API-REFERENCE.md` from it; `--check` fails if any generated file would change, and
`tools/test_sdks.py` tests both SDKs against a local stub. Policy: [docs/api/PUBLIC-API.md](../../docs/api/PUBLIC-API.md).

```bash
python3 packages/contracts/tools/generate_sdks.py --check
python3 packages/contracts/tools/test_sdks.py
```

## Changing a contract

- **Additive changes** keep version 1: a new operation, an optional field, a new enum value that clients can ignore.
- **Breaking changes** need a new major version (`/api/v2`) and an ADR. The v1 operation is marked `deprecated: true` and announced with `Deprecation` and `Sunset` headers at least 12 months before it is removed.
- **Schema changes** must match the database. A change to a schema column or enum needs a migration in the same change.
