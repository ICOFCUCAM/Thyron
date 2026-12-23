# ADR-0043: Gap closure: the contract lifecycle, money and capacity, the intelligence workspace, platform operations, the public website, and Uganda (M18)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (owner decision D-36, 2026-12-23; implemented in M18) |
| Date | 2026-12-23 |
| Reconciliation item | — |
| Deciders | THYRON owner (D-36), on THYRON engineering's proposal |

## Context

On 2026-12-23 the owner asked for everything specified to be compared with what is built, and for every gap to be closed, including a professional upgrade of the public website (D-34). Three read-only audits ([gap audit](../../audit/2026-12-23/README.md)) checked each requirement against the code. They found:

- a deep, tested backend whose apps exposed only part of it;
- commercial tables with no API or screen;
- events written to the outbox but never delivered;
- no metering of licence limits, no just-in-time staff access, and retention for one data class only;
- two broken workflows (accepting an invitation, verifying a cited source);
- a public website that still described the product it was copied from;
- no Uganda configuration (D-32).

M18 closes the gaps that software can close. Business and legal activities get the documents and templates they need, not invented facts. The work ran on six branches in parallel. Each was reviewed and merged, and every suite passes on the merged code.

## Decision

1. **Contract lifecycle** (migration 0035; spec 11 §4, §9, §10.3, §16, §17; C-003, C-006, C-008, C-011).
   - **Approvals.** The §16 approval matrix is data. A contract's authority follows from its edition and terms. A super administrator names each approver in a capacity (commercial, legal, security, executive, board). An approval names the person and their position, comes from someone other than the recorder, and is bound to the exact terms: changed terms need new approvals. Nobody types who approved: `approved_by` is written from the recorded approvals at signature.
   - **Signature** needs the §9.1 document set for the contract type. Documents are versioned and never change.
   - **Amendments** are drafted, approved the same way, and applied on their effective date by the control plane's contract-lifecycle check. That check has its own login and never runs on a data plane.
   - **Other records.** Maintenance periods gate a perpetual licence's updates. Payment milestones stay within 100% and are accepted only by the customer's acceptor, or by THYRON with evidence. SLA commitments are recorded. Renewal alerts are raised at the contracted notice windows.
   - **API and screens.** The API and the staff screens cover all of the above (renewals and approvers in the staff console). The contract test now derives the controllers from the application module, so a declared operation without code, or code without a declaration, fails in both directions. Alerts THY-MON-40 and THY-MON-41.
2. **Money and capacity** (migration 0036; spec 11 §5–§8, §11–§14).
   - **Price catalogue.** It is versioned data with effective dates and price bands per currency. Only THYRON commercial administration can read it, and it is marked as proposed opening prices.
   - **Value lines.** Contract value lines are kept in the contract's currency. The §4.2 guidance (perpetual fee about 3–5 times the annual subscription; maintenance 18–22% of the perpetual fee) and the catalogue bands are warnings: a line outside them is kept only with a justification.
   - **Revenue.** Revenue schedules follow the recognition rule of each line. Contracted, recognised, invoiced and collected money are kept apart. Invoices stay within their lines and balances.
   - **Reporting.** The finance screen shows ARR, ACV, TCV, renewals, attachment, backlog, concentration and currency exposure in a chosen reporting currency, plus the §12 scenario model. Pilots are recorded.
   - **Usage limits** are metered and enforced, including the per-customer API rate limit (shared across replicas through the database by default). Customers see their licence, limits and use without any price, in the client portal's Settings and the agency portal's Licence and usage page.
3. **Intelligence workspace** (migration 0037; spec 19).
   - **Customer screens** cover legal authorisations, sources and collectors, collection tasks, alerts, observations, threat indicators, cases, findings, evidence and chain of custody, court exports, and an oversight view for auditors.
   - **Threat detection.** Minimum threat-detection rules are data (keywords, a pattern, volume in a window, a credibility threshold). They are drafted and activated by analysts and never edited. Indicators are unique per workspace and type, false positives stay marked, sightings are append-only, and an alert is escalated to an incident or a case once.
   - **Fixes.** Accepting an invitation and verifying a cited source now work in the apps.
4. **Platform operations** (migration 0038; specs 05 §4, 08, 20–23).
   - **Outbox relay.** It delivers events in order per aggregate, retries with exponential back-off, and sets poison events aside as dead letters that staff can view, replay or discard. Subscribers are idempotent. An external broker can be plugged in through an interface; none is built in.
   - **Notifications.** Notifications have rules, preferences and an e-mail queue. E-mail is off until a deployment configures a provider. Legal authorisations are announced 30 and 7 days before they expire.
   - **Just-in-time staff access.** It needs two people, a reason and a scope (support view, event replay, tenant deletion). It lasts at most 4 hours and is audited. Tenant deletion and the replay of a customer's events need a grant.
   - **Emergency controls.** Customers can suspend all publishing or all AI work. A THYRON suspension is not theirs to lift. Staff have screens for AI agent and task switches and rate limits.
   - **Compliance screens** cover data-subject requests (locate, export, erase with confirmation), legal holds, retention policies, runs and reviews, the audit log with chain verification, and staff access grants.
   - **Retention** covers the 14 data classes of spec 22 §4 and never touches a workspace under legal hold.
   - **Session restore.** A reload keeps the user signed in by asking the identity provider again with `prompt=none`. No token is stored; only a non-secret marker is.
   - **Monitoring.** Alerts THY-MON-45 to THY-MON-47 with runbooks.
5. **Public website** (`apps/web`; spec 01, 11, BRAND). A truthful institutional site, built to static pages with an image that serves them under nginx with security headers. Content:
   - pages: platform, capabilities, editions, deployment models (sovereign deployment included), trust and security, responsible use, governance, partners, procurement, about and contact;
   - legal pages: privacy, terms, accessibility and cookies;
   - English, French and Arabic, with right-to-left layout;
   - no price, figure or claim that is not in the specifications, and no country default.

   It replaces the copied homepage on the test site (thyron.deploypro.us).
6. **Uganda and corrections** (migration 0039; D-32).
   - **Uganda.** The country configuration, the English (Uganda) language pack (Swahili and Luganda unchanged, four packs in beta), and the legal question pack for counsel. The national pilot test now runs for the US, Ghana and Uganda. Nothing defaults to Uganda.
   - **Corrections.** The specifications no longer name the US as the first market. Stale counts and traceability rows are corrected.

## Consequences

- Every gap the audit found that software can close is closed. What remains are owner choices and outside activities, listed below.
- **Database.** 39 migrations and 34 test files: 2,154 checks pass.
- **Core API.** The type check is clean; 1,440 unit tests and 364 integration tests pass.
- **Web.** The web packages pass their tests (web-core 81, ui 106, client-portal 64, agency-portal 85, global-admin 70) and the repository type check is clean. Release tools pass 163 tests; the development identity provider passes 26.
- **Checks.** The policy and monitoring checks pass (57 alerts, 57 runbooks).
- **Two usage views.** A customer can read usage at `/commercial/usage` (from the contract lifecycle work) and at `/commercial/capacity` (licence, limits, use and API rate, from the money work). Both are kept. The screens use `/commercial/capacity`. One could be retired later.
- **Not proven outside this environment:** prompt-less sign-in with a real identity provider (tested with the development one), a real e-mail provider and message broker, the alerts in a real Prometheus, and the website's translations by a professional translator.
- **Fixture shortcut.** Money test 31 signs its fixture contract in a superuser step that bypasses the triggers, because signing is tested in 32.

## Owner decisions still open

- **Contract lifecycle:** confirm the renewal notice windows (90 and 30 days); whether licence terms may be edited after signature other than by amendment; and the name of the licence-renewal event that the notification rule listens for (`commercial.renewal_alert.raised` is a placeholder).
- **Money:**
  - the reporting currency;
  - the recognition rules, for the deployment accountant's review;
  - whether `connected_accounts` 0 means unlimited;
  - the rate-limit backend per deployment (database by default).
- **Platform operations:**
  - the e-mail provider per deployment;
  - whether to add a message broker;
  - the 4-hour grant maximum and the three scopes;
  - who may lift a customer's AI suspension;
  - per-kind choices for staff notices.
- **Website:** the enquiry e-mail address, the security contact, branding assets, the legal entity's details for the legal pages, and professional translation.
- **Uganda:** the pilot customer, and the region (placeholder `ug-incountry-1`).
- **Earlier choices still open:**
  - the cloud provider and regions ("Wankong" to be confirmed);
  - the production sign-in provider;
  - the HSM and its key holders;
  - the AI provider, key, model and region;
  - platform registrations and first public sources;
  - where the efficiency environment runs;
  - the stack deviations in [05 §2.0](../05-technical-architecture.md#20-as-built-stack-deviations-pending-owner-decision-gap-audit-2026-12-23).

## Alternatives considered

- **Price catalogue in code or in the website:** rejected. Prices are data that commercial administration changes, and they are never public.
- **Hard limits on the pricing guidance:** rejected. The guidance is a warning with a recorded justification, because real contracts negotiate.
- **Storing tokens in the browser for session restore:** rejected. A prompt-less sign-in at the identity provider keeps no secret in the browser and needs no backend-for-frontend.
- **A built-in message broker:** deferred. In-process subscribers with an adapter interface work now, and the owner can choose a broker later.
- **Keeping the copied homepage and changing only its words:** rejected. Its structure described another product, so the site was rebuilt on the specifications.
