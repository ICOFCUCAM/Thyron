# Change Control Procedure

> **TEMPLATE — REQUIRES REVIEW BY QUALIFIED COUNSEL BEFORE ANY USE.** Engineering prepared this structure from the owner's commercial specification ([spec 11](../../spec/11-commercial-architecture.md)). It is not legal advice, it is not an offer, and it has no legal effect until counsel has reviewed and adapted it for the parties and the jurisdiction concerned. It deliberately sets **no governing law, jurisdiction, forum, currency, language, time zone or country**: each is a `[TO BE AGREED]` field that must be completed for each contract. Bracketed text `[…]` is an instruction or a blank; text marked *Drafting note* is guidance for counsel and must be removed from the executed document.

| Field | Value |
|---|---|
| Template | `change_control_procedure` (spec 11 §9.1) |
| Status | **Template — requires legal review** |
| Purpose | How either party proposes, assesses, approves and records a change to the agreement. |
| Required for | signature: programme contracts |
| Agreement reference | `[contract reference]` |
| THYRON contracting entity | `[legal name, registered number, registered address]` |
| Customer | `[legal name, registered number, registered address]` |
| Effective date | `[YYYY-MM-DD]` |
| Governing law | `[TO BE AGREED — no default]` |
| Language of the executed text | `[TO BE AGREED — no default]` |
| Currency | `[TO BE AGREED — no default]` |
| Version | `[n]` (each signed version is kept) |

## 1. Change requests

1.1 Either party may raise a change request describing the change, its reason, and its effect on scope, price, timetable, service levels, security and data residency.

## 2. Assessment

2.1 THYRON assesses a change request within `[n]` days and returns its impact.

## 3. Approval

3.1 A change takes effect only by a written amendment signed by both parties, stating its effective date and the terms it changes. THYRON's internal approval follows its approval authority matrix (spec 11 §16).

*Drafting note:* the platform records each amendment, the named THYRON approvals it needed, and applies the changed terms on the effective date, keeping the earlier terms on record (`commercial.contract_amendments`, migration 0035).

## 4. Emergency changes

4.1 `[Security or legal emergencies: procedure and retrospective documentation.]`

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
