# Data Processing Agreement

> **TEMPLATE — REQUIRES REVIEW BY QUALIFIED COUNSEL BEFORE ANY USE.** Engineering prepared this structure from the owner's commercial specification ([spec 11](../../spec/11-commercial-architecture.md)). It is not legal advice, it is not an offer, and it has no legal effect until counsel has reviewed and adapted it for the parties and the jurisdiction concerned. It deliberately sets **no governing law, jurisdiction, forum, currency, language, time zone or country**: each is a `[TO BE AGREED]` field that must be completed for each contract. Bracketed text `[…]` is an instruction or a blank; text marked *Drafting note* is guidance for counsel and must be removed from the executed document.

| Field | Value |
|---|---|
| Template | `data_processing_agreement` (spec 11 §9.1) |
| Status | **Template — requires legal review** |
| Purpose | How THYRON processes Customer Data on the Customer's behalf. |
| Required for | signature: every contract type |
| Agreement reference | `[contract reference]` |
| THYRON contracting entity | `[legal name, registered number, registered address]` |
| Customer | `[legal name, registered number, registered address]` |
| Effective date | `[YYYY-MM-DD]` |
| Governing law | `[TO BE AGREED — no default]` |
| Language of the executed text | `[TO BE AGREED — no default]` |
| Currency | `[TO BE AGREED — no default]` |
| Version | `[n]` (each signed version is kept) |

## 1. Roles

1.1 For Customer Data, the Customer is `[controller | equivalent role under applicable law]` and THYRON is `[processor | equivalent role]` `[counsel to confirm per jurisdiction]`.

## 2. Subject matter, purposes and duration

2.1 Subject matter and purposes: as authorised by the agreement and applicable law only (spec 11 §10.4).

2.2 Categories of data and data subjects: `[refer to the legal review pack, 01 — System and data inventory]`.

2.3 Duration: the term of the agreement and the exit period.

## 3. Instructions and restrictions

3.1 THYRON processes Customer Data only on the Customer's documented instructions.

3.2 THYRON does not use confidential Customer Data to train general-purpose models without a separate, explicit legal basis and contractual permission (spec 11 §10.4).

## 4. Security

4.1 THYRON applies the measures in the Security and Data Residency Schedule. Administrative access is controlled, logged and restricted to authorised purposes.

## 5. Subprocessors

5.1 Subprocessors are listed in `[annex]`. Changes follow `[notice | consent]` `[TO BE AGREED]`.

## 6. International transfers

6.1 `[Counsel to draft per jurisdiction. No transfer mechanism is assumed.]`

## 7. Data subject requests, incidents and assistance

7.1 Assistance with data subject requests: `[…]`.

7.2 Personal data incident notification: within `[n]` hours of THYRON becoming aware `[TO BE AGREED]`.

## 8. Return and deletion

8.1 At the end of the agreement THYRON returns Customer Data in the formats set out in the Exit and Transition Assistance Schedule and then deletes it, unless law requires retention.

## 9. Audit

9.1 As set out in the Audit and Compliance Schedule.

## 10. Order of precedence

10.1 This document forms part of the agreement identified in the cover table. Where it conflicts with another contract document, the order of precedence stated in the Master Services Agreement applies `[TO BE AGREED: confirm or replace]`.

## 11. Amendment

11.1 This document may be changed only by a written amendment signed by both parties under the Change Control Procedure. Each amendment states its effective date and the terms it changes; earlier versions remain on record.

*Drafting note:* THYRON records each signed version of this document and its SHA-256 fingerprint against the contract (`commercial.contract_documents`, migration 0035); after signature a new version is accepted only under a recorded amendment.

## 12. Governing law and disputes

12.1 Governing law: `[TO BE AGREED — no default]`.

12.2 Forum or dispute resolution mechanism: `[TO BE AGREED — no default]`.

*Drafting note:* mandatory public-procurement, data-protection and sovereign-immunity rules of the customer's jurisdiction may override any choice made here; counsel to confirm.

## 13. Signatures

| Party | Name | Position | Signature | Date |
|---|---|---|---|---|
| THYRON contracting entity `[legal name]` | | | | |
| Customer `[legal name]` | | | | |

*Drafting note:* THYRON signs only after the approvals its approval authority matrix requires have been recorded by named approvers (spec 11 §16; `global.approval_rules`, migration 0035).
