# Security and Data Residency Schedule

> **TEMPLATE — REQUIRES REVIEW BY QUALIFIED COUNSEL BEFORE ANY USE.** Engineering prepared this structure from the owner's commercial specification ([spec 11](../../spec/11-commercial-architecture.md)). It is not legal advice, it is not an offer, and it has no legal effect until counsel has reviewed and adapted it for the parties and the jurisdiction concerned. It deliberately sets **no governing law, jurisdiction, forum, currency, language, time zone or country**: each is a `[TO BE AGREED]` field that must be completed for each contract. Bracketed text `[…]` is an instruction or a blank; text marked *Drafting note* is guidance for counsel and must be removed from the executed document.

| Field | Value |
|---|---|
| Template | `security_data_residency_schedule` (spec 11 §9.1) |
| Status | **Template — requires legal review** |
| Purpose | Where Customer Data is stored, processed, backed up and accessed, and the security controls that apply. |
| Required for | signature: master services, enterprise and programme contracts, and every national or sovereign contract |
| Agreement reference | `[contract reference]` |
| THYRON contracting entity | `[legal name, registered number, registered address]` |
| Customer | `[legal name, registered number, registered address]` |
| Effective date | `[YYYY-MM-DD]` |
| Governing law | `[TO BE AGREED — no default]` |
| Language of the executed text | `[TO BE AGREED — no default]` |
| Currency | `[TO BE AGREED — no default]` |
| Version | `[n]` (each signed version is kept) |

## 1. Locations

| Activity | Location(s) |
|---|---|
| Storage | `[…]` |
| Processing | `[…]` |
| AI processing | `[…]` |
| Backup | `[…]` |
| Administrative access | `[…]` |

*Drafting note:* the deployment registration records these same locations, and the platform refuses a registration outside the national environment's permitted regions. Hybrid deployment does not automatically establish legal data residency or sovereign control; these must be verified against the actual architecture and contract (spec 11 §3.3).

## 2. Security controls

2.1 Role-based access, multi-factor authentication for staff, encryption in transit and at rest, logging of administrative access, and the controls listed in `[the security specification / certification evidence]`.

## 3. THYRON access to customer environments

3.1 Access model: `[none | just-in-time | standing]`, with approval and logging as described in `[…]`.

## 4. Security testing and vulnerability management

4.1 `[Penetration testing cadence, customer testing rights, remediation timelines.]`

## 5. Security incidents

5.1 Notification within `[n]` hours; cooperation; post-incident report.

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
