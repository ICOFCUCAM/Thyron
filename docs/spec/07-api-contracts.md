# 07 — API contracts

[← Specification index](README.md)

Source: C.

THYRON exposes versioned REST APIs, with asynchronous events for long-running operations.

- **Base path:** `/api/v1`
- **Authentication:** OAuth 2.0 / OIDC bearer tokens.
- All API responses use a consistent envelope.

---

## 1. Country environment

`POST /api/v1/national-environments`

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

---

## 2. Client onboarding

`POST /api/v1/clients`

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

---

## 3. Account registration

`POST /api/v1/accounts`

```json
{
  "client_id": "client_uuid",
  "platform": "facebook",
  "account_type": "official_page",
  "ownership_verification_required": true
}
```

The account is initially pending authorisation. Registration does not imply that a platform connection has been established.

---

## 4. Content creation

`POST /api/v1/content`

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

---

## 5. Editorial approval

`POST /api/v1/content/{id}/approvals`

```json
{
  "version": 1,
  "decision": "approved",
  "reviewer_comment": "Sources and disclosures checked"
}
```

The server must confirm the reviewer has appropriate authority and that the exact content version being approved has not changed.

---

## 6. Publishing request

`POST /api/v1/publishing/jobs`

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

---

## 7. Analytics

`GET /api/v1/analytics/accounts/{id}`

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

## 8. API-wide requirements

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

## 9. Still to be specified (GAP)

- The consistent response envelope itself (fields for data, errors, correlation ID, pagination cursor).
- Organisation and hierarchy endpoints replacing `agency_id` / `client_id` (R-09).
- Commercial endpoints for contracts, licences, entitlements, milestones and usage (R-10).
- Endpoints for the intelligence modules (R-11).
