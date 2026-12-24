# 04 — Accounts, connectors and publishing

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-04 |
| Version | 1.1 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-21 |

This is the technical basis of the Institutional Communications Operations module (reconciliation R-01). It is one of the most important parts of the product.

---

## 1. Account control plane

> **Implemented in M5** ([ADR-0028](adr/0028-account-control-plane-and-credential-vault.md), migration 0016, `services/core-api/src/accounts`). This covers registration and bulk onboarding, ownership verification, OAuth 2.0 consent with PKCE, the credential vault, health checks with token refresh, revocation, the kill switch, the rate-limit registry and the account summary. The connector interface of §6 is implemented for its account operations; publishing and metrics come with M8. A platform can be connected only once THYRON has its official developer registration and platform administration has made it available.

### 1.1 Purpose (source A)

The infrastructure responsible for managing 1,000+ connected accounts.

It must support:

- Bulk onboarding of existing authorised accounts.
- Credential and token lifecycle management.
- Connection health monitoring.
- Revocation and disconnection.
- Account ownership verification.
- Permission management.
- Platform-specific rate-limit management.

It must not bypass platform registration, account limits, identity checks or automation restrictions.

### 1.2 Subsystems (source C)

The account system must support 1,000+ account records, and distinguish between registered, authorised, connected and actively operational accounts.

The account service contains these subsystems:

- Account registry.
- Ownership verification.
- OAuth authorisation.
- Token lifecycle.
- Platform connector management.
- Connection health.
- Permission registry.
- Account suspension.
- Revocation.
- Usage reporting.

---

## 2. Account properties and data model

### 2.1 Properties (source A)

| Property | Description |
|---|---|
| Account ID | Unique internal identifier |
| Client ID | Account owner |
| Platform | Facebook, X, LinkedIn, etc. |
| Account identity | Publicly identifiable organisation |
| Connection | Authorised API credentials |
| Permissions | Permitted actions |
| Status | Connected, disconnected, suspended |
| Publishing limits | Platform-authorised limits |
| Audit history | Complete activity history |

### 2.2 Data model (source C)

Each connected account has:

```
account_id
tenant_id
client_id
country_id
platform_id
platform_account_id
account_name
account_type
ownership_verified
authorisation_status
connection_status
permission_scope
token_reference
last_health_check
created_at
updated_at
```

The actual access token must never be stored in this ordinary account record. It belongs in a dedicated encrypted credential vault.

---

## 3. Hierarchical account structure (source A)

```mermaid
flowchart TD
  HQ[Agency or Organisation Headquarters] --> A[Client A]
  HQ --> B[Client B]
  HQ --> C[Client C]
  A --> AN[National Office]
  A --> AR[Regional Offices]
  B --> BN[National Office]
  B --> BR[Regional Offices]
  AN --> S1[Authorised Social Accounts]
  AR --> S1
  BN --> S2[Authorised Social Accounts]
  BR --> S2
```

The levels below the client follow the configurable hierarchy in [02, section 7](02-platform-architecture.md#7-configurable-institutional-hierarchy-source-d).

---

## 4. Suggested account capacity (source A)

These are engineering capacity allocations, not instructions to create artificial accounts.

| Platform | Illustrative capacity |
|---|---:|
| Facebook | 250 |
| Instagram | 200 |
| X | 200 |
| LinkedIn | 150 |
| TikTok | 100 |
| YouTube | 100 |
| **Total** | **1,000** |

Actual supported connections depend on account ownership, platform permissions and API eligibility.

---

## 5. Account lifecycle (source A)

Every account follows a controlled process:

1. **Registration** — the client identifies the account and its legitimate owner.
2. **Authorisation** — connect using the platform's official OAuth or approved authorisation mechanism.
3. **Verification** — verify ownership, client affiliation and delegated permissions.
4. **Activation** — assign the account to a workspace and publishing policy.
5. **Monitoring** — monitor API connectivity, publishing status, permissions and platform notices.
6. **Revocation** — immediately revoke access when the client disconnects or authorisation expires.

---

## 6. Platform connector interface (source C)

Each social media integration implements a common internal interface.

```typescript
interface SocialConnector {
  connect(): Promise<ConnectionResult>;

  refreshAuthorization(): Promise<AuthorizationResult>;

  getAccountProfile(): Promise<AccountProfile>;

  publishContent(
    request: PublishRequest
  ): Promise<PublishResult>;

  getPublicationStatus(
    externalId: string
  ): Promise<PublicationStatus>;

  getAccountMetrics(
    request: MetricsRequest
  ): Promise<AccountMetrics>;

  disconnect(): Promise<void>;
}
```

Each connector must independently implement its provider's permissions, rate limits, supported formats and publishing rules.

---

## 7. Social media integrations (source A)

The platform uses official developer interfaces only.

| Provider | Scope | Condition |
|---|---|---|
| Meta | Facebook Pages and Instagram professional accounts | Integration target |
| X | Publishing and available public data APIs | API access dependent |
| LinkedIn | Authorised organisation pages and publishing | Permission dependent |
| TikTok | Authorised video publishing integrations | Approval dependent |
| YouTube | Video uploads and channel management | Quota dependent |

There is a separate connector for each platform. This allows one connector to be updated without destabilising the rest of the system.

Do not assume every platform provides the same publishing, analytics, account-management or monitoring permissions.

**Platform profiles (M17, editor).** Each provider above has a profile in `services/core-api/src/accounts/platforms/profiles.ts`: a template of its official API (OAuth endpoints, scopes, publishing, take-down and reconciliation endpoints, limits, test mode and review), applied only when the operator names it (`CONNECTOR_<PLATFORM>_PROFILE`) with THYRON's registration; none is configured by default and none is preferred. Where the generic connector cannot express a platform's flow, an adapter behind the interface of §6 does: Meta (page tokens, long-lived tokens, Instagram's two-step publishing), LinkedIn (versioned headers, organisation author, escaped text), YouTube (resumable video upload) and TikTok (creator options, Direct Post, status polling). Platforms without a lookup by idempotency key are reconciled by reading the account's newest posts and matching the exact text; for YouTube and TikTok a post not found stays unknown, so it is never posted twice. Instagram, YouTube and TikTok publish only media, which THYRON content does not hold yet. The facts are recorded from the platforms' documentation as known on 2026-12-23 and are marked unverified until checked at registration. Simulators of all six (`services/core-api/test/support/platform-simulator.ts`) run the whole path in tests; the owner's registration guides are in [docs/platforms](../platforms/README.md).

---

## 8. Publishing

### 8.1 Execution model (source C)

The system uses:

1. A publication request.
2. An approval verification.
3. An account authorisation verification.
4. A platform policy check.
5. A queue allocation.
6. A platform API request.
7. A publication receipt.
8. An audit record.

The system must not automatically retry an ambiguous publishing operation in a way that creates duplicate public posts. Use idempotency keys, and reconcile uncertain results against the platform before retrying.

**Implemented in M8 (editor).** [ADR-0031](adr/0031-publishing-engine.md) and migration 0019 implement steps 1 to 8:

- The request, the approval and account checks, and the platform policy (module, kill switches, rate limits) are checked when the job is queued and again when each attempt starts.
- The queue is in the database, and only the publishing worker's functions move it.
- Each attempt is committed before the platform is called and carries the job's idempotency key.
- A result whose outcome is unknown is `ambiguous`. It is retried only after a lookup at the platform finds no post.
- The receipt is recorded once, and the request and the receipt are audited and announced as events.

The connector interface in section 6 is implemented as `publishContent`, `findPublication` (the publication status, by idempotency key) and `deletePublication` (takedown after a withdrawal). `getAccountMetrics` follows with analytics (M9).

### 8.2 Publishing capacity (source A)

For illustration, suppose the network publishes 3 pieces of content per account per day:

1,000 × 3 = 3,000

That represents up to 3,000 account-level publishing operations per day.

However, one shared article distributed through multiple official organisational channels must be treated as one coordinated publication campaign with transparent attribution, not as independent public endorsements.

The publishing engine needs queues, deduplication, rate-limit awareness, retries and a complete publication ledger.

### 8.3 Scale distinction (source A)

A 1,000-account load test must distinguish between 1,000 registered accounts, 1,000 active connections and 1,000 simultaneously publishing accounts. These are three different engineering capabilities.

## 9. Content studio and media (M21, workstream C)

Built in M21 (review items 151–170). Database: migrations 0048–0050; API: `services/core-api/src/studio/`; portal: `apps/client-portal/src/screens/content/` (editor, comparison, previews, quality, languages, platform results), `MediaLibrary.tsx`, `Templates.tsx`, `Inbox.tsx`, `Approvals.tsx`, `Campaigns.tsx`.

### 9.1 Editing and approval

- A version may carry a structured document (`{type: "doc", schema: 1, blocks}`: headings, paragraphs, lists, quotations, tables, media with required alternative text, footnotes; inline bold, italic, https/mailto links, claim marks and footnote references). It is validated and sanitised on the server; raw HTML is never accepted or stored. Its plain text and SHA-256 are what approvals bind to.
- Co-editing: each item has one shared working draft, a Yjs (CRDT) document. Editors append updates (`POST /content/{id}/draft/updates`) and read the others' after a sequence number (`GET /content/{id}/draft?after=`); updates merge in any order, so any API replica behind any proxy serves them (no sticky sessions, no WebSocket needed). Presence is a heartbeat with a block and an offset, never text. Saving (`POST /content/{id}/draft/versions`) writes a new version; approvals are given to saved versions only, never to the draft.
- Comments and suggestions are anchored to quoted text; review cannot be requested while any is open, while a marked claim has no source, or while a language variant is missing (the database refuses it).
- Deciding on a review (`POST /content/{id}/approvals`) and withdrawing need a recent sign-in with a second factor: older than `APPROVAL_STEP_UP_MAX_AGE_SECONDS` (default 900) the API answers `401 auth.mfa_required` with `max_age`, and the portal asks for a step-up sign-in. The pending approvals screen is laid out for phones.

### 9.2 Media

Uploads are sniffed from their bytes (never the name or declared type), limited by `MEDIA_MAX_BYTES`, refused when they hold active content (scripts in PDFs, unknown types), and stored in the deployment's evidence store (purpose `media`, the same residency as evidence). The studio worker makes the platform renditions with `ffmpeg`/`ffprobe` run without a shell (metadata stripped; `MEDIA_FFMPEG_PATH`, `MEDIA_FFPROBE_PATH`, `MEDIA_PROCESS_TIMEOUT_MS`); without both paths media stays in processing. Captions and subtitles are uploaded (WebVTT/SRT, validated); there is no speech-to-text. Media attached to a version is published with it through signed, expiring delivery URLs (`MEDIA_DELIVERY_BASE_URL`, `MEDIA_DELIVERY_SIGNING_KEY`, `MEDIA_DELIVERY_TTL_SECONDS`); without them, image and video platforms refuse with `publishing.media_delivery_not_configured`. Expired rights block publication.

### 9.3 Templates, variants, quality, campaigns, inbox, corrections

- Templates, approved message blocks and holding statements per crisis scenario need a second person's approval; a draft made from one goes through review and approval again.
- Language variants are linked across the tenant's configured languages (no default language) and reviewed together. Nothing is translated by machine.
- Style checks are deterministic (the workspace's style guide: terms to avoid, required phrases, sentence and paragraph length, LIX readability per language). AI suggestions use the AI gateway's `editorial_check` task, only where AI is configured for the customer, and are never applied automatically.
- Campaign plans hold objectives on reported metrics and audiences described as groups, never individuals. Reports and the best time to publish come only from the platforms' reports for the workspace's own accounts, in the time zone the request names (required); with too little data no time is suggested.
- The social inbox holds replies and mentions of the institution's own official accounts as the platforms' APIs report them; authors' handles are personal data, removed after `INBOX_RETENTION_DAYS`. The inbox is off until a deployment sets that retention (there is no default period). Nobody else is monitored. `INBOX_SYNC_INTERVAL_SECONDS` sets how often each account is read.
- A closed correction is published to every platform where the item was, in one action (`POST /content/{id}/corrections/{cid}/republish`), with the public notice first and a result per platform; earlier posts are taken down when asked.
- Platform authorisations are refreshed before they expire (`TOKEN_REFRESH_WINDOW_SECONDS`); a refusal marks the account as needing attention. Tokens are never logged. Alerts THY-MON-54 (media processing stuck) and THY-MON-55 (token refresh failing).

### 9.4 Open owner decisions (D-43)

Translation, speech-to-text and image-generation providers are not chosen. None is built in: there is no machine translation, captions come only from uploads, and no image is generated. Adding one is an owner decision; it would be switched on per environment and tenant through the existing AI gateway and its residency rules. The core API image must include `ffmpeg` for media processing (a deployment decision).
