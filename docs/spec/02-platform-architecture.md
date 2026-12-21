# 02 — Platform architecture

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-02 |
| Version | 1.1 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-21 |

The key architectural decision is to separate the global product, national environments, agency or organisation operations and individual client workspaces. This gives THYRON a reusable commercial foundation rather than a collection of country-specific applications. (Source C)

The core software is global; national configurations are independently governed. (Source B)

---

## 1. Five platform planes (sources D, F)

1. **Global Control Plane** — platform ownership, subscriptions, global configuration, software versions and service catalogue.
2. **National Configuration Plane** — country rules, languages, jurisdictions, data residency and available integrations.
3. **Organisation Management Plane** — government, agency, party, NGO and enterprise structures, users and permissions.
4. **Intelligence and Operations Plane** — AI, research, content, publishing, monitoring and analytics.
5. **Infrastructure and Security Plane** — cloud, private deployment, encryption, monitoring, resilience and audit.

The engineering baseline (source F) states the planes as:

| Plane | Responsibility |
|---|---|
| Global Control Plane | Platform administration, subscriptions, module catalogue |
| National Configuration Plane | Jurisdictions, localisation, regulatory profiles |
| Organisation Management Plane | Agencies, clients, institutions, departments |
| Intelligence and Operations Plane | AI, content, publishing, monitoring, analytics |
| Infrastructure and Security Plane | Deployment, encryption, monitoring, resilience |

### 1.1 Global Control Plane (source F)

Components:

- Global administration.
- Product catalogue.
- Module registry.
- Subscription management.
- Country registry.
- Software version management.
- Deployment registry.
- Connector registry.
- Global operational monitoring.

Global administrators must not automatically have unrestricted access to customer content or credentials.

> **Implemented (M2, 2026-12-21):** staff sign in through THYRON's own identity provider and work through the `thyron_platform_admin` database role. That role can change the global catalogue and read the customer list, and has no privilege on customer content, users, accounts, credentials, cases, licences or audit logs (migration 0013, tested in `database/tests/09_global_control_plane.sql`; [ADR-0025](adr/0025-global-control-plane-staff-access.md)).

### 1.2 National Configuration Plane (source F)

Every national environment has:

- Country identification.
- Applicable jurisdictions.
- Languages.
- Time zones.
- Currency.
- Regulatory configuration.
- Data residency configuration.
- Platform availability.
- Service availability.
- Security requirements.

A country profile is configuration, not a blanket legal approval.

> **Implemented (M3, 2026-12-21):** national environments, their settings, availability, jurisdictions and the rules registry are enforced in the database (migration 0014, tested in `database/tests/10_national_configuration.sql`) and served by the national API of `services/core-api`. Each country's national administrator works through the `thyron_national_admin` database role and reaches only its own environment. Every committed change needs a reason and becomes one immutable configuration version holding the whole package. Activation needs an approved data-protection profile, and rules are approved by a second person who names the qualified counsel ([ADR-0026](adr/0026-national-configuration-engine.md)).

### 1.3 Organisation Management Plane (source F)

Supports configurable hierarchies:

Organisation → Division → Department → Region → Office → Team.

The hierarchy must be extensible. It must not assume that every country uses the same administrative structure. (See section 7 and reconciliation R-09.)

**Implemented in M4 (editor).** Each organisation names its own levels and units, so two organisations of one customer can have different hierarchies (F-013). THYRON super administrators onboard customers; the tenant owner alone changes the structure; memberships come only from accepted invitations, with grant authority checked in the database; THYRON commercial administrators switch modules on per customer or workspace ([ADR-0027](adr/0027-tenant-management-and-membership-authority.md)).

### 1.4 Intelligence and Operations Plane (source F)

Includes:

- Research.
- Source verification.
- AI content creation.
- Media production.
- Editorial review.
- Publishing.
- Public information monitoring.
- Public enquiry management.
- Analytics.

AI operations must remain permission-controlled and must not manufacture public identities, artificial engagement or deceptive political support.

### 1.5 Infrastructure and Security Plane

Specified in [08 — Security](08-security.md) and [10 — Deployment and infrastructure](10-deployment-infrastructure.md).

---

## 2. Four administrative levels (source C)

```mermaid
flowchart TD
  G[THYRON Global Control Plane] --> US[National Environment: USA]
  G --> FC[National Environment: Future Countries]
  US --> AT[Agency or Organisation Tenant]
  AT --> CA[Client Organisation A]
  AT --> CB[Client Organisation B]
  AT --> CC[Client Organisation C]
  CA --> WA[Department and Team Workspaces]
  CB --> WB[Department and Team Workspaces]
  CC --> WC[Department and Team Workspaces]
  WA --> SA[Authorised Social Accounts]
  WB --> SA
  WC --> SA
  SA --> PA[Publishing and Analytics]
```

### Level 1: Global control plane

Owned and operated by THYRON.

Responsibilities:

- Product configuration.
- Subscription plans.
- Module catalogue.
- Country registration.
- Global security policies.
- Software version management.
- Platform connector registry.
- Infrastructure health.
- Product-wide audit and administration.

The global control plane should not have unrestricted access to customer content or private credentials.

### Level 2: National environment

The first environment is the United States.

Responsibilities:

- Country configuration.
- Localisation.
- Applicable legal and compliance rules.
- Platform availability.
- Data residency policies.
- National language settings.
- Political advertising compliance configuration where applicable.
- National service entitlements.

Future countries should be provisioned using the same configuration framework.

### Level 3: Agency or organisation tenant

The agency (or other organisation type, see section 7) purchases THYRON and manages multiple client organisations or units.

Responsibilities:

- Client onboarding.
- Staff management.
- Client subscriptions.
- Account assignments.
- Content operations.
- Service-level management.
- Client reporting.
- Billing and support.

### Level 4: Client workspace

Each organisation has its own independent environment.

Responsibilities:

- Its own accounts.
- Its own staff.
- Its own editorial calendar.
- Its own content library.
- Its own approval workflows.
- Its own AI usage.
- Its own analytics.
- Its own audit records.

A client must never be able to access another client's information.

Each national environment can serve multiple organisations. One political party must never be able to access another party's private workspace, account credentials, research or internal communications. (Source B)

---

## 3. National deployment model (source B)

THYRON is a configurable, multi-country platform rather than software designed for only one national market. The platform is country-independent at its core. When a new nation, organisation or agency joins, it configures its own operating environment without requiring a separate version of the software.

**One proprietary platform. Multiple nations. Independent national environments. Configurable services.**

| Environment | Role |
|---|---|
| Global Platform Headquarters | Owns the core platform, software, AI orchestration, security standards and product updates |
| Norway | Independent national environment |
| Uganda | Independent national environment |
| Cameroon | Independent national environment |
| Other nations | Configurable national environment |

Each nation should be able to select:

- Its country and applicable legal framework.
- Its languages.
- Its communication requirements.
- Its social media platforms.
- Its account capacity.
- Its AI capabilities.
- Its deployment and data residency preferences.
- Its subscription and service package.

The country selection should activate a corresponding configuration profile, not automatically assume that all services are legal or available there.

---

## 4. Global configuration engine (source D)

Every new customer begins with a configurable onboarding process.

```mermaid
flowchart TD
  P[THYRON Global Platform] --> S1[Select Country]
  S1 --> S2[Select Organisation Type]
  S2 --> S3[Select Operating Structure]
  S3 --> S4[Select Modules]
  S4 --> S5[Select Languages]
  S5 --> S6[Select Platforms]
  S6 --> S7[Select Hosting]
  S7 --> S8[Configure Security and Governance]
  S8 --> S9[Provision Customer Environment]
  S9 --> S10[Activate Services]
```

A customer should be able to select:

- Country or operating jurisdiction.
- Organisation type.
- Administrative structure.
- Required communication services.
- Supported languages.
- Social media platforms.
- Account capacity.
- AI capabilities.
- Data residency.
- Hosting model.
- Security requirements.
- Billing arrangements.

### 4.1 National configuration wizard (source B)

When a new country subscribes, its administrator enters a setup wizard with eight stages:

1. Country selection.
2. Organisation registration.
3. Legal and regulatory configuration.
4. Language selection.
5. Social media integration.
6. Service and AI module selection.
7. Account capacity and infrastructure.
8. Activation and verification.

### 4.2 Selection experience (source B)

The experience envisioned for a national administrator — "Create National Environment" (illustrative configuration experience):

- **Select country:** e.g. Norway.
- **Select account capacity:** 25, 100, 250, 500 or 1,000 accounts, or custom capacity.
- **Select required modules** (as many as needed), for example:
  - [x] National Intelligence
  - [x] Media Management
  - [x] AI Content Studio
  - [ ] Publishing Automation
  - [ ] Public Engagement
  - [ ] Media Monitoring
  - [x] Analytics and Reporting
  - [ ] Government Information
  - [ ] Election Information
  - [ ] Enterprise Security
- **Configuration summary:** Country Norway; account capacity 100; 4 selected modules (National Intelligence, AI Content Studio, Media Management, Analytics and Reporting).
- **Action:** "Generate configuration specification". In the demonstration this does not provision a live environment.

---

## 5. National Configuration Engine (source B)

A central component, the National Configuration Engine, manages:

- Country profiles.
- Country-specific regulatory rules.
- Language and localisation packs.
- Available platform integrations.
- Module entitlements.
- Account capacity.
- Data residency.
- Subscription configuration.
- Feature activation and deactivation.

```mermaid
flowchart TD
  GP[Global Platform] --> NCE[National Configuration Engine]
  NCE --> NO[Country Norway]
  NCE --> UG[Country Uganda]
  NCE --> CM[Country Cameroon]
  NCE --> OC[Other Countries]
  NO --> M1[Selected Modules]
  UG --> M2[Selected Modules]
  CM --> M3[Selected Modules]
  OC --> M4[Selected Modules]
  M1 --> W[Independent Client Workspaces]
  M2 --> W
  M3 --> W
  M4 --> W
  W --> AI[AI and Communications Services]
  AI --> PI[Authorised Platform Integrations]
```

---

## 6. Country-specific configuration (source B)

Every country has its own configuration package.

| Configuration | Norway | Uganda | Cameroon |
|---|---|---|---|
| Primary language | Norwegian | English | English/French |
| Additional languages | Selected by client | Selected by client | Selected by client |
| Legal framework | Country-specific | Country-specific | Country-specific |
| Platform availability | Verified locally | Verified locally | Verified locally |
| Data residency | Configurable | Configurable | Configurable |
| Account capacity | Selected | Selected | Selected |
| AI modules | Selected | Selected | Selected |

These are example configurations, not completed legal or platform-availability assessments.

The platform maintains a **country rules registry** that can be updated when regulations or platform requirements change.

---

## 7. Configurable institutional hierarchy (source D)

THYRON must not assume that every country has the same political, administrative or institutional structure.

For example, one customer might have a national headquarters and regional offices. Another might have states, provinces, districts and municipalities. Another might operate through ministries, departments and agencies.

The organisational hierarchy must therefore be configurable rather than hardcoded.

Source F names the default levels: Organisation → Division → Department → Region → Office → Team, extensible per customer.

Editor's note (reconciliation R-09): F's initial SQL ([06, section 4](06-database-schema.md#4-initial-sql-implementation-source-f)) keeps the `agencies → clients → workspaces` chain and places configurable `organisation.units` inside each workspace. Whether the hierarchy should sit inside a workspace or above it, so that governments and enterprises do not have to be modelled as an agency's client, is an open decision; the alternative is in [06, section 7](06-database-schema.md#7-configurable-organisation-hierarchy-editors-proposal-r-09).

---

## 8. Jurisdiction independence (source D)

THYRON must distinguish between:

- Where the customer is registered.
- Where the customer operates.
- Where its data is stored.
- Which country's laws apply to a particular activity.
- Which platforms are available.
- Which services the customer is authorised to use.

A country selection must never automatically grant legal permission to perform every activity in that country.

Each jurisdiction should have a versioned compliance profile, reviewed before deployment.

---

## 9. Functional layers and modules

### 9.1 Eight functional layers (source A)

```mermaid
flowchart TD
  CC[THYRON Command Centre]
  CC --> MT[Multi-Tenant Agency Management]
  CC --> AIL[AI Intelligence Layer]
  CC --> SACP[Social Account Control Plane]
  AIL --> RV[Research and Verification]
  AIL --> CP[Content Production]
  CP --> EG[Editorial Governance]
  SACP --> AC[Account Connectors]
  EG --> PO[Publishing Orchestrator]
  AC --> PO
  PO --> OPA[Official Platform APIs]
  OPA --> ASA[Authorised Social Accounts]
  ASA --> AM[Analytics and Monitoring]
  SCL[Security and Compliance Layer] -.governs.- CC
```

Editor's note: the original diagram's node labels are reproduced; the connecting arrows are reconstructed and should be checked.

#### Layer 1 — Agency Command Centre

The main administrative interface.

Capabilities:

- Client registration and onboarding.
- Client organisation management.
- Campaign workspace management.
- Account inventory.
- User and staff permissions.
- Publishing calendar.
- AI activity monitoring.
- Financial and subscription management.
- Compliance reporting.
- System-wide operational monitoring.

Each client gets an isolated workspace.

#### Layer 2 — Account Control Plane

The infrastructure responsible for managing 1,000+ connected accounts. Specified in full in [04](04-accounts-connectors-publishing.md).

#### Layer 3 — AI Intelligence Engine

The brain of the platform. It coordinates specialised AI agents, but does not allow them unrestricted access to social accounts. Specified in [03](03-ai-agent-system.md).

#### Layer 4 — Content Production Engine

A central content factory produces:

- Political and policy information articles.
- Public statements.
- Press releases.
- Infographics.
- Educational videos.
- Short-form videos.
- Public announcements.
- Event notices.
- Fact sheets.
- Frequently asked questions.

Every item carries source references, an editorial status and a responsible client or organisation.

#### Layer 5 — Distribution Engine

Takes approved content and distributes it to the authorised channels.

It handles:

- Platform-specific formatting.
- Publishing schedules.
- Media attachments.
- API error recovery.
- Duplicate prevention.
- Publishing confirmation.
- Failed-publication alerts.
- Content withdrawal where supported.

#### Layer 6 — Public Intelligence

Monitors public information and discussions.

It can identify:

- Frequently asked questions.
- Emerging public concerns.
- Incorrect factual claims.
- Media coverage.
- Public policy developments.
- Publicly visible reactions.
- Engagement trends.

It must not profile individual voters or build psychological persuasion profiles.

#### Layer 7 — Analytics

The agency and clients receive operational reporting, for example:

- Publishing volume.
- Content reach.
- Impressions.
- Engagement totals.
- Audience questions.
- Response times.
- Platform availability.
- Content performance over time.

#### Layer 8 — Security and Governance

Governs access, accountability, content approval, platform compliance and data protection throughout the system. Specified in [08](08-security.md) and [09](09-governance-compliance.md).

### 9.2 National Service Marketplace (source B)

Instead of forcing every nation to purchase the entire system, THYRON provides a module marketplace (illustrative catalogue of services available to each national deployment).

| Module | Description | Type |
|---|---|---|
| National Intelligence | Public information research, legislation monitoring and policy documentation | Core module |
| Media Management | Manage authorised Facebook, Instagram, X, LinkedIn and other accounts | Optional |
| AI Content Studio | Articles, graphics, videos, reports and multilingual content production | Optional |
| Publishing Automation | Editorial calendars, approvals, publishing and delivery tracking | Optional |
| Public Engagement | Public enquiries, frequently asked questions and transparent response management | Optional |
| Media Monitoring | Monitor public news, announcements and public discussions | Optional |
| Analytics and Reporting | Reach, impressions, engagement and operational performance | Optional |
| Government Information | Public-service announcements, official notices and policy explainers | Optional |
| Election Information | Neutral voter information, election dates, official procedures and source verification | Optional |
| Enterprise Security | Advanced access control, audit, incident management and security monitoring | Optional |

Each customer chooses the modules it needs. Modules have independent permissions, billing, configuration and usage limits.

### 9.3 Service catalogue, Baseline 1.0 (source C)

THYRON is built as a modular platform with independently deployable services.

| # | Module | Scope |
|---|---|---|
| 01 | National Intelligence | Public information research, policy documents, legislation monitoring and source management |
| 02 | Account Management | Social account registration, authorisation, ownership, permissions and connection health |
| 03 | AI Content Studio | Text, graphics, video, documents and multilingual content creation |
| 04 | Publishing Automation | Editorial calendar, scheduling, approval, platform distribution and publication receipts |
| 05 | Media Intelligence | News monitoring, public information discovery and source tracking |
| 06 | Public Engagement | Public enquiries, response queues, FAQs and transparent communication |
| 07 | Analytics and Reporting | Publishing performance, reach, engagement, reporting and operational analytics |
| 08 | Governance and Compliance | Approval policies, audit records, disclosures, data retention and compliance workflows |
| 09 | Enterprise Administration | Multi-tenant management, permissions, subscriptions and infrastructure controls |
| 10 | Managed Operations | Agency service delivery, client support, editorial assistance and service-level reporting |

The specialist modules sold commercially (source E) are listed with prices in [11, section 6](11-commercial-architecture.md#6-specialist-module-pricing).

### 9.4 Unified module catalogue (proposal — GAP, reconciliation R-05)

Editor's proposal, not yet approved. It merges the three catalogues so that each capability has one module, one entitlement code and one price line.

| Code | Unified module | Brings together | Commercial price line (E §6) |
|---|---|---|---|
| `psi` | Public Source Intelligence | B National Intelligence, B Media Monitoring, C National Intelligence, C Media Intelligence | Public Source Intelligence |
| `threat_detection` | Digital Threat Detection | E only (**GAP**: no technical specification yet) | Digital Threat Detection |
| `crime_intel` | Digital Crime Intelligence Support | E only (**GAP**) | Digital Crime Intelligence Support |
| `media_monitoring` | Media and Information Monitoring | B Media Monitoring, C Media Intelligence (monitoring part) | Media and Information Monitoring |
| `evidence` | Digital Evidence Management | E only (**GAP**) | Digital Evidence Management |
| `incident` | Incident Management and Coordination | B Enterprise Security (incident part), A Response | Incident Management and Coordination |
| `comms_ops` | Institutional Communications Operations | B Media Management, AI Content Studio, Publishing Automation, Public Engagement, Government Information, Election Information; C modules 02, 03, 04, 06 | Institutional Communications Operations |
| `analytics` | Advanced Analytics and Reporting | B and C Analytics and Reporting | Advanced Analytics and Reporting |
| `governance` | Enterprise Governance and Audit | C Governance and Compliance, B Enterprise Security (audit part) | Enterprise Governance and Audit |
| `integration` | API and Integration Services | C API layer | API and Integration Services |
| `own_mention_monitoring` | Own-Mention Monitoring (political organisations only; paid add-on; switched on per customer by THYRON admin) | Owner decision D-14 | Add-on, price to be set (O-16) |
| `platform_admin` | Enterprise Administration (included in every base licence) | C Enterprise Administration | Base licence |
| — | Managed Operations | C Managed Operations | Sold as a service, [11 §8](11-commercial-architecture.md#8-managed-services-catalogue) |

---

## 10. Service ownership boundaries (source C)

Each service must have a defined responsibility and must not directly modify another service's internal database.

| Service | Owns | Must not own |
|---|---|---|
| Identity | Users, authentication | Social content |
| Tenant | Organisations and isolation | Platform credentials |
| Account | Social connections | Editorial content |
| Content | Assets and versions | Publishing execution |
| AI | Tasks and generated outputs | Direct account access |
| Editorial | Approvals and review | Credential management |
| Publishing | Jobs and results | Content authorship |
| Analytics | Aggregated metrics | Authentication |
| Compliance | Rules and audit events | Unrestricted content editing |
| Billing | Plans and invoices | Editorial decisions |

---

## 11. Entitlements, billing dimensions and metering

### 11.1 Three billing dimensions (source B)

1. National environment subscription.
2. Individual module subscriptions.
3. Usage-based charges, including AI, storage and media production.

This allows a country to start with a small configuration and expand over time. Dedicated national deployments can be offered where a customer requires its own infrastructure, data controls and administrative environment.

### 11.2 Modular billing (source C)

A customer should be able to purchase, for example:

- Account Management.
- AI Content Studio.
- Publishing Automation.
- Media Intelligence.
- Public Engagement.
- Analytics.
- Enterprise Security.
- Private Deployment.

Each module has its own entitlement, usage limits and activation status. The product uses backend-enforced entitlements: purchasing a module must activate only the contracted capabilities (source E).

### 11.3 Metering (source C)

A subscription and metering service tracks:

- Number of connected accounts.
- AI tokens consumed.
- Images generated.
- Video processing minutes.
- Storage consumed.
- Monitoring volume.
- Publishing operations.
- Private infrastructure usage.

A customer's usage must never silently exceed its contracted entitlement.

The licence, contract and perpetual-licence records required by source E are specified in [06, section 8](06-database-schema.md#8-commercial-licensing-and-contract-tables-gap).
