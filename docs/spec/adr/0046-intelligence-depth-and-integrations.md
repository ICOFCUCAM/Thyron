# ADR-0046: Intelligence depth and integrations: live intelligence and search, cases and evidence, the content studio and media, AI controls, and mobile, collaboration and integrations (M21)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (owner decision D-44, 2026-12-24; implemented in M21) |
| Date | 2026-12-24 |
| Reconciliation item | — |
| Deciders | THYRON owner (D-44), on THYRON engineering's proposal |

## Context

M20 made THYRON look and work like one premium product (ADR-0045, D-42). The premium upgrade review ([audit](../../audit/2026-12-24/premium-upgrade.md)) also listed what THYRON still does less deeply than its competitors (items 126–200). The M20 dashboards also found data the API did not yet offer: date filters, search across records, places on observations.

The owner adopted M21, "Intelligence depth and integrations" (D-43; [roadmap §2.7](../12-roadmap.md)), with all five workstreams. Features that depend on an open owner decision were to be built but left off. Five agents built the workstreams in parallel, each with its own migration, test and alert numbers. Engineering then merged them, reconciled where they met, and ran every suite on the merged code.

## Decision

1. **Live intelligence and search** (migrations 0042–0044; [spec 19 §3.2–§3.7](../19-intelligence-modules.md)).
   - **Live updates.**
     - Changes to alerts, observations, incidents and cases reach open screens as server-sent events.
     - Each change goes through the outbox and is checked again in the reader's own permissions before it is sent.
     - It works across several API replicas.
     - Every screen that updates live has a pause control.
   - **Search.** Search across alerts, observations, incidents, cases, content and sources, in the command palette and on its own page.
     - It uses PostgreSQL full-text search, so it needs no search service.
     - It uses each record's own language, never a default language.
     - Results are filtered by row-level security.
   - **Date filters.** The list endpoints that the dashboards drill into take `from` and `to`.
   - **Enrichment.**
     - Entity extraction, with personal data flagged and shown only to permitted roles. An entity proposed by AI is kept only if it appears in the text.
     - Places on observations, shown on the map.
     - Stories (narrative clusters) that an analyst can merge, split, rename or reject.
     - Near-duplicate detection.
     - Source credibility over time, with an analyst override.
     - Translation, with the original kept and the translation marked as machine-made.
     - Coordinated-activity detection about narratives and accounts, never about private individuals.
   - **Alerting.**
     - Watchlists of topics, terms and official accounts. Private individuals only under a legal authorisation.
     - A visual alert-rule builder with a 30-day dry run.
     - Alert grouping, snooze and escalation policies.
     - On-call schedules.
     - Saved searches that raise alerts.
   - **Personal data.** Observations that hold personal data are never indexed, sent to AI or translated. The database refuses it.
2. **Cases and evidence** (migrations 0045–0047; [spec 19 §6.3](../19-intelligence-modules.md)).
   - **Case work.** Case templates with checklists; a case cannot close while a required item is open.
     - Notes with mentions, threads and attachments.
     - Tasks with assignee and due date.
     - Structured analytic techniques (competing hypotheses, key assumptions check), versioned and hashed.
   - **Evidence viewer.** It shows the stored hash, checks it on demand and shows the custody chain.
     - It never shows active content inline: HTML, SVG, PDF and web archives are download-only.
     - The applications' content security policy now allows `blob:` images and media, and nothing more.
   - **Redaction.** It makes a new derived item; the original is never altered, and custody records the redaction.
   - **Court bundles** gain a printable custody report, `VERIFY.txt` and `SHA256SUMS`.
   - **Forensic web capture** of public pages (web archive, timestamped and hashed into custody). It runs only in its own worker, with the collectors' egress rules and protection against reaching internal addresses.
   - **Case assistant.** It answers from that case's records only, under the case's need-to-know, through the AI gateway.
     - Every point it makes cites a record; an uncited point is set aside.
     - Its answer enters the case only when the analyst accepts it.
   - **Briefing notes** are drafted from released findings and go through editorial approval.
   - **Imports and exports.** Licensed feeds are imported with their licence recorded. Case events reach the customer's own systems through signed webhooks.
   - **Legal authorisations.** An expiry calendar with renewal.
3. **Content studio and media** (migrations 0048–0050; [spec 04 §9](../04-accounts-connectors-publishing.md), spec 06).
   - **Editor and co-editing.**
     - A structured editor that never stores raw HTML.
     - Several people can edit at once, with presence. It works over plain HTTP across replicas, so it needs no sticky sessions.
     - Comments and suggestions anchored to the text.
     - Side-by-side version comparison.
     - Approvals stay bound to saved versions, never to the live draft.
   - **Before review.** Open comments, claims without a source and missing language variants all block review.
   - **Previews** per platform and per phone and desktop.
   - **Media library.**
     - Rights, licence, expiry and required alternative text.
     - The file type is read from the bytes, and active content is refused.
     - Renditions per platform are made in a worker.
     - Media can be attached to versions, so image and video platforms can now publish.
   - **Writing aids.**
     - Templates, approved message blocks and a crisis kit of pre-approved statements.
     - Linked language variants.
     - Style checks, rule-based first, with AI suggestions only through the gateway.
   - **Campaigns.** A planner with measured results, best-time suggestions explained from past data, and campaign reports on the M20 charts.
   - **Accounts and corrections.**
     - Scheduled token refresh, which marks an account as needing attention when it fails.
     - A social inbox for the institution's own accounts only.
     - Approval on phones with a fresh sign-in.
     - Withdrawal and correction on every platform in one action.
4. **AI controls** (migrations 0051–0053; [spec 03 §6.3–§6.13](../03-ai-agent-system.md)).
   - **Staff console.**
     - The staff console sets provider order, regions and models with a second super administrator's approval.
     - The database refuses any setting wider than the deployment allows.
     - Changes take effect without a restart.
     - Keys never enter the database or the screens; the console shows only whether each key is configured.
   - **Customer choices.**
     - Each customer chooses its permitted providers, on top of the country's regions.
     - It sees which provider and region served each task on a transparency page.
     - It sets monthly token or cost budgets with alerts. A cost budget counts only calls priced in its own currency; nothing is converted.
   - **Prompt library.**
     - Prompts are versioned and tested before release: quality, bias and safety checks.
     - A second super administrator releases each version, and only after a passing, non-regressing evaluation.
     - People's feedback on outputs feeds the evaluations after a manager confirms it holds no personal data.
   - **Retrieval and outputs.**
     - Retrieval over each customer's own approved documents, isolated per tenant.
     - Citations and a confidence level on every output; citations of material not given are dropped.
     - Streamed drafts in the studio, falling back to polling.
   - **Sovereign installations.** The self-hosted model is packaged for them, with no weights and no model names in the repository.
   - **Media and labels.**
     - Speech and image text extraction, through the provider chain.
     - AI-disclosure labels where the country's rules or the customer's policy require them.
   - **Kill switches.** Customers see each one with its status and reason.
5. **Mobile, collaboration and integrations** (migrations 0054–0056; [docs/integrations](../../integrations/README.md)).
   - **Phones.**
     - Web Push for critical alerts, with quiet hours. The payload carries no content, only an identifier.
     - The installable app polished for alerts and approvals.
   - **Collaboration.**
     - A recorded team channel per incident and per case.
     - Meeting links and minutes on incidents.
     - Revocable iCalendar feeds.
   - **Identity.**
     - Single sign-on with the customer's identity provider (OIDC and SAML, through Keycloak brokering), with approval in the staff console.
     - SCIM 2.0 provisioning that grants roles only through the owner's group mappings.
   - **Public API and webhooks.**
     - A read-mostly public API v1 preview for scoped, rate-limited workspace API keys.
     - TypeScript and Python SDKs, generated reproducibly.
     - Signed webhooks (Standard Webhooks) with retries, a delivery log, secret rotation, and address checks on save and before every send.
   - **Automation.** "When X then Y" rules from a closed list of actions. They can never publish, approve or delete; the person who drafts a rule cannot switch it on.
   - **Exchange.**
     - CSV and JSON import and export, and STIX 2.1 for threat indicators.
     - Watermarked exports.
     - Read-only briefing links with expiry and revocation.
   - **External access.** Time-boxed guest access for external counsel on one case, approved by a second person.
   - **Office connectors.** Microsoft 365 and Google Workspace as connector entries with simulators, off until configured.
   - **Partner portal.** A new application, `apps/partner-portal`, for certified partners. They sign in through their own identity provider and read through a narrow role.
6. **What stays off until the owner decides** (each is documented where it is switched on):

   | Feature | What switches it on |
   |---|---|
   | Coordinated-activity detection | Only in countries whose legal profile permits it |
   | Forensic web capture | Only in countries whose evidence law and legal pack permit it (`forensic_web_capture`), and with `WEB_CAPTURE_ENABLED` |
   | Translation, speech-to-text and image text extraction | Per tenant or national environment, once providers and regions are chosen |
   | Streamed AI responses and alternative models | Per deployment |
   | Web Push, guest access, briefing links and the public API | National switches, plus the customer's own consent; the limits are set when switched on |
   | Case webhooks and the social inbox | Case webhooks with `CASE_WEBHOOKS_ENABLED`; the social inbox needs a retention period (`INBOX_RETENTION_DAYS`), and there is no default |

7. **Where the workstreams met, the merge keeps one mechanism each.**
   - **Notification rules.** Three later migrations (0044, 0045, 0054) each redefined the notification recipient rules. Each later one now carries every earlier kind, so none is lost.
   - **AI task runner.** It combines the prompt library, citations and media (workstream D) with the case assistant (workstream B). A case task reads only its case's records, never the customer's general documents.
   - **Roles.** Evidence custodians may use AI tasks (workstream B). The AI control pages keep their earlier roles.

## Consequences

- **Tests,** on the merged code:

  | Suite | Passed |
  |---|---|
  | Database | 3,460 checks |
  | Core API, unit | 2,344 |
  | Core API, integration | 457, including isolation and security acceptance |
  | Design system | 179 |
  | Shared application code | 91 |
  | Client portal | 138 |
  | Agency portal | 92 |
  | Staff console | 82 |
  | Partner portal | 4 |
  | Website | 101 |

  Also:
  - The type check and every build pass.
  - The public API document and SDKs regenerate with no difference, and the SDK tests pass.
  - The policy checks pass.
  - The monitoring checks pass: 69 alerts, each with a runbook, ten of them new (THY-MON-50 to 59).
- **Isolation fixes.** The workstreams' own isolation tests found and fixed seven cross-customer leaks before the merge:
  - AI budgets;
  - knowledge documents;
  - five child lists (meetings, minutes, case guests, webhook deliveries, automation runs).
- **Test site.** It runs M21 with sign-in and real data, and the client portal's live updates connect to the real API. The partner portal is not deployed there yet.
- **Not verified:**
  - **Live external services.** No real AI provider, push service, identity broker, office suite or customer webhook endpoint was called; simulators stood in for each.
  - **Live delivery across real API replicas.** It was tested in one process. The AI draft stream needs the worker in the API process; otherwise the studio polls.
  - **Screenshots.**
    - Some screenshots use a mock API: live intelligence, AI controls, and two content-studio screens.
    - None were taken of the partner portal or the staff console's single sign-on page.
  - **The capture worker and the media tools.**
    - The capture worker has no deployment manifest yet.
    - Capture screenshots need a headless browser on its image.
    - The deployed API image's `ffmpeg` was not checked; without it, media stays in processing.
  - **French and Arabic wording.** It is drafted by engineering and awaits professional review, as for M20.
  - **Four older client-portal end-to-end tests** look for the language and sign-out controls where they were before M20 moved them into the user menu. They need updating.

## Owner decisions still open

- **Per country:**
  - which countries permit coordinated-activity detection;
  - which countries permit forensic web capture (counsel approves each legal pack).
- **Providers:** translation, speech and image providers and their regions; the embedding provider, if vector retrieval is wanted.
- **AI entity extraction:** on by default where a permitted AI provider exists, or opt-in?
- **Sovereign and external access:**
  - Web Push for sovereign installations;
  - the limits for guest access and briefing links;
  - the public API's first scopes (proposed: `alerts:read`, `incidents:read`, `cases:read` metadata only, `publications:read`).
- **Case assistant:** whether cases under an authorisation for named individuals stay excluded (built so).
- **Briefings and documents:**
  - which organisation is responsible for briefings;
  - whether PDFs may ever be viewed inline (download-only today);
  - a brand font licence for the PDF custody report, which prints Latin script only today.
- **Deployment settings:**
  - `ffmpeg` in the API image;
  - the inbox retention period;
  - the media delivery address and signing key;
  - the capture worker's deployment and headless browser.

## Alternatives considered

- **An external search engine:** not chosen. PostgreSQL full-text search keeps search inside each country's database and under its row-level security, with no new service to run in sovereign installations.
- **WebSockets for co-editing and live updates:** not chosen. Server-sent events and append-only HTTP updates pass through any proxy and any replica, with no sticky sessions.
- **A vector database for retrieval:** not chosen. Full-text retrieval needs no new service. pgvector can be added behind a capability check once an embedding provider is chosen.
- **Building the switched-off features later:** rejected. Building them now and keeping them off lets each owner decision switch a tested feature on, rather than start new work.
