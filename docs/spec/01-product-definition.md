# 01 — Product definition and principles

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-01 |
| Version | 1.1 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-21 |

---

## 1. Executive architecture decision (source F)

THYRON is a global communications intelligence and operations platform.

It provides a common software foundation for governments, public institutions, political organisations, communications agencies, NGOs and enterprises.

Customers select their country, organisational structure, modules, integrations, languages, account capacity and hosting requirements.

The core software remains common across all countries. Country-specific differences are managed through versioned configuration packages.

| Property | Baseline |
|---|---|
| Document type | Product and Engineering Baseline |
| Architecture | Global, Multi-Tenant, Modular, Hybrid |
| Initial deployment | The first launch country is chosen by the owner (currently Uganda, [D-32](17-decisions-log.md)); no country is a default. The source named the United States, the first market planned before D-32 |
| Future deployment | Any supported national jurisdiction |
| Ownership | Proprietary |
| Status | Engineering baseline for implementation |

### 1.1 Non-negotiable architecture principles

1. Global-by-design.
2. Country-independent application logic.
3. Multi-tenant isolation.
4. Configurable organisational hierarchy.
5. Modular service activation.
6. Independent service boundaries.
7. Hybrid deployment.
8. Provider-independent AI orchestration.
9. API-first integration.
10. Transparent account ownership and communications governance.
11. Auditable AI and publishing operations.
12. Proprietary intellectual property.

### 1.2 Final product definition (source F)

THYRON is a proprietary, globally deployable, modular communications intelligence and operations platform that allows nations, institutions, agencies and organisations to configure, manage and operate their own communications environments through one extensible technology infrastructure.

Source E's commercial positioning, which governs how the product is sold, is in section 2 below (reconciliation R-01).

---

## 2. Current positioning (source E)

**THYRON is a proprietary institutional intelligence and digital operations infrastructure platform.**

It is designed for governments, enterprises and licensed agencies. Its commercial positioning is based on providing a configurable technology infrastructure for lawful public-source intelligence, digital threat detection, incident management, evidence preservation, communications operations and institutional coordination.

THYRON is not positioned primarily as a social media management application.

**One platform. Multiple markets. Three deployment models. Two licensing models. One proprietary technology foundation.**

The full commercial strategy, target markets, commercial objectives and editions are in [11 — Commercial architecture](11-commercial-architecture.md), sections 1 and 2.

---

## 3. Global platform principle (source D)

THYRON should be a global platform that can be used by any nation or system. This is a fundamental, non-negotiable product principle.

THYRON should not be designed as an American political communications platform. It should be a globally deployable communications intelligence infrastructure that any eligible nation, institution, organisation, agency or authorised system can configure and use.

The first launch country is chosen by the owner, currently Uganda ([D-32](17-decisions-log.md)); it will simply be the first deployment environment, configured like any other, and no country is a default. (The source named the United States, the first market planned before D-32.)

**One platform. Every nation. Configurable systems.**

| Property | Meaning |
|---|---|
| Global | Available across national markets |
| Modular | Customers select their services |
| Multi-system | Supports different institutional structures |
| Hybrid | Cloud and private deployment |

THYRON should be a global platform with configurable national environments, not a single-country application that is later adapted to other countries. The first launch country (chosen by the owner, currently Uganda, D-32; the source named the United States) is simply its first deployment profile. That decision determines whether the product can eventually serve many national markets through configuration rather than expensive redevelopment.

A new country should not require a new codebase. It should require a new configuration, regulatory assessment, approved integrations and deployment. That is the difference between building a political communications tool and building a global enterprise platform. (Source B)

The platform should be capable of supporting non-political institutional communications without changing its underlying architecture. That significantly broadens its potential customer base while keeping political-specific services subject to their own safeguards. (Source D)

---

## 4. Product definition (source A)

A unified intelligence, publishing and operations infrastructure for institutional communication organisations.

| Figure | Meaning |
|---|---|
| 1,000+ | Account capacity (first tested target: 1,000) |
| Multi-tenant | Agency architecture |
| AI-native | Agent orchestration |
| 24/7 | Monitoring capability |

The product has two operating modes:

1. **Software-as-a-Service / licensed software:** clients subscribe and operate their own environments.
2. **Managed operations:** the operator runs the technology and provides agreed services to clients.

The platform itself remains THYRON's intellectual property.

The intended end state is a proprietary enterprise platform that can serve several clients, manage 1,000 legitimately authorised social accounts, automate research and publishing operations, and provide a complete audit trail for every action.

---

## 5. Vision and operating principles (source C)

THYRON is an enterprise platform for managing communications infrastructure, content production, publishing operations, public information monitoring and analytics.

Its core purpose is to give an organisation one place to manage its legitimate activities across multiple digital channels.

- **Ownership:** proprietary platform.
- **Architecture:** multi-country, multi-tenant, modular, API-first.
- **Baseline 1.0 parameters:** first launch country chosen by the owner (currently Uganda, D-32; the source named the United States); hybrid deployment; licensed software plus managed services; scale target 1,000 connected accounts.

### 5.1 What the system supports

- Transparent institutional and political communications.
- Policy and legislative information.
- Public announcements and educational materials.
- Media and news monitoring.
- Multilingual content production.
- Editorial coordination.
- Authorised account management.
- Publishing and performance reporting.
- Public enquiries and factual responses.

Source E adds, as core capabilities:

- Lawful public-source intelligence.
- Digital threat detection.
- Incident management.
- Evidence preservation.
- Institutional coordination.

### 5.2 What the system never does

The platform will not provide covert influence operations, fabricated grassroots identities, artificial public support, deceptive engagement or undisclosed coordinated political activity. (Source C)

The product must not provide covert political influence operations, fabricated identities, artificial public engagement or unlawful mass surveillance. It must distinguish public-source intelligence from restricted personal data and enforce applicable legal authorisation requirements. (Source E)

The platform should support factual communication, public information and transparent civic engagement, not covert political influence operations. (Source B)

### 5.3 Product principles

| Principle | Requirement |
|---|---|
| Country independence | No country hardcoded into core application logic |
| Multi-tenancy | Strict client isolation |
| Modularity | Customers activate selected services |
| Transparency | Clear account ownership and affiliation |
| AI governance | Controlled AI permissions |
| Human accountability | Sensitive publication approval |
| Hybrid deployment | Cloud and private infrastructure |
| Portability | Exportable customer data |
| Extensibility | New platforms and countries through adapters |

---

## 6. Permanent product requirements (source D)

| Requirement | Status |
|---|---|
| Global-by-design architecture | Foundational |
| Multiple national environments | Required |
| Multiple organisation types | Required |
| Configurable organisational hierarchy | Required |
| Modular service selection | Required |
| Multilingual infrastructure | Required |
| Multi-jurisdiction governance | Required |
| Cloud, private and hybrid deployment | Required |
| Multi-client agency operations | Required |
| 1,000+ account capacity | Scale target |
| Independent tenant security | Mandatory |
| Transparent communications governance | Mandatory |

---

## 7. Customer categories (source D)

> **Owner decision D-12 (2026-12-21):** all six categories below are adopted ([ADR-0023](adr/0023-political-organisations-as-customers.md)).

| Customer category | Potential applications |
|---|---|
| National governments | Public information and government communications |
| Political organisations | Transparent political communications |
| Public institutions | Public announcements and information services |
| Communications agencies | Multi-client communications management |
| NGOs and international organisations | Public-interest information and campaigns |
| Enterprises | Corporate communications and media intelligence |

Each category gets its own configuration, available modules, permission model and governance requirements.

Source F confirms the same set: governments, public institutions, political organisations, communications agencies, NGOs and enterprises.

Source E groups customers into three sales markets — Government, Enterprise and Agency — see [11, section 1.1](11-commercial-architecture.md#11-target-markets). The six categories above are configuration types within those markets (reconciliation R-04).

Source C lists eligible customers as: communications agencies, political organisations, public-interest organisations and other eligible institutional clients.

---

## 8. Positioning history

| Stage | Positioning | Source |
|---|---|---|
| 1 | Political Communications Intelligence Platform | A |
| 2 | Configurable, multi-country political communications platform | B |
| 3 | National Communications Intelligence Infrastructure (US first) | C |
| 4 | Global communications intelligence infrastructure for any nation or system | D |
| 5 | Proprietary, globally deployable, modular communications intelligence and operations platform (engineering baseline) | F |
| 6 | **Proprietary institutional intelligence and digital operations infrastructure** (current commercial positioning) | E |
