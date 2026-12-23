# Maintenance and Support Agreement

> **TEMPLATE — REQUIRES REVIEW BY QUALIFIED COUNSEL BEFORE ANY USE.** Engineering prepared this structure from the owner's commercial specification ([spec 11](../../spec/11-commercial-architecture.md)). It is not legal advice, it is not an offer, and it has no legal effect until counsel has reviewed and adapted it for the parties and the jurisdiction concerned. It deliberately sets **no governing law, jurisdiction, forum, currency, language, time zone or country**: each is a `[TO BE AGREED]` field that must be completed for each contract. Bracketed text `[…]` is an instruction or a blank; text marked *Drafting note* is guidance for counsel and must be removed from the executed document.

| Field | Value |
|---|---|
| Template | `maintenance_support_agreement` (spec 11 §9.1) |
| Status | **Template — requires legal review** |
| Purpose | Maintenance of a perpetual (or customer-operated) licence: the updates and support it entitles. |
| Required for | signature: programme contracts; required before any maintenance period is recorded for a perpetual licence |
| Agreement reference | `[contract reference]` |
| THYRON contracting entity | `[legal name, registered number, registered address]` |
| Customer | `[legal name, registered number, registered address]` |
| Effective date | `[YYYY-MM-DD]` |
| Governing law | `[TO BE AGREED — no default]` |
| Language of the executed text | `[TO BE AGREED — no default]` |
| Currency | `[TO BE AGREED — no default]` |
| Version | `[n]` (each signed version is kept) |

## 1. Maintenance periods

1.1 Maintenance runs in periods of `[12]` months from `[date]`. Each period is recorded with its start, end and fee.

1.2 Annual maintenance fee: `[18–22]` % of the perpetual licence fee (spec 11 §4.2) `[TO BE AGREED]`.

## 2. What maintenance covers

- Security updates.
- Defect corrections.
- Supported minor releases.
- Compatibility updates.
- Technical support within the contracted service level.

2.1 Major upgrades, custom development and infrastructure changes may require separate agreements (spec 11 §4.2).

## 3. Release entitlement

3.1 While maintenance is current, the Customer's deployments may install releases published during a maintenance period. When maintenance lapses, the deployments keep running the releases they are entitled to; later releases are not available until maintenance is renewed `[TO BE AGREED: reinstatement terms]`.

*Drafting note:* the platform computes this entitlement (`commercial.release_entitlement`, `updates_entitled_until`, migration 0035) and the release tools refuse an update for a perpetual licence without current maintenance.

## 4. Support

4.1 Support channels, hours, severity levels and targets: `[…]`.

## 5. Renewal

5.1 THYRON gives renewal notice `[90 and 30]` days before a maintenance period ends.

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
