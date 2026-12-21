# 17 — Decisions log

[← Specification index](README.md)

---

## 1. Decisions taken, in order

| # | Date | Decision | Source |
|---|---|---|---|
| D-01 | — | Two operating modes: licensed software (SaaS) and managed operations; the platform remains proprietary IP | A |
| D-02 | — | The platform is configurable per nation: each subscribing nation selects its own services, while individual organisations keep control of their own workspaces | B |
| D-03 | — | Initial country: United States | C |
| D-04 | — | Hosting: hybrid | C |
| D-05 | — | Commercial model: both SaaS / licensing and managed services | C |
| D-06 | — | The platform must be a global platform usable by any nation or system; the US is only the first deployment profile | D |
| D-07 | — | Commercial baseline per source E, section 18 (target markets, three deployment models, two licensing models, pricing catalogue, IP and data ownership, contract durations, financial scenarios) | E |
| D-08 | 2026-12-21 | Product name: **THYRON**. The earlier working name is not used in any document | Owner |
| D-09 | 2026-12-21 | Global Architecture Specification 2.0 (source F) adopted as the engineering baseline for implementation: 12 non-negotiable principles, stack, repository structure, initial SQL, API catalogue, event catalogue, milestones M1–M12 and build order | F |
| D-10 | — | Pricing and account limits are configurable commercial parameters, not fixed architectural restrictions | F |

## 2. Baseline 1.0 decisions table (source C, with later changes marked)

| Decision | Baseline | Later change |
|---|---|---|
| Product | (working name) | THYRON (D-08) |
| Engineering baseline | Baseline 1.0 | Global Architecture Specification 2.0 (D-09) |
| Initial country | United States | — |
| Future expansion | Multiple countries | Any nation or system (D-06) |
| Customer structure | Multi-client agency | Configurable organisation types and hierarchy (D-06; R-09) |
| Account capacity | 1,000+ | — |
| Hosting | Hybrid | Vendor-operated, customer-operated and hybrid (D-07) |
| Commercial model | SaaS + managed services | Subscription + perpetual licensing, implementation, managed services (D-07) |
| Architecture | Modular, multi-tenant | — |
| Backend | NestJS | — |
| Frontend | Next.js | — |
| Database | PostgreSQL | — |
| AI | Provider-independent orchestration | — |
| Security | Zero Trust | — |
| Deployment | Kubernetes | — |
| IP model | Proprietary | — |
| Initial roadmap | 12 months | Milestones M1–M12 and F's build order (D-09) |

## 3. Decisions still open

| # | Question | Raised by |
|---|---|---|
| O-01 | Does a self-service tier for small organisations survive E's pricing? (R-03) | A, C vs E |
| O-02 | Are political organisations a customer category under E's positioning? (R-04) | D vs E |
| O-03 | Approve the unified module catalogue (R-05) | B, C, E |
| O-04 | Approve the commercial-to-technical deployment mapping (R-06) | C, E |
| O-05 | Approve the configurable organisation hierarchy model (R-09) | C, D |
| O-06 | Approve the commercial schema (R-10) | E |
| O-07 | Commission the technical specification of the intelligence modules (R-11) | E |
| O-08 | One home for the "Extensive national implementation" price line (R-12) | E |
| O-09 | Group ecosystem: is WANKONG the parent, and which group products does THYRON use? (R-14) | A |
| O-10 | Legal entity, operating jurisdiction of the company itself, and first pilot customer | E §14.4 |
| O-11 | Reinstate a compliance agent, or leave compliance checking wholly to the compliance service? (R-16) | A, C vs F |
| O-12 | Approve F's API paths over C's, and the split between requesting review and recording approval (R-17, R-18) | C, F |
| O-13 | Approve the RLS hardening (R-20) before M1's first migration | F |
| O-14 | Approve the event additions in 05, section 4.3 (R-21) | C, E, F |
