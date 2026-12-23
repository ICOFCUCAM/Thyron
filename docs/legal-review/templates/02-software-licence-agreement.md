# Software Licence Agreement

> **TEMPLATE — REQUIRES REVIEW BY QUALIFIED COUNSEL BEFORE ANY USE.** Engineering prepared this structure from the owner's commercial specification ([spec 11](../../spec/11-commercial-architecture.md)). It is not legal advice, it is not an offer, and it has no legal effect until counsel has reviewed and adapted it for the parties and the jurisdiction concerned. It deliberately sets **no governing law, jurisdiction, forum, currency, language, time zone or country**: each is a `[TO BE AGREED]` field that must be completed for each contract. Bracketed text `[…]` is an instruction or a blank; text marked *Drafting note* is guidance for counsel and must be removed from the executed document.

| Field | Value |
|---|---|
| Template | `software_licence_agreement` (spec 11 §9.1) |
| Status | **Template — requires legal review** |
| Purpose | The licence to use the Platform: its model (subscription or perpetual), scope and entitlements. |
| Required for | signature: every contract type |
| Agreement reference | `[contract reference]` |
| THYRON contracting entity | `[legal name, registered number, registered address]` |
| Customer | `[legal name, registered number, registered address]` |
| Effective date | `[YYYY-MM-DD]` |
| Governing law | `[TO BE AGREED — no default]` |
| Language of the executed text | `[TO BE AGREED — no default]` |
| Currency | `[TO BE AGREED — no default]` |
| Version | `[n]` (each signed version is kept) |

## 1. Grant of licence

1.1 THYRON grants the Customer a non-exclusive, non-transferable licence to use the Platform within the scope in section 3 `[exclusive or transferable rights require board approval under THYRON's approval matrix (spec 11 §16) and must be stated expressly]`.

## 2. Licence model

- **Subscription:** time-limited rights for `[12 | 36 | 60]` months. After the term ends, a grace period of `[30]` days follows: licensed modules keep running with a warning to renew and stop on day `[31]`; no module is newly activated and no deployment goes live during the grace period (spec 11 §4.1, D-23).

- **Perpetual:** continuing rights to use `[the licensed version or product scope]`. A perpetual licence never expires by itself. It does not include future major releases, hosting, infrastructure management, managed operations, unlimited technical support, third-party services or unlimited AI or data-provider consumption, which are separately contracted (spec 11 §4.2). Updates are available only while a Maintenance and Support Agreement is in force.

*Drafting note:* the platform enforces this distinction: a perpetual licence is never expired automatically, and the releases its deployments may install depend on its maintenance periods (`commercial.release_entitlement`, migration 0035).

## 3. Licence entitlements

3.1 The licence specifies (spec 11 §4.3):

| Entitlement | Value |
|---|---|
| Licensed legal entity | `[…]` |
| Permitted operating jurisdictions | `[…]` |
| Number of authorised environments | `[…]` |
| Permitted institutional users | `[…]` |
| Connected accounts (where relevant) | `[…]` |
| Licensed modules | `[…]` |
| API capacity | `[…]` |
| Data and processing limits | `[…]` |
| Deployment model | `[…]` |
| Permitted affiliates and subsidiaries | `[…]` |
| Subcontracting and partner rights | `[…]` |
| Term and renewal conditions | `[…]` |
| Support entitlement | `[…]` |
| Audit rights | `[…]` |

3.2 A national licence includes several government entities only where those entities and their permitted access are listed expressly: `[list]`.

## 4. Restrictions

4.1 Subject to mandatory law, the Customer shall not: sublicense without authorisation; redistribute without authorisation; reverse engineer; remove proprietary notices; circumvent licensing controls; access other customers' environments without authorisation; or use the Platform outside the licensed deployment scope (spec 11 §10.5).

4.2 Rights that a government customer may require — audit, interoperability, escrow, continuity or public-procurement rights — are negotiated expressly here: `[describe or state none]`.

## 5. Licence files and verification

5.1 For a customer-operated or disconnected deployment, the licence is delivered as a signed licence file. The contract may set a renew-by date for the file `[date or none]`. A suspended or terminated licence is refused, without grace, through THYRON's signed cancellation list (spec 11 §4.1).

## 6. Ownership

6.1 The Platform remains THYRON's intellectual property. Nothing in this licence transfers ownership.

## 7. Order of precedence

7.1 This document forms part of the agreement identified in the cover table. Where it conflicts with another contract document, the order of precedence stated in the Master Services Agreement applies `[TO BE AGREED: confirm or replace]`.

## 8. Amendment

8.1 This document may be changed only by a written amendment signed by both parties under the Change Control Procedure. Each amendment states its effective date and the terms it changes; earlier versions remain on record.

*Drafting note:* THYRON records each signed version of this document and its SHA-256 fingerprint against the contract (`commercial.contract_documents`, migration 0035); after signature a new version is accepted only under a recorded amendment.

## 9. Governing law and disputes

9.1 Governing law: `[TO BE AGREED — no default]`.

9.2 Forum or dispute resolution mechanism: `[TO BE AGREED — no default]`.

*Drafting note:* mandatory public-procurement, data-protection and sovereign-immunity rules of the customer's jurisdiction may override any choice made here; counsel to confirm.

## 10. Signatures

| Party | Name | Position | Signature | Date |
|---|---|---|---|---|
| THYRON contracting entity `[legal name]` | | | | |
| Customer `[legal name]` | | | | |

*Drafting note:* THYRON signs only after the approvals its approval authority matrix requires have been recorded by named approvers (spec 11 §16; `global.approval_rules`, migration 0035).
