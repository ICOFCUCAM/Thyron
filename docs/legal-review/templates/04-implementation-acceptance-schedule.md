# Implementation and Acceptance Schedule

> **TEMPLATE — REQUIRES REVIEW BY QUALIFIED COUNSEL BEFORE ANY USE.** Engineering prepared this structure from the owner's commercial specification ([spec 11](../../spec/11-commercial-architecture.md)). It is not legal advice, it is not an offer, and it has no legal effect until counsel has reviewed and adapted it for the parties and the jurisdiction concerned. It deliberately sets **no governing law, jurisdiction, forum, currency, language, time zone or country**: each is a `[TO BE AGREED]` field that must be completed for each contract. Bracketed text `[…]` is an instruction or a blank; text marked *Drafting note* is guidance for counsel and must be removed from the executed document.

| Field | Value |
|---|---|
| Template | `implementation_acceptance_schedule` (spec 11 §9.1) |
| Status | **Template — requires legal review** |
| Purpose | The milestones, their acceptance procedure and the payment each releases. |
| Required for | signature: programme and pilot contracts |
| Agreement reference | `[contract reference]` |
| THYRON contracting entity | `[legal name, registered number, registered address]` |
| Customer | `[legal name, registered number, registered address]` |
| Effective date | `[YYYY-MM-DD]` |
| Governing law | `[TO BE AGREED — no default]` |
| Language of the executed text | `[TO BE AGREED — no default]` |
| Currency | `[TO BE AGREED — no default]` |
| Version | `[n]` (each signed version is kept) |

## 1. Milestones

| No. | Milestone | Payment (% of implementation fee) | Acceptance criteria | Payment conditional on acceptance |
|---|---|---:|---|---|
| 1 | Contract signature and mobilisation | `[10]` | `[…]` | `[yes/no]` |
| 2 | Architecture and design acceptance | `[15]` | `[…]` | `[yes]` |
| 3 | Core deployment acceptance | `[20]` | `[…]` | `[yes]` |
| 4 | Integration and security testing | `[20]` | `[…]` | `[yes]` |
| 5 | Operational readiness acceptance | `[15]` | `[…]` | `[yes]` |
| 6 | Final acceptance | `[10]` | `[…]` | `[yes]` |
| 7 | Transition and documentation | `[10]` | `[…]` | `[yes]` |

*Drafting note:* the percentages are the illustrative structure of spec 11 §9.4, not a proposal. The platform refuses milestones totalling more than 100 % (migration 0035).

## 2. Acceptance procedure

2.1 The Customer names its authorised acceptors: `[names, positions]`.

2.2 THYRON notifies the Customer when a milestone is ready for acceptance. The Customer accepts or rejects it, with reasons, within `[n]` days `[TO BE AGREED]`.

2.3 Acceptance is recorded by the Customer's authorised acceptor in the platform, or by THYRON staff on the strength of the Customer's signed acceptance document, whose reference and fingerprint are recorded.

## 3. Payment condition

3.1 The Customer is not charged for an unaccepted deliverable where this schedule makes acceptance a payment condition (spec 11 §9.4). Recurring licence and managed-services fees are invoiced under their own schedules.

## 4. Rejection and remediation

4.1 `[Counsel to draft: remediation period, re-testing, deemed acceptance (if any), escalation.]`

## 5. Order of precedence

5.1 This document forms part of the agreement identified in the cover table. Where it conflicts with another contract document, the order of precedence stated in the Master Services Agreement applies `[TO BE AGREED: confirm or replace]`.

## 6. Amendment

6.1 This document may be changed only by a written amendment signed by both parties under the Change Control Procedure. Each amendment states its effective date and the terms it changes; earlier versions remain on record.

*Drafting note:* THYRON records each signed version of this document and its SHA-256 fingerprint against the contract (`commercial.contract_documents`, migration 0035); after signature a new version is accepted only under a recorded amendment.

## 7. Governing law and disputes

7.1 Governing law: `[TO BE AGREED — no default]`.

7.2 Forum or dispute resolution mechanism: `[TO BE AGREED — no default]`.

*Drafting note:* mandatory public-procurement, data-protection and sovereign-immunity rules of the customer's jurisdiction may override any choice made here; counsel to confirm.

## 8. Signatures

| Party | Name | Position | Signature | Date |
|---|---|---|---|---|
| THYRON contracting entity `[legal name]` | | | | |
| Customer `[legal name]` | | | | |

*Drafting note:* THYRON signs only after the approvals its approval authority matrix requires have been recorded by named approvers (spec 11 §16; `global.approval_rules`, migration 0035).
