# THYRON institutional pilot plan

A pilot in any country (milestone M12; specification [11 §14.4](../spec/11-commercial-architecture.md#144-institutional-pilots)).
THYRON is a global platform: a pilot runs in the customer's own national environment and follows that country's configuration.
The first launch country is chosen by the owner: currently Uganda ([17 D-32](../spec/17-decisions-log.md)). No country is a default. The particulars of Uganda, of the United States (the first market planned before D-32) and of a second worked example (Ghana) are in the [country annex](countries.md).

| Document | Purpose |
|---|---|
| This plan | Objectives, scope, duration, success criteria, exit or conversion, support, data handling, go/no-go |
| [Onboarding checklist](onboarding-checklist.md) | The steps from a country's configuration to a pilot customer using the platform, with who does each |
| [Pilot agreement checklist](agreement-checklist.md) | Commercial points of the pilot agreement. **Every point needs counsel review**; nothing there is legal advice |
| [Country annex](countries.md) | Uganda (first launch country, D-32), the United States and Ghana, and what remains open in each |
| [Backup locations](backup-locations.md) | For a country without its own cloud region (Ghana): the options, which checks pass or refuse each, and the decisions needed |
| [Uganda launch checklist](launch-ug.md) | Every step from the owner's choice of Uganda (D-32) to go-live, each with its evidence |
| [Pilot plan for Uganda](pilot-plan-ug.md) | This plan applied to Uganda, with blanks for the pilot customer not yet named |
| [Ghana launch checklist](launch-gh.md) | Every step from the owner's decision to go-live in Ghana (M14 candidate), each with its evidence |
| [Launch rehearsal: the country XT](rehearsal-country.md) | The whole customer path rehearsed on the test site in an invented country (XT), item by item, with its automated runner and the gate before Uganda's staging |
| [Production rehearsal: infrastructure](production-rehearsal-infrastructure.md) | M16: the control plane in its regions with a failover, the first country's data plane, the edge and worker autoscaling, each with its evidence |
| [`tools/pilot/`](../../tools/pilot/README.md) | The provisioning tool, the country files and example pilot definitions |

> Legal content in these documents is limited to naming requirement areas and questions. None of it states that a requirement applies or is met. A country's rules become usable only after qualified counsel for that country has reviewed them and a second THYRON super administrator has approved them, naming that counsel (migration 0014; [09 §3](../spec/09-governance-compliance.md#3-us-regulatory-configuration-source-c)).

## 1. Objectives

A pilot is a controlled trial with one institution. It aims to:

1. Show, on the institution's own work, that THYRON's governed communications workflow (draft, review by a second person, approval of the exact text, publication with disclosure) works for it.
2. Measure the result against acceptance criteria agreed before the start (section 4), from the platform's own data.
3. Prove in a live national environment that the country's configuration holds: residency, module availability, customer category rules and audit.
4. Give the institution what it needs to decide on a larger procurement, without implying any commitment to one (11 §14.4: *a pilot should not imply that a government has committed to a national contract*).

## 2. Scope

| Item | In a pilot | Where it is set |
|---|---|---|
| Use cases | Two or three named use cases, written into the pilot agreement (for example: official communications; an incident communications exercise) | Pilot definition: `workspaces` (one per use case) |
| Modules | Only those the use cases need, and only where the country makes them available. Modules that the country marks unavailable, or that the customer's category may not hold (political organisations, D-13), are never activated | Pilot definition `modules`; country file `service_availability` |
| Users | A small named group: an owner, an operator, a compliance officer, an evaluator (auditor) and a workspace lead per use case | Licence terms `institutional_users`; pilot definition `administrators` |
| Connected accounts | A few accounts, only on platforms verified for the country | Licence terms `connected_accounts`; country file `platform_availability` |
| Data access | Limited: the customer's own content and own accounts. No intelligence collection unless a use case needs it and the country, its counsel-approved rules and a legal authorisation allow it | Module selection; authorisations (ADR-0032) |
| Deployment | Vendor-operated on THYRON's shared cloud, in the country's regions | Pilot definition `deployment`; country file residency |
| Jurisdictions | The country's national jurisdiction (and any sub-national ones the use cases need) | Licence terms `jurisdictions` |

Out of scope unless the agreement says otherwise: custom development, integrations beyond the API module, migration of historical archives, dedicated or private deployments.

## 3. Duration

- **Operating period:** set in the pilot contract (`term_start`, `term_end`); the examples use six months.
- **Licence:** a subscription licence runs 12, 36 or 60 months (migration 0004); there is no shorter term. A pilot therefore carries a 12-month licence while its contract covers the operating period. At the end of the pilot the commercial administrator **terminates** the licence (no grace period applies to a terminated licence; modules stop at once), unless the pilot converts (section 5). The 30-day grace period (ADR-0035) applies only if a licence reaches its own end date. *Open point for the owner: whether pilots should have a licence term shorter than 12 months (a schema change).*
- **Milestones:** kick-off; onboarding complete (checklist); mid-point review; final evaluation; decision.

## 4. Success criteria and metrics

Criteria are agreed with the institution before the start and recorded in the agreement (agreement checklist, item C-4). Each metric below can be measured from data the platform already keeps: the tenant's audit chain (`compliance.audit_events`, read by the auditor role through `GET /compliance/audit-events`), the event outbox, and the analytics reports of the fixed catalogue (`communications_summary`, `publishing_activity`, `monitoring_summary`).

| # | Metric | Source in the platform | Example target (to agree) |
|---|---|---|---|
| M-1 | Content items drafted, reviewed and approved per use case | Audit actions `content.created`, `content.review.requested`, approval decisions; `communications_summary` report | An agreed number per month |
| M-2 | Time from review requested to decision | Audit timestamps of `content.review.requested` and the decision | Median within an agreed number of working hours |
| M-3 | Items published with their approval and disclosure, and publishing failures | `publishing_activity` report; publishing receipts | No item published without approval (always 0, enforced); failure rate below an agreed level |
| M-4 | Corrections and withdrawals | Audit actions `content.correction.opened`, `content.withdrawn` | Recorded with reasons; trend reported |
| M-5 | Incident exercise: acknowledgement within target | Audit `intelligence.incident.declared` and the incident log | Acknowledged within the severity target |
| M-6 | Active users and their roles | Memberships and invitations (`identity.invitation.accepted`) | All named pilot users active by an agreed date |
| M-7 | Access refused by the platform's rules | Audit `identity.context.denied`, problem codes in the API log | Reviewed with the customer; no unexplained refusals |
| M-8 | Audit chain integrity | `compliance.audit_chain.verified` by the auditor | Verified intact at mid-point and at the end |
| M-9 | Residency and availability held | Deployment registration log (`/deployment-registrations/{id}/changes`); refused attempts | No location outside the country's regions; no module outside national availability |
| M-10 | Customer data export at exit | `compliance.data_export.*` audit actions and the verified manifest | Export delivered and verified within 30 days of the request |
| M-11 | Support: incidents and requests handled within target | Support system (outside the platform) and incident records | Within the pilot support targets |

An independent evaluation (11 §14.4) may use the evaluator's read-only auditor access; the evaluator is invited as `auditor`.

## 5. Exit or conversion

At the final evaluation the institution chooses one of:

1. **Convert:** a new contract (master services, programme or enterprise) is recorded and signed under the approval authority of [11 §16](../spec/11-commercial-architecture.md#16-commercial-governance-and-approval-authority); a new licence is issued under it and the modules move to it; the pilot licence is then terminated. The pilot's data, workspaces and users stay where they are. Pricing follows the catalogue of 11 §5–§6 (*R-03 is still open for any self-service plan; the institutional prices of 11 govern*).
2. **Extend:** an amendment to the pilot contract, approved like the original.
3. **Exit:** the customer's owner requests the full data export (`POST /compliance/data-exports`, on termination bound to an open `exit` compliance case); THYRON delivers it with a verified manifest; the owner confirms receipt, which starts the 30-day deletion clock (ADR-0035, NFR-PO-04). The licence is terminated, then the customer.

No outcome is assumed by the pilot agreement.

## 6. Support model

| Item | Pilot |
|---|---|
| Hours | Business hours of the customer's country (time zones from the national configuration) |
| Contact | A named THYRON pilot lead and a named technical contact |
| Severities | As in [23](../spec/23-operations.md); SEV1 and SEV2 also handled outside business hours |
| THYRON access to the customer's environment | Just in time only, granted by the customer and logged (`vendor_access: just_in_time` on the registration) |
| Reviews | Fortnightly check-in; mid-point and final evaluation |
| Changes to configuration | Through the platform only, each with a recorded reason (national configuration versions; registration change log) |

## 7. Data handling and exit export

- Data stays in the country's regions as recorded on the deployment registration and checked by the database against the national configuration. Where the country allows transfers only with safeguards, any location outside its regions needs a documented transfer mechanism, reviewed by counsel.
- The customer owns its data ([11 §10.2](../spec/11-commercial-architecture.md#102-customer-data)). Data minimisation: the pilot uses only the data its use cases need.
- Retention follows the customer's retention policies (never retroactive) and legal holds.
- At exit: the full export in open formats with a verified manifest, then deletion 30 days after confirmed receipt.
- Invitation tokens are one-time secrets: the provisioning tool writes them only to a file with owner-only permissions (`--secrets-out`), never to its output.

## 8. Go/no-go

The pilot starts live use only when all of the following are true. The release gates are those of [13 §9](../spec/13-acceptance-tests.md#9-release-gates-source-c); their evidence is kept by the release-gate work (`tools/release-gates`, `release-evidence/`).

| # | Condition | Evidence |
|---|---|---|
| G-1 | Release gates of 13 §9 passed for the release the pilot runs on (architecture and database review, tenant isolation, security assessment, platform integration permissions, editorial and approval controls, load test, disaster recovery, customer data export, production monitoring, commercial-system tests, documented evidence) | Release evidence pack |
| G-2 | The country's legal compliance assessment completed by qualified counsel of that country (13 §9 names it for the US: "US legal compliance assessment completed") | Counsel's sign-off; the data-protection profile approved naming counsel; the national environment `active` |
| G-3 | Platform availability verified for each platform the pilot connects | `verified_available` with who verified it and when |
| G-4 | Pilot agreement signed under the right approval authority | Contract `signed` with `approved_by` |
| G-5 | Customer vetted (enhanced vetting for a political organisation, D-13) | Tenant vetting fields |
| G-6 | Onboarding checklist complete | [Onboarding checklist](onboarding-checklist.md) |
| G-7 | Provisioning run complete with nothing left to change | The provisioning tool reports `complete`, and a second run changes nothing |

A **no-go** on any of G-1 to G-5 stops the start; the platform enforces G-2 (no activation without approved rules) and G-4 (no licence without a signed contract) itself.
