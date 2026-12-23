# Master Services Agreement

> **TEMPLATE — REQUIRES REVIEW BY QUALIFIED COUNSEL BEFORE ANY USE.** Engineering prepared this structure from the owner's commercial specification ([spec 11](../../spec/11-commercial-architecture.md)). It is not legal advice, it is not an offer, and it has no legal effect until counsel has reviewed and adapted it for the parties and the jurisdiction concerned. It deliberately sets **no governing law, jurisdiction, forum, currency, language, time zone or country**: each is a `[TO BE AGREED]` field that must be completed for each contract. Bracketed text `[…]` is an instruction or a blank; text marked *Drafting note* is guidance for counsel and must be removed from the executed document.

| Field | Value |
|---|---|
| Template | `master_services_agreement` (spec 11 §9.1) |
| Status | **Template — requires legal review** |
| Purpose | The framework agreement under which every other contract document operates. |
| Required for | signature: programme, master services, enterprise and agency partner contracts |
| Agreement reference | `[contract reference]` |
| THYRON contracting entity | `[legal name, registered number, registered address]` |
| Customer | `[legal name, registered number, registered address]` |
| Effective date | `[YYYY-MM-DD]` |
| Governing law | `[TO BE AGREED — no default]` |
| Language of the executed text | `[TO BE AGREED — no default]` |
| Currency | `[TO BE AGREED — no default]` |
| Version | `[n]` (each signed version is kept) |

## 1. Parties and definitions

1.1 The parties are identified in the cover table.

1.2 Definitions: *Platform*, *Customer Data*, *Deliverable*, *Licence*, *Environment*, *Module*, *Service Level*, *Acceptance*, *Change Request*, *Subcontractor* `[counsel to complete]`.

## 2. Structure of the agreement

2.1 The agreement consists of this Master Services Agreement and the schedules listed in the contract document register: Software Licence Agreement, Statement of Work, Implementation and Acceptance Schedule, Data Processing Agreement, Security and Data Residency Schedule, Service-Level Agreement, Maintenance and Support Agreement, Infrastructure and Hosting Schedule, Training and Knowledge Transfer Schedule, Change Control Procedure, Business Continuity and Disaster Recovery Schedule, Audit and Compliance Schedule, Exit and Transition Assistance Schedule `[delete those that do not apply]`.

2.2 Order of precedence: `[TO BE AGREED]`.

## 3. Commercial edition and deployment model

3.1 Edition: `[Institutional | Enterprise | Agency | National | Sovereign]` (spec 11 §2).

3.2 Deployment model: `[vendor-operated | customer-operated | hybrid]` (spec 11 §3). For a hybrid deployment, the Security and Data Residency Schedule identifies exactly where Customer Data is stored, processed, backed up and accessed; hybrid deployment does not by itself establish legal data residency or sovereign control (spec 11 §3.3).

## 4. Term and renewal

4.1 Initial term: `[12 | 36 | 60]` months from the effective date (spec 11 §9.2).

4.2 Renewal options are stated in advance: `[describe]`. THYRON gives renewal notice `[90 and 30]` days before the term ends `[TO BE AGREED]`.

4.3 Pricing adjustments, review dates and performance obligations for a multi-year term: `[describe]`.

## 5. Intellectual property

5.1 THYRON retains ownership of the Platform: source code, core software architecture, platform frameworks, proprietary algorithms, general-purpose AI orchestration, reusable modules, database structures and platform schemas, connector frameworks, deployment systems, security mechanisms, documentation and product designs, and general improvements and product enhancements (spec 11 §10.1).

5.2 The Customer retains ownership of, or its existing lawful rights in, Customer Data, subject to third-party rights and applicable law. THYRON claims no ownership of customer documents, records, uploaded files, case information, customer-authored content, customer-controlled evidence or customer-specific operational records (spec 11 §10.2).

5.3 Customer-funded custom development is governed by an agreed intellectual property schedule; any assignment of intellectual property requires an explicit written agreement and a separate valuation (spec 11 §10.3).

## 6. Data access and use

6.1 THYRON processes Customer Data only as authorised by this agreement and applicable law, as set out in the Data Processing Agreement.

6.2 THYRON does not use confidential Customer Data to train general-purpose models without a separate, explicit legal basis and contractual permission (spec 11 §10.4).

6.3 Administrative access is controlled, logged and restricted to authorised purposes.

## 7. Responsible use

7.1 The Platform is provided for lawful public-source monitoring, documented source provenance, defensible evidence preservation, role-based case access, human review of consequential findings, data minimisation, defined retention, independent auditability, lawful access authorisation, transparent incident reporting and customer-controlled data governance (spec 11 §15).

7.2 The Customer shall not use the Platform for covert political influence operations, fabricated identities, artificial public engagement or unlawful mass surveillance (spec 11 §15).

## 8. Fees and payment

8.1 Fees, invoicing and payment terms are set out in the Statement of Work and the pricing schedule `[reference]`. Milestone payments that are conditional on acceptance are not invoiced before the milestone is accepted (spec 11 §9.4).

## 9. Subcontracting

9.1 THYRON may subcontract only as permitted here. A subcontractor with access to Customer Data, hosting or managed operations is a major subcontractor and requires THYRON's contract and security approval and `[the Customer's prior written consent | notice to the Customer]` `[TO BE AGREED]` (spec 11 §16).

9.2 Subcontractors are listed in `[annex]` with their services, scope, locations and security obligations.

## 10. Liability, warranties and indemnities

10.1 `[Counsel to draft: warranties, exclusions, caps, indemnities, insurance. No position is proposed by engineering.]`

## 11. Confidentiality

11.1 `[Counsel to draft, including public-records and freedom-of-information obligations that bind public-sector customers.]`

## 12. Suspension and termination

12.1 Termination rights for convenience and for cause: `[TO BE AGREED]`.

12.2 On expiry or termination the Exit and Transition Assistance Schedule applies; Customer Data is exported and then deleted as set out there.

## 13. Order of precedence

13.1 This document forms part of the agreement identified in the cover table. Where it conflicts with another contract document, the order of precedence stated in the Master Services Agreement applies `[TO BE AGREED: confirm or replace]`.

## 14. Amendment

14.1 This document may be changed only by a written amendment signed by both parties under the Change Control Procedure. Each amendment states its effective date and the terms it changes; earlier versions remain on record.

*Drafting note:* THYRON records each signed version of this document and its SHA-256 fingerprint against the contract (`commercial.contract_documents`, migration 0035); after signature a new version is accepted only under a recorded amendment.

## 15. Governing law and disputes

15.1 Governing law: `[TO BE AGREED — no default]`.

15.2 Forum or dispute resolution mechanism: `[TO BE AGREED — no default]`.

*Drafting note:* mandatory public-procurement, data-protection and sovereign-immunity rules of the customer's jurisdiction may override any choice made here; counsel to confirm.

## 16. Signatures

| Party | Name | Position | Signature | Date |
|---|---|---|---|---|
| THYRON contracting entity `[legal name]` | | | | |
| Customer `[legal name]` | | | | |

*Drafting note:* THYRON signs only after the approvals its approval authority matrix requires have been recorded by named approvers (spec 11 §16; `global.approval_rules`, migration 0035).
