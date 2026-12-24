# 07 — API contracts

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-07 |
| Version | 1.1 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-21 |

---

## 1. Base path and authentication (sources C, F)

All APIs use the base path `/api/v1`. Authentication uses OIDC / OAuth 2.0 bearer tokens.

THYRON exposes versioned REST APIs, with asynchronous events for long-running operations. All API responses use a consistent envelope. (Source C)

Endpoint paths in section 2 are relative to `/api/v1`. Where source C and source F name different paths for the same operation, F's path governs (R-17).

---

## 2. Endpoint catalogue (source F)

### 2.1 Global APIs

| Method | Endpoint | Function |
|---|---|---|
| GET | /global/countries | List supported countries |
| POST | /global/countries | Register country |
| GET | /global/modules | List service modules |
| GET | /global/platforms | List integrations |
| GET | /global/versions | Product versions |

### 2.2 National environment APIs

| Method | Endpoint | Function |
|---|---|---|
| POST | /national/environments | Create environment |
| GET | /national/environments | List environments |
| GET | /national/environments/:id | Read configuration |
| PATCH | /national/environments/:id | Update configuration |
| GET | /national/environments/:id/rules | Retrieve compliance profiles |

**Implemented in M3 (editor).** The five operations above, plus the operations below, are served by `services/core-api` for THYRON staff and national administrators ([ADR-0026](adr/0026-national-configuration-engine.md)); the full definitions are in the [OpenAPI contract](../../packages/contracts/openapi/thyron-api-v1.yaml). Every change carries a `reason`, stored with the configuration version it creates.

| Method | Endpoint | Function |
|---|---|---|
| POST | /national/environments/:id/activate | Activate (database gate: supported country, approved data-protection profile, matching deployment) |
| POST | /national/environments/:id/status | Suspend, resume or retire |
| GET | /national/environments/:id/configuration-versions | Configuration history, newest first |
| GET | /national/environments/:id/package | Export the current configuration package |
| PUT | /national/environments/:id/platforms/:platformId | Set a platform's availability |
| PUT | /national/environments/:id/modules/:moduleId | Set a service module's availability |
| GET, POST | /national/environments/:id/jurisdictions | List and add jurisdictions |
| POST | /national/environments/:id/rules | Draft a rules profile version |
| PATCH | /national/environments/:id/rules/:profileId | Edit a draft |
| POST | /national/environments/:id/rules/:profileId/submit, /review, /withdraw | Submit, approve or return (second person, named counsel), withdraw |
| GET | /global/language-packs | Language packs |

### 2.3 Organisation APIs

| Method | Endpoint | Function |
|---|---|---|
| POST | /agencies | Register agency |
| POST | /clients | Register client |
| POST | /workspaces | Create workspace |
| POST | /organisations/units | Create organisational unit |
| POST | /memberships | Invite authorised user |

**Implemented in M4 (editor).** These operations are served by `services/core-api`, with one change: F's `POST /agencies` is replaced by the staff operation `POST /global/tenants`, which onboards a customer of any category, an agency included, together with its first owner's invitation ([ADR-0027](adr/0027-tenant-management-and-membership-authority.md)). `POST /memberships` creates an invitation; the person becomes a member by accepting it (`POST /invitations/accept`). Also served: `GET /organisations/{id}/hierarchy`, `PATCH /workspaces/{id}`, `GET /invitations`, `POST /invitations/{id}/revoke`, `PATCH /memberships/{id}`, and for THYRON commercial administrators `/global/contracts`, `/global/licences` and `/global/entitlements`. The full definitions are in the [OpenAPI contract](../../packages/contracts/openapi/thyron-api-v1.yaml).

**Added in M21 (AI controls, spec 03 §6.3 to §6.13).** For customers, under `/ai`: `GET /providers` and `PUT /provider-choice` (tenant owner), `GET /status` (kill switches with reasons, retrieval method, media work), `GET /transparency`, `GET` and `PUT /workspaces/{workspaceId}/budgets` and `POST /budgets/{budgetId}/remove`, `GET` and `POST /knowledge-documents`, `GET /knowledge-documents/{documentId}` and `POST /knowledge-documents/{documentId}/decision`, `GET` and `PUT /tasks/{taskId}/feedback`, `POST /feedback/{feedbackId}/contribute`, `GET` and `PUT /disclosure-policy`, and `GET /tasks/{taskId}/stream` (server-sent events, or the task as JSON when it cannot stream). For THYRON staff, under `/global/ai`: `GET /providers` (the offer, with only whether each key is configured, and the configurations), `POST /provider-configs`, `POST /provider-configs/{configId}/decision` and `/withdraw`; `GET` and `POST /prompts`, `POST /prompts/{versionId}/evaluations`, `/decision` and `/retire`; `GET /evaluations/{runId}`; `GET` and `POST /eval-cases` and `POST /eval-cases/{caseId}/decision`; `GET /feedback-summary`; `GET` and `POST /prices`. New problem codes include `ai.provider_not_chosen`, `ai.budget_exhausted` (409), `ai.evaluation_failed`, `ai.evaluation_regression`, `ai.media_unavailable` and `ai.media_not_configured`.

### 2.4 Account APIs

| Method | Endpoint | Function |
|---|---|---|
| POST | /accounts | Register account |
| GET | /accounts | List authorised accounts |
| POST | /accounts/:id/connect | Initiate authorisation |
| GET | /accounts/:id/health | Connection status |
| POST | /accounts/:id/revoke | Revoke access |

**Implemented in M5 (editor).** These operations are served by `services/core-api` ([ADR-0028](adr/0028-account-control-plane-and-credential-vault.md)). `POST /accounts/{id}/connect` returns the platform's consent address (OAuth 2.0 authorisation code with PKCE). The web application's callback page then calls `POST /accounts/{id}/connect/complete` with the state and code, which are exchanged server-side; tokens never reach the browser. Also served:
- `POST /accounts/bulk` (all or none);
- `GET` and `PATCH /accounts/{id}`;
- `POST /accounts/{id}/ownership-verifications`;
- `POST /accounts/{id}/health-checks`;
- `POST /accounts/{id}/publishing-suspension`;
- `GET /accounts/summary`;
- the platform rate-limit registry: `GET /global/rate-limits`, and for THYRON staff `POST /global/platforms/{id}/rate-limits` and `PATCH /global/rate-limits/{id}`.

### 2.5 Content APIs

| Method | Endpoint | Function |
|---|---|---|
| POST | /content | Create content |
| GET | /content | Retrieve content |
| POST | /content/:id/versions | Create revision |
| POST | /content/:id/sources | Add source |
| POST | /content/:id/approvals | Request approval |

**Implemented in M6 (editor).** `services/core-api` serves the first four operations above, plus `GET /content/{id}`, `GET /content/{id}/versions`, `GET /content/{id}/sources` and `PATCH /content/{id}/sources/{sourceId}`, where a person verifies, disputes or rejects a source ([ADR-0029](adr/0029-ai-orchestration-and-content-studio.md)). They are open to the four content roles (tenant owner, client administrator, editorial manager and content creator; F names only the content creator). The database numbers versions and records their authors, and AI-assisted versions always carry a disclosure. It also serves the AI operations: `POST /ai/tasks` (202), `GET /ai/tasks`, `GET /ai/tasks/{id}`, `GET /ai/tasks/{id}/steps`, `POST /ai/tasks/{id}/cancel`, `POST /ai/tasks/{id}/review`, and `GET` and `PUT /ai/suspension`. The catalogue is in `GET /global/agents` and `GET /global/ai-task-types`. THYRON staff can disable an agent or a task type with `PATCH /global/ai-agents/{code}` and `PATCH /global/ai-task-types/{code}`. Review requests and approvals (`/content/{id}/review-requests`, `/content/{id}/approvals`) follow in M7. The full definitions are in the [OpenAPI contract](../../packages/contracts/openapi/thyron-api-v1.yaml).

### 2.6 Publishing APIs

| Method | Endpoint | Function |
|---|---|---|
| POST | /publishing/jobs | Create publishing job |
| GET | /publishing/jobs | List jobs |
| GET | /publishing/jobs/:id | Job status |
| POST | /publishing/jobs/:id/cancel | Cancel eligible job |
| GET | /publishing/jobs/:id/receipts | Publication receipts |

### 2.7 Analytics APIs

| Method | Endpoint | Function |
|---|---|---|
| GET | /analytics/overview | Workspace overview |
| GET | /analytics/accounts | Account metrics |
| GET | /analytics/content | Content metrics |
| GET | /analytics/reports | Reports |
| POST | /analytics/reports | Generate report |

All write operations require authorisation, validation, idempotency where appropriate and audit logging. (Source F)

---

## 3. Request and response contracts (source C)

The request and response bodies below are from Baseline 1.0. Each one shows the path F gives for the same operation.

### 3.1 Country environment

F path: `POST /api/v1/national/environments`

C path: `POST /api/v1/national-environments`

Request:

```json
{
  "country_code": "US",
  "display_name": "United States",
  "default_language": "en-US",
  "deployment_mode": "hybrid",
  "data_region": "us",
  "enabled_modules": [
    "account_management",
    "content_studio",
    "analytics"
  ]
}
```

Response:

```json
{
  "id": "environment_uuid",
  "country_code": "US",
  "status": "pending_validation",
  "configuration_version": 1
}
```


### 3.2 Client onboarding

F path: `POST /api/v1/clients` (with `POST /api/v1/agencies` and `POST /api/v1/workspaces` as separate calls in F)

C path: `POST /api/v1/clients`

```json
{
  "agency_id": "agency_uuid",
  "legal_name": "Example Organisation",
  "workspace_name": "Communications",
  "country_code": "US",
  "client_type": "organisation"
}
```

The API must verify the requesting user's authority to create clients under that agency.


### 3.3 Account registration

F path: `POST /api/v1/accounts` (unchanged)

C path: `POST /api/v1/accounts`

```json
{
  "client_id": "client_uuid",
  "platform": "facebook",
  "account_type": "official_page",
  "ownership_verification_required": true
}
```

The account is initially pending authorisation. Registration does not imply that a platform connection has been established.


### 3.4 Content creation

F path: `POST /api/v1/content` (unchanged)

C path: `POST /api/v1/content`

```json
{
  "workspace_id": "workspace_uuid",
  "content_type": "public_information",
  "language": "en-US",
  "title": "Public Policy Information",
  "body": "Draft content",
  "source_ids": [],
  "ai_generated": true
}
```

Response:

```json
{
  "id": "content_uuid",
  "version": 1,
  "status": "draft",
  "requires_review": true
}
```


### 3.5 Editorial approval

F path: `POST /api/v1/content/:id/approvals` — F describes it as "Request approval"; see R-18

C path: `POST /api/v1/content/{id}/approvals`

```json
{
  "version": 1,
  "decision": "approved",
  "reviewer_comment": "Sources and disclosures checked"
}
```

The server must confirm the reviewer has appropriate authority and that the exact content version being approved has not changed.

**Implemented in M7 (editor).** `services/core-api` serves this path under ADR-0018 with the body `version_id`, `version_sha256` (the hash of the text the reviewer read), `decision` and `reviewer_comment`, rather than C's version number, so that the server can compare the text read with the text stored. The database checks the authority (`approval.decide` in the workspace, never the author or the requester of an AI draft), the hash, the open review of that version and the verified sources ([ADR-0030](adr/0030-editorial-governance.md)). The editorial API also serves review requests (ask, list, cancel), decisions (list), corrections, withdrawal, archive and the status history of an item.


### 3.6 Publishing request

F path: `POST /api/v1/publishing/jobs` (unchanged)

C path: `POST /api/v1/publishing/jobs`

```json
{
  "content_version_id": "version_uuid",
  "account_ids": [
    "account_uuid_1",
    "account_uuid_2"
  ],
  "schedule_at": "2027-01-15T14:00:00Z",
  "approval_reference": "approval_uuid"
}
```

Response:

```json
{
  "job_id": "publishing_uuid",
  "status": "queued",
  "account_count": 2
}
```

The server must independently verify that the approved version, intended accounts, client authorisation and publishing policy all match.

**Implemented in M8 (editor).** `services/core-api` serves this path ([ADR-0031](adr/0031-publishing-engine.md)) with a required `Idempotency-Key` header and the response `{"job_ids": [...], "status": "queued", "account_count": n}` (one job per account; F's contract lists `job_ids` rather than C's single `job_id`). The database checks the approval, accounts, module and kill switches when the job is queued and again at each attempt; the publishing worker calls the platform, reconciles ambiguous results by the idempotency key before any retry, and records the receipt. `GET /publishing/jobs/{id}` returns the job with its attempts, reconciliations and receipt; `POST /publishing/jobs/{id}/cancel` cancels only a queued job.


### 3.7 Analytics

F path: `GET /api/v1/analytics/accounts` (F lists the collection; C's per-account form `/analytics/accounts/{id}` is kept)

C path: `GET /api/v1/analytics/accounts/{id}`

Example response:

```json
{
  "account_id": "account_uuid",
  "period": "last_30_days",
  "metrics": {
    "publications": 42,
    "impressions": 125000,
    "engagements": 8200
  },
  "source": "platform_api",
  "last_updated": "2027-01-15T15:00:00Z"
}
```

Actual availability depends on platform API permissions.

---

## 4. API-wide requirements (source C)

- Versioned endpoints.
- OpenAPI documentation.
- Idempotency keys for write operations.
- Cursor pagination.
- Structured error responses.
- Request correlation IDs.
- Rate limiting.
- Role-based authorisation.
- Audit events.
- Explicit API deprecation policies.

---

## 5. Still to be specified (GAP)

- The consistent response envelope itself (fields for data, errors, correlation ID, pagination cursor).
- Request and response bodies for every F endpoint that has none above (global, national read/update/rules, workspaces, units, memberships, account connect/health/revoke, content versions and sources, job cancel and receipts, analytics overview, content and reports).
- A separate "request review" endpoint, if R-18 is accepted: `POST /content/:id/review-requests`.
- Commercial endpoints for contracts, licences, entitlements, milestones and usage (R-10).
- Endpoints for the intelligence modules (R-11).

---

## 6. Machine-readable contract

The machine-readable contract is the source of truth for implementation. This document explains it; where the two disagree, the YAML governs, and this document is corrected.

| File | Contents |
|---|---|
| [`packages/contracts/openapi/thyron-api-v1.yaml`](../../packages/contracts/openapi/thyron-api-v1.yaml) | OpenAPI 3.1 contract, validated: 106 operations on 81 paths. It covers every endpoint in section 2, the bodies in section 3, and the gaps in section 5: review requests (R-18), commercial read and acceptance endpoints (R-10), and intelligence, evidence, incident and compliance endpoints (R-11). |
| [`packages/contracts/tools/generate_openapi.py`](../../packages/contracts/tools/generate_openapi.py) | Generator for the YAML. Edit it, then regenerate. |
| [`packages/contracts/events/event-envelope.schema.json`](../../packages/contracts/events/event-envelope.schema.json) | JSON Schema 2020-12 of the event envelope (section 4.2 of specification 05), mapped to `events.outbox`. |
| [`packages/contracts/events/catalogue.md`](../../packages/contracts/events/catalogue.md) | Every event type, with its producer, consumers and payload fields. |
| [`packages/contracts/README.md`](../../packages/contracts/README.md) | Conventions, validation commands and change rules. |

The contract closes the response-envelope gap in section 5:

- **Success responses** use `{ "data", "meta": { "request_id", "next_cursor", "has_more" } }`.
- **Errors** use RFC 9457 `application/problem+json` with a stable `code`.

Each operation states three things:

- the roles that may call it (`x-thyron-roles`);
- the licensed module it needs (`x-thyron-module`);
- its origin (`x-thyron-source`): F, C or editor.

Where source C's bodies differ from the database model, the contract follows the migrations, as follows:

- **Agency and clients.** THYRON staff onboard an agency tenant with `POST /global/tenants` (in place of F's `POST /agencies`, ADR-0027). `POST /clients` creates a client organisation and an engagement in the caller's tenant, so C's `agency_id` comes from the token and is not accepted in the body (ADR-0003).
- **Account registration.** `POST /accounts` takes `workspace_id` instead of C's `client_id`.
- **Approvals.** An approval carries `version_id` and the `version_sha256` the reviewer read, instead of C's `version` number. The server refuses the approval if the text has changed.
- **Publishing.** `POST /publishing/jobs` accepts several `account_ids` and creates one job per account, each with the idempotency key `<Idempotency-Key>:<account_id>`. It returns `job_ids`, not C's single `job_id`.
- **National environments.** C's `deployment_mode` and `enabled_modules` are not columns of `national.environments`. The deployment is linked by `deployment_id`. Modules are listed in `module_availability`, which is stored in `national.service_availability`. Activation is a separate operation, refused without an approved jurisdiction profile.

### 6.1 Streams, search and date ranges (M21)

Added in M21 workstream A ([19 §3.2](19-intelligence-modules.md#32-live-intelligence-search-and-enrichment-m21)). These conventions apply to every operation that uses them:

- **Server-sent events.** `GET /intelligence/stream` is the one operation whose success response is `text/event-stream` rather than the JSON envelope. It is authenticated like any other call (bearer token, `X-Workspace-Id`), so browsers read it with `fetch`, not `EventSource`, and it passes through the same proxy. Each event is `id: <seq>`, `event: change`, `data: {"seq", "kind", "change", "id"}`: identifiers and a change type only. `?after=<seq>` or `Last-Event-ID` resumes; `kinds=` narrows. The stream sends a keep-alive comment and ends after a bounded time; clients reconnect with back-off. Errors before the stream opens are ordinary problem documents (401, 403, 404).
- **Search.** `GET /search` takes `q` (1–200 characters, web-search syntax: words, `"a phrase"`, `-excluded`), optional `kinds`, `lang` (a BCP 47 tag; without it the national environment's language), `from`, `to` and `limit` (1–50). It returns only kinds the caller may list, each hit re-read under the caller's rights, ranked. Saved searches are under `/saved-searches`.
- **Date ranges.** `from` (inclusive) and `to` (exclusive) take a date `YYYY-MM-DD`, read as midnight UTC, or an RFC 3339 time with an offset; `to` must be after `from`, or the request is refused (400, `request.invalid`). They are offered on the lists the dashboards use: alerts, observations and their summary, incidents and cases.

**Public API (M21).** A read-only v1 preview for workspace API keys is generated into
`packages/contracts/openapi/thyron-public-api-v1.yaml`, with TypeScript and Python SDKs generated reproducibly from it;
keys, scopes, rate limits and the versioning policy are in [docs/api/PUBLIC-API.md](../api/PUBLIC-API.md). It is off
(`public_api` switch) until the owner decides; see [docs/integrations](../integrations/README.md).
