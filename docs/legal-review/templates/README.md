# Contract document templates (spec 11 §9.1)

> **TEMPLATE — REQUIRES REVIEW BY QUALIFIED COUNSEL BEFORE ANY USE.** Engineering prepared this structure from the owner's commercial specification ([spec 11](../../spec/11-commercial-architecture.md)). It is not legal advice, it is not an offer, and it has no legal effect until counsel has reviewed and adapted it for the parties and the jurisdiction concerned. It deliberately sets **no governing law, jurisdiction, forum, currency, language, time zone or country**: each is a `[TO BE AGREED]` field that must be completed for each contract. Bracketed text `[…]` is an instruction or a blank; text marked *Drafting note* is guidance for counsel and must be removed from the executed document.

These are the fourteen contract documents of [spec 11 §9.1](../../spec/11-commercial-architecture.md). Each heading and clause is drawn from spec 11 §3, §4, §9, §10 and §15–§16; blanks and choices are marked `[…]` and `[TO BE AGREED]`. Which documents a contract needs before signature is data, not prose: `global.contract_document_requirements` ([migration 0035](../../../database/migrations/0035_contract_lifecycle.sql)); the staff console shows what is still missing for each contract.

| No. | Template | `document_type` | Required before |
|---|---|---|---|
| 1 | [Master Services Agreement](01-master-services-agreement.md) | `master_services_agreement` | signature: programme, master services, enterprise and agency partner contracts |
| 2 | [Software Licence Agreement](02-software-licence-agreement.md) | `software_licence_agreement` | signature: every contract type |
| 3 | [Statement of Work](03-statement-of-work.md) | `statement_of_work` | signature: programme and pilot contracts |
| 4 | [Implementation and Acceptance Schedule](04-implementation-acceptance-schedule.md) | `implementation_acceptance_schedule` | signature: programme and pilot contracts |
| 5 | [Data Processing Agreement](05-data-processing-agreement.md) | `data_processing_agreement` | signature: every contract type |
| 6 | [Security and Data Residency Schedule](06-security-data-residency-schedule.md) | `security_data_residency_schedule` | signature: master services, enterprise and programme contracts, and every national or sovereign contract |
| 7 | [Service-Level Agreement](07-service-level-agreement.md) | `service_level_agreement` | signature: master services, enterprise and programme contracts |
| 8 | [Maintenance and Support Agreement](08-maintenance-support-agreement.md) | `maintenance_support_agreement` | signature: programme contracts; required before any maintenance period is recorded for a perpetual licence |
| 9 | [Infrastructure and Hosting Schedule](09-infrastructure-hosting-schedule.md) | `infrastructure_hosting_schedule` | signature: programme contracts and every sovereign contract |
| 10 | [Training and Knowledge Transfer Schedule](10-training-knowledge-transfer-schedule.md) | `training_knowledge_transfer_schedule` | signature: programme contracts |
| 11 | [Change Control Procedure](11-change-control-procedure.md) | `change_control_procedure` | signature: programme contracts |
| 12 | [Business Continuity and Disaster Recovery Schedule](12-business-continuity-dr-schedule.md) | `business_continuity_dr_schedule` | signature: programme contracts and every national or sovereign contract |
| 13 | [Audit and Compliance Schedule](13-audit-compliance-schedule.md) | `audit_compliance_schedule` | signature: programme contracts and every national or sovereign contract |
| 14 | [Exit and Transition Assistance Schedule](14-exit-transition-schedule.md) | `exit_transition_schedule` | signature: every contract type |

## How a template becomes a contract document

1. Counsel adapts the template for the parties and the jurisdiction, and completes every `[TO BE AGREED]` field. No field has a default.
2. The parties sign it. The signed file is kept in the records system.
3. A commercial administrator records it against the contract in the staff console (storage key and SHA-256). Each record is a new version; after signature, only under an amendment.
4. THYRON's named approvers record their approvals against the contract's terms and documents as they stand; then the contract can be signed.
