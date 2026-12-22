# Pilot customer agreement checklist (commercial points)

> **Requires counsel review.** This is a checklist of commercial points to settle in a pilot agreement, for any country. It is not a contract, not legal advice and not a statement of what any law requires. Each item must be reviewed by qualified counsel for the customer's country and for THYRON before the agreement is offered. Items marked **Owner** need a THYRON owner decision first.

Approval authority follows [11 §16](../spec/11-commercial-architecture.md#16-commercial-governance-and-approval-authority) and is recorded on the contract (`approval_authority`); a pilot with a government institution is recorded as `executive_and_legal` in the examples.

| # | Point | What to settle | Where it is recorded in THYRON | Flag |
|---|---|---|---|---|
| C-1 | Parties | Licensed legal entity; any affiliates included; who signs | Licence `licensed_entity`; terms `affiliates` | Counsel |
| C-2 | Nature of the pilot | A controlled trial; no commitment to a larger or national contract (11 §14.4) | Contract type `pilot` | Counsel |
| C-3 | Use cases and scope | The named use cases; modules; data access limited to what they need | Pilot definition: workspaces, modules | Counsel |
| C-4 | Acceptance criteria | Measurable criteria and how they are measured (pilot plan §4); independent evaluation if any | Agreement annex | Counsel |
| C-5 | Operating period | Start and end dates; mid-point review | Contract `term_start`, `term_end` | Counsel |
| C-6 | Licence | Subscription, edition, 12-month licence term (the shortest the platform has), terminated at the pilot's end unless converted; 30-day grace only at a licence's own end (ADR-0035) | Licence; terms `renewal_terms` | Counsel; **Owner** (shorter pilot licence terms) |
| C-7 | Permitted jurisdictions | Where the customer may operate under the licence | Terms `jurisdictions` | Counsel |
| C-8 | Capacity | Users, connected accounts, environments, API rate | Terms `institutional_users`, `connected_accounts`, `environments`, `api_requests_per_minute` | Counsel |
| C-9 | Fees | Pilot fee or none; currency is the country's (from the national environment); payment milestones if any (11 §9.4) | Contract `total_contract_value_minor`, `currency` | Counsel; **Owner** (pricing, R-03) |
| C-10 | Add-ons | For a political organisation only: the own-mention monitoring add-on, its charge and period | Entitlement `charge`; add-on approval | Counsel; **Owner** (price, O-16) |
| C-11 | Deployment and data location | Vendor-operated shared cloud; storage, processing, backup, access and AI locations; any transfer outside the country's regions and its documented mechanism | Deployment registration | Counsel |
| C-12 | Security | Multi-factor sign-in (always on); session settings; THYRON access only just in time, granted by the customer | National security requirements; registration `vendor_access` | Counsel |
| C-13 | Data ownership and use | Customer owns its data; THYRON's use limited (11 §10.2, §10.4) | Agreement | Counsel |
| C-14 | Data processing terms | Roles of the parties, sub-processors, AI providers and where models run | Data processing agreement (contract document type `data_processing_agreement`) | Counsel |
| C-15 | Intellectual property | THYRON's IP; no transfer; restrictions (11 §10.1, §10.5) | Licence `exclusive: false`, `transferable: false` | Counsel |
| C-16 | Support | Hours, contacts, severity targets (pilot plan §6) | Terms `support_entitlement` | Counsel |
| C-17 | Audit rights | Customer's audit of its records; evaluator access | Terms `audit_rights` | Counsel |
| C-18 | Exit | Full data export, verification, deletion 30 days after confirmed receipt | Data export; exit compliance case | Counsel |
| C-19 | Conversion | Route to a larger procurement; which terms carry over | New contract and licence | Counsel; **Owner** |
| C-20 | Suspension and termination | Grounds; effect (modules stop at once on suspension or termination) | Licence status | Counsel |
| C-21 | Liability, warranties, indemnities, governing law, disputes | To be drafted by counsel for the country | Agreement | Counsel |
| C-22 | Publicity | Whether either party may name the pilot | Agreement | Counsel |

Gaps to note when drafting: the platform records the contract and licence terms above, but the API has no route yet for contract documents (the 14 programme documents of 11 §9.1, `commercial.contract_documents`) or amendments; until one exists they are kept outside the platform and referenced from the contract.
