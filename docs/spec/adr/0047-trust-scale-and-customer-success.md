# ADR-0047: Trust, scale and customer success: the customer trust centre, customer-managed keys and control evidence, performance and scale, reliability and operations, and customer success and commercial (M22)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (owner decision D-46, 2026-12-24; implemented in M22) |
| Date | 2026-12-24 |
| Reconciliation item | — |
| Deciders | THYRON owner (D-46), on THYRON engineering's proposal |

## Context

M20 made THYRON look premium (ADR-0045, D-42) and M21 made it work in depth (ADR-0046, D-44). The premium upgrade review ([audit](../../audit/2026-12-24/premium-upgrade.md)) left items 201–245: what a customer needs to trust THYRON, what THYRON needs to run at a whole country's volume, and what customers need to be brought on, trained and served.

The owner adopted M22, "Trust, scale and customer success" (D-45; [roadmap §2.8](../12-roadmap.md)), with all five workstreams. Features that depend on an open owner decision were to be built but left off. Five agents built the workstreams in parallel, each with its own migrations, database tests and alert numbers; they were then merged, reconciled and tested together.

Items that are earned outside the product are not built: ISO/IEC 27001, SOC 2 Type II and national certifications (207), the yearly independent penetration test (208), a bug bounty (209), a customer advisory board (238), analyst relations (244) and awards (245). M22 builds what supports them, and nothing claims them before they are real.

## Decision

1. **Customer trust centre** (migrations 0057–0059; database tests 47–48; [spec 09](../09-governance-compliance.md), [spec 22](../22-data-governance.md), [identity](../../identity/README.md)).
   - A security centre in the client portal (`/trust`): sign-in history, known devices and live sessions with revocation, passkeys, the workspace's API keys and the THYRON staff access granted to the customer. Sign-ins are recorded when the API first sees a token; the device is a random browser id, never a fingerprint; no IP address is stored.
   - Risk-based sign-in: a new device, or a country unusual for the person (from the edge header only), asks for step-up and sends a notice. Switch `risk_based_sign_in`, off.
   - Passkeys (WebAuthn) through Keycloak: realm option `--customer-passkeys off|option|default` (default `off`) and the national switch `passkeys`, off.
   - "Stored in …" on cases, evidence, observations and content versions, read from the deployment, never assumed.
   - Compliance reports one click away (data-subject requests, retention, legal holds) as CSV and print.
   - Explainability: "why this alert fired" from the alert's own rule (never another tenant's rule; watchlist values hidden from non-investigators) and "why was this refused" on every 4xx problem, from a catalogue keyed by problem code.
   - A customer-verifiable audit chain: an export of the customer's chain segment with hashes and a published verifier (TypeScript CLI and Python, `tools/audit-chain-verifier/`, format in `FORMAT.md`); tests show tampering is detected.
   - Transparency reports of government and authority requests and refusals; only records approved for publication count, and publishing is off until a super administrator sets a cadence.
   - An ethics review before sensitive use cases are switched on (coordinated-activity detection, forensic web capture, watchlists of individuals, guest access): named reviewers, at least two, never the requester. It is an extra gate; it never replaces the country gate.
   - Plain-language policy summaries beside the legal text, versioned, approved by a second super administrator.

2. **Customer-managed keys and compliance evidence** (migrations 0060–0062; database tests 49–50; [spec 08 §8](../08-security.md)).
   - Customer-managed keys per tenant (envelope encryption): a per-tenant data key seals evidence, media, collected content, exports and credential-vault secrets; the tenant's key-encryption key stays in its key service (Vault Transit adapter; a simulator for tests, refused in production; no cloud-vendor default). Rotation re-wraps data keys; revocation and restoration need a second person and the key's name typed, and the screens say exactly what becomes unreadable. Text held in database tables (drafts, case notes, knowledge documents) is not sealed, because that would break in-database search; this is stated in the product and the pack. Switch `customer_managed_keys`, off; then a two-person enable per tenant.
   - Automatic control evidence: 10 mechanisms and a 28-row catalogue mapped to ISO/IEC 27001 Annex A and SOC 2, collected on a schedule into a hash-chained table, shown in the staff console (`/assurance`) and exported for auditors. It says "evidence for", never "certified"; a mechanism with no pipeline yet shows as missing.
   - Vulnerability disclosure: a policy page in English, French and Arabic (marked draft until counsel approves it), `security.txt` generated from deployment configuration (a contact only once the production contact is set), a staff intake with triage (`/security`), and records of penetration tests and bug bounties that stay empty until real.
   - A procurement-ready security and privacy pack with four reference architectures (shared regional, dedicated, sovereign national, air-gapped), generated from the specifications by `tools/assurance/security_pack.py` with a reproducibility check; sub-processors appear only when a deployment lists them.

3. **Performance and scale** (migration 0063; database test 51; [spec 20 §15](../20-non-functional-requirements.md)).
   - Route-level code splitting in the client portal, agency portal and staff console (`lazyScreen`, one chunk per screen), prefetch on hover and focus, lazy charts and map, and long-lived caching of hashed assets only. Bundle and first-paint budgets are checked in CI (`tools/perf/`).
   - The message catalogues of languages other than English load on demand, so each application ships only its fallback language in its first script.
   - Real-user page speed by country, measured by THYRON itself: no third-party script, no cookie, no identifier, no IP address; nothing from browsers with Do Not Track or Global Privacy Control. Switches `RUM_ENABLED` and `THYRON_RUM_ENABLED`, off.
   - An optional read replica for dashboards and analytics with fallback to the writer, and per-tenant cached aggregates keyed by tenant, workspace, roles and parameters (tests show a cache never answers another tenant).
   - The outbox relay can also publish to NATS JetStream with exactly-once effect (`EVENT_BROKER`, default `none`); a Kafka adapter is not built.
   - Search reaches its full-text index under row-level security (about 200 ms to 2–6 ms on 200,000 documents); a retention-aware partitioning plan is written, not built.
   - Repeatable national load tests (`tests/load/national.js`) sized by a per-country profile with no default country, and a launch gate (`tests/load/national/gate.py`) that a reduced run can never pass.

4. **Reliability and operations** (migrations 0066–0068; database tests 53–54; [spec 23 §11](../23-operations.md)).
   - Zero-downtime deployments: readiness gates checked by policy, a canary step that reads SLO burn and rolls back (`infra/tools/canary.py`, a script rather than Argo Rollouts so air-gapped installations need no extra component), and a migration check that refuses unmarked destructive SQL after 0056.
   - The control plane's stateless parts active–active across two regions (`infra/regions/control-plane.yaml`), one database writer; the second region is configured but disabled.
   - Scheduled chaos tests of pod, node, zone and database failover, in staging only; production needs two explicit switches.
   - Backups proven by scheduled restore tests into a scratch database (the CronJob is suspended by default); THY-MON-11 also fires when none has passed for two days.
   - Synthetic journeys every 15 minutes (sign-in, dashboard, alert, incident, case, publish approval, website), with SLO `synthetic-journeys`. NFR-AV-05 asks for every 5 minutes; the deviation is recorded for the owner.
   - Service levels per edition as versioned placeholders until a second super administrator approves them; monthly measured reports per customer.
   - A customer-facing status page as its own small app (`apps/status`): no sign-in, no cookies, three languages, double opt-in e-mail subscriptions; it publishes nothing until configured (`STATUS_PAGE_ENABLED`, off).
   - Support tickets with priority, SLA timers from the edition's approved level, assignment, escalation and links to status incidents, in the staff console and the client portal; internal notes are never shown to the customer.
   - Release notes generated from changes; French and Arabic marked "machine-assisted, awaiting review", or "translation pending" without the AI gateway.

5. **Customer success and commercial** (migrations 0069–0071; database tests 55–56; [spec 11](../11-commercial-architecture.md)).
   - A guided pilot: criteria with metric, target, owner and due date, measured from product data, seen by the customer and by staff, ending in a pilot review report.
   - An onboarding wizard (`/onboarding`): organisation, people, accounts, sources, first alert rule; resumable, and a step the person's role cannot do says who can.
   - A training sandbox: labelled example data with invented organisations; the trainer chooses language and time zone (no defaults); it can be reset, never publishes, connects no account, runs no AI task or collection, and is not metered. Switch `training_sandbox`, off.
   - A training academy: versioned courses, lessons and quizzes, per-person progress, PDF certificates with a public verification code, and a partner track. One real English course; French and Arabic drafts marked for review. Switches `training_academy` and `ACADEMY_PARTNER_TRACK`, off.
   - For THYRON staff: a health score per customer (adoption, usage, issues, renewal), each component explained, visible to commercial administrators only; renewal and expansion insights; quarterly business reviews from real records with no invented benchmarks.
   - Invoicing per country: a configuration of legal entity, tax and invoice rules is approved by a second person who names counsel and an accountant; without one, an invoice is refused (`billing.country_config_required`). Uganda is seeded as a draft "to be confirmed by counsel and an accountant", not active.
   - A self-service billing view for tenant owners and billing roles (invoices, payments, statements, PDFs), with no catalogue prices.

6. **Monitoring.** Ten new alerts, THY-MON-60 to THY-MON-69, each with a runbook: sign-in risk spike and audit-chain export failing (A), key service unreachable and control evidence stale (B), page load above budget and broker publish lag (C), synthetic journey failing and failover test failing (D), invoice generation failing and sandbox reset failing (E).

## Consequences

- **Behaviour change:** an invoice is now refused unless the customer's country has an approved invoicing configuration. Existing invoices are untouched.
- **Ethics gate:** switching on the four sensitive use cases now needs an approved ethics review as well as the country gate. Database tests 36, 40 and 45 and one integration test gained an approved-review fixture.
- **Reconciliations made at merge:** shortcut letters (the staff console's reliability page uses `j`, as security has `y`; the client portal's sandbox uses `k`, as the trust centre has `r`); A's, B's, D's and E's screens were added to C's lazy screen lists; one metrics row kept in its newer form; the security pack rebuilt; and, because the merged client portal and staff console were over their first-script budgets (323.8 kB of 300 and 257.6 kB of 240), French and Arabic catalogues now load on demand (client portal Arabic and French in two parallel halves, to stay under the 50 kB lazy-chunk budget).
- **Verified together:** on the merged code, the database suite, core-api unit and integration suites, every web package's tests, the root typecheck and builds, the policy, monitoring and migration checks, the contract and SDK checks and the security pack check pass; exact counts are in the merge record below.
- **Not verified here:** a real Keycloak (sessions and passkeys used the simulated broker), a real Vault Transit server, NATS and a read replica under load, a real Kubernetes cluster for canaries, chaos and the restore CronJob, synthetic journeys against a live deployment, GitHub workflows running, actual FlyttMail delivery, and a real screen reader. French and Arabic texts need professional review.
- **Measured misses:** in the local national rehearsal (600,000 observations, one API process), search p50 was 386 ms against a 300 ms target, because one very common word matched 10% of documents; every other class met its target, and the same run without the dashboard cache failed. The rehearsal says the cache, a replica or both are needed at national volume.

### Merge record (M22)

| Suite | Result on the merged code |
|---|---|
| Database tests | all passed, 3,969 checks |
| core-api unit | 2,795 passed |
| core-api integration | 40 suites, 519 passed, 1 skipped |
| Web packages | ui 183, web-core 96, status 10, client-portal 177, agency-portal 92, global-admin 106, partner-portal 5, web 107 |
| Checks | typecheck 0 errors; builds pass; policies, monitoring (79 alerts, 79 runbooks), migrations, contract (590 paths, 743 operations), SDKs and security pack current; bundle budgets met (first script, gzip: client portal 223 kB of 300, staff console 190 of 240, agency portal 182 of 190, partner portal 129 of 130) |

## Owner decisions still open

1. Which key services each country accepts for customer-managed keys, and whether Wankong Inc's key-holding role (D-37) extends to them.
2. Whether text kept in database tables should also be sealed by the customer key, at the cost of in-database search.
3. Passkeys: default or option, per realm and environment.
4. Risk-based sign-in: where to switch it on.
5. Whether audit-chain exports should be signed.
6. Transparency reports: what is published and how often; ethics reviewer roles and minimum number.
7. Real-user page speed: where to switch it on (with a privacy notice first) and which edge header to trust.
8. The message broker (NATS, Kafka or none), the replica count and the dashboard cache lifetime.
9. Search ranking of very common words if a real national run confirms the miss, and the partition key for search documents.
10. The second Contabo region for the active–active control plane.
11. Where the status page is hosted, and the service levels promised per edition (commercial commitments).
12. The synthetic-journey frequency (15 minutes built; NFR-AV-05 says 5).
13. Who writes the academy's courses, and what the training sample data may show.
14. The invoicing entity, tax and invoice rules per country, starting with Uganda, confirmed by counsel and an accountant.
15. The production security contact, counsel's approval of the vulnerability disclosure page, whether to run a bug bounty, which certification comes first, and the penetration-test firm.
16. When to turn on the sandbox, academy and partner-track switches.

## Alternatives considered

- **Argo Rollouts for canaries.** Rejected for now: a script on Prometheus works in every deployment mode, including air-gapped, without another controller.
- **A third-party real-user monitoring service.** Rejected: it would send people's page loads to a third party; THYRON measures itself with no identifiers.
- **Sealing every database text field with the customer key.** Not done: it would break search inside the database. Left as an owner decision.
- **A hosted status-page product.** Rejected for now: its own small app can be hosted apart from the platform wherever the owner chooses, in every language, with no tracking.
- **Default invoice rules per country.** Rejected: THYRON has no country defaults; a country invoices only with an approved configuration.
