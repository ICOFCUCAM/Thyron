# Exit and Transition Assistance Schedule

> **TEMPLATE — REQUIRES REVIEW BY QUALIFIED COUNSEL BEFORE ANY USE.** Engineering prepared this structure from the owner's commercial specification ([spec 11](../../spec/11-commercial-architecture.md)). It is not legal advice, it is not an offer, and it has no legal effect until counsel has reviewed and adapted it for the parties and the jurisdiction concerned. It deliberately sets **no governing law, jurisdiction, forum, currency, language, time zone or country**: each is a `[TO BE AGREED]` field that must be completed for each contract. Bracketed text `[…]` is an instruction or a blank; text marked *Drafting note* is guidance for counsel and must be removed from the executed document.

| Field | Value |
|---|---|
| Template | `exit_transition_schedule` (spec 11 §9.1) |
| Status | **Template — requires legal review** |
| Purpose | What happens at the end of the agreement: data export, transition assistance and deletion. |
| Required for | signature: every contract type |
| Agreement reference | `[contract reference]` |
| THYRON contracting entity | `[legal name, registered number, registered address]` |
| Customer | `[legal name, registered number, registered address]` |
| Effective date | `[YYYY-MM-DD]` |
| Governing law | `[TO BE AGREED — no default]` |
| Language of the executed text | `[TO BE AGREED — no default]` |
| Currency | `[TO BE AGREED — no default]` |
| Version | `[n]` (each signed version is kept) |

## 1. Exit plan

1.1 THYRON maintains an exit plan, reviewed `[annually]`.

## 2. Data export

2.1 On request, and at the latest `[n]` days before termination takes effect, THYRON exports Customer Data in `[formats]` with its provenance and evidence fingerprints.

*Drafting note:* align with the platform's `data-export-timeliness` objective and the customer data export workflow.

## 3. Transition assistance

3.1 Assistance to the Customer or a successor supplier for `[n]` months at `[rates]`.

## 4. Deletion

4.1 After the export is confirmed, THYRON deletes Customer Data within `[n]` days, unless law requires retention, and certifies the deletion.

## 5. Licence on exit

5.1 A subscription licence ends with the agreement (after any grace period). A perpetual licence continues under its terms; maintenance and hosted services end.

## 6. Order of precedence

6.1 This document forms part of the agreement identified in the cover table. Where it conflicts with another contract document, the order of precedence stated in the Master Services Agreement applies `[TO BE AGREED: confirm or replace]`.

## 7. Amendment

7.1 This document may be changed only by a written amendment signed by both parties under the Change Control Procedure. Each amendment states its effective date and the terms it changes; earlier versions remain on record.

*Drafting note:* THYRON records each signed version of this document and its SHA-256 fingerprint against the contract (`commercial.contract_documents`, migration 0035); after signature a new version is accepted only under a recorded amendment.

## 8. Governing law and disputes

8.1 Governing law: `[TO BE AGREED — no default]`.

8.2 Forum or dispute resolution mechanism: `[TO BE AGREED — no default]`.

*Drafting note:* mandatory public-procurement, data-protection and sovereign-immunity rules of the customer's jurisdiction may override any choice made here; counsel to confirm.

## 9. Signatures

| Party | Name | Position | Signature | Date |
|---|---|---|---|---|
| THYRON contracting entity `[legal name]` | | | | |
| Customer `[legal name]` | | | | |

*Drafting note:* THYRON signs only after the approvals its approval authority matrix requires have been recorded by named approvers (spec 11 §16; `global.approval_rules`, migration 0035).
