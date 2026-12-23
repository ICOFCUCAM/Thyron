# Gap audit, 2026-12-23

The owner asked for every specification to be compared with what is built and for the gaps to be closed, including a professional upgrade of the public website. Three read-only audits checked each requirement against the code, with file and line evidence:

| Report | Scope |
|---|---|
| [commercial.md](commercial.md) | Spec 11 (commercial architecture, all 18 sections), 15 (intellectual property), 16 (group ecosystem) |
| [product-platform.md](product-platform.md) | Specs 01–10 and 19 (product, platform, AI, accounts and publishing, technical architecture, database, API, security, governance, deployment, intelligence modules) |
| [operations-website.md](operations-website.md) | Specs 00, 13, 14, 17, 18, 20–25 (acceptance tests, decisions, NFRs, threat model, data governance, operations, traceability, risks) and the public website |

## Main findings

1. **The backend is deep and tested; the apps expose only part of it.** Of the intelligence modules only incidents have screens; authorisations, sources, collection tasks, alerts, threat indicators, cases, findings, evidence, custody and court exports are API only.
2. **Commercial systems (spec 11 §17):** contracts, licences, terms, module entitlements, deployment registrations and data export are usable. Amendments, contract documents, maintenance periods, usage limits and records, milestones, SLA commitments, renewal alerts, invoices and payments are tables with no API or screen. No fees on licences, no price catalogue, no separation of contracted, recognised, invoiced and collected revenue, no financial metrics, and the §16 approval matrix is enforced only for board-level licences and sovereign deployments.
3. **Platform plumbing:** events are written to the outbox but nothing delivers them (no notifications); usage is not metered and licence limits (users, accounts, API rate) are not enforced; just-in-time staff access is missing; retention runs only for observations.
4. **Two broken workflows:** an invited person cannot accept an invitation in any app, and a cited source cannot be verified in the app, so such content cannot be approved.
5. **The public website still describes the product it was copied from** (an acquisition exchange with sale fees and figures), its links loop back to the homepage, there are no legal pages, and its security headers are not sent.
6. **Uganda (D-32)** has no country file, language pack or legal question pack yet, and several specs still name the US as the first market.

The closure plan is milestone M18 in [the roadmap](../../spec/12-roadmap.md) (§2.4).
