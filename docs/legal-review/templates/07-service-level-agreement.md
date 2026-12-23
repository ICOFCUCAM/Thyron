# Service-Level Agreement

> **TEMPLATE — REQUIRES REVIEW BY QUALIFIED COUNSEL BEFORE ANY USE.** Engineering prepared this structure from the owner's commercial specification ([spec 11](../../spec/11-commercial-architecture.md)). It is not legal advice, it is not an offer, and it has no legal effect until counsel has reviewed and adapted it for the parties and the jurisdiction concerned. It deliberately sets **no governing law, jurisdiction, forum, currency, language, time zone or country**: each is a `[TO BE AGREED]` field that must be completed for each contract. Bracketed text `[…]` is an instruction or a blank; text marked *Drafting note* is guidance for counsel and must be removed from the executed document.

| Field | Value |
|---|---|
| Template | `service_level_agreement` (spec 11 §9.1) |
| Status | **Template — requires legal review** |
| Purpose | The service levels THYRON commits to, how each is measured, and the service credits. |
| Required for | signature: master services, enterprise and programme contracts |
| Agreement reference | `[contract reference]` |
| THYRON contracting entity | `[legal name, registered number, registered address]` |
| Customer | `[legal name, registered number, registered address]` |
| Effective date | `[YYYY-MM-DD]` |
| Governing law | `[TO BE AGREED — no default]` |
| Language of the executed text | `[TO BE AGREED — no default]` |
| Currency | `[TO BE AGREED — no default]` |
| Version | `[n]` (each signed version is kept) |

## 1. Service levels

| Metric | Target | Measurement period | Platform objective it is measured by | Service credit |
|---|---|---|---|---|
| API availability | `[…]` | `[calendar month]` | `api-availability` | `[…]` |
| Interactive read latency | `[…]` | `[…]` | `api-latency-interactive-read` | `[…]` |
| Event delivery | `[…]` | `[…]` | `event-delivery` | `[…]` |
| Recovery point | `[…]` | `[…]` | `recovery-point` | `[…]` |
| Data export timeliness | `[…]` | `[…]` | `data-export-timeliness` | `[…]` |

*Drafting note:* each commitment is recorded against the contract and linked to the platform objective that measures it (`commercial.sla_commitments.slo_code`, migration 0035; objectives in `infra/monitoring/slos/slos.yaml`). A contractual target should not be stricter than the platform objective without an engineering review.

## 2. Measurement and reporting

2.1 THYRON reports performance against each service level `[monthly]`.

## 3. Exclusions

3.1 Planned maintenance notified `[n]` days in advance; customer-caused incidents; third-party platform outages outside THYRON's control `[counsel to complete]`.

## 4. Service credits

4.1 Service credits are the Customer's `[sole | non-exclusive]` remedy for a missed service level `[TO BE AGREED]`, capped at `[…]` % of the fees for the period.

## 5. Support levels

5.1 Support hours, severity definitions, response and resolution targets: `[…]`.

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
