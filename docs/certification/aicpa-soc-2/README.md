# SOC 2 (AICPA Trust Services Criteria) — mapping to THYRON controls

[← Certification](../README.md)

Facts only; not a statement that THYRON or any deployment meets these
criteria. **THYRON has no SOC 2 report.** A SOC 2 report is an attestation by
an independent CPA firm on a service organisation's description of its
system and its controls; the firm decides, on evidence it examines. This is a
readiness map against the 2017 Trust Services Criteria (with the revised
points of focus, 2022). Criterion titles are paraphrased; read the AICPA
publication for the criterion text.

## 1. The scheme

| | |
|---|---|
| Name and version | SOC 2 examination (AICPA attestation standards, AT-C 105 and 205) against TSP section 100, 2017 Trust Services Criteria for Security, Availability, Processing Integrity, Confidentiality, and Privacy (revised points of focus, 2022) |
| Country or organisation | International use; issued by the AICPA (United States) |
| Authority | The AICPA sets the criteria; licensed CPA firms perform examinations |
| Published at | aicpa-cima.com, Trust Services Criteria |
| Applies to | Service organisations whose customers need assurance over their controls; often asked for in procurement by customers in any country |
| Levels | Type 1 (design at a point in time) or Type 2 (design and operating effectiveness over a period, usually 6–12 months). Security (common criteria) is required; Availability, Processing Integrity, Confidentiality and Privacy are chosen |
| Assessors | Licensed CPA firms |
| Validity and renewal | A report covers its period; customers usually expect a new Type 2 report every year |
| Jurisdiction question | ‹CC›-8.1 in each jurisdiction's questions: e.g. [GH-8.1](../../legal-review/jurisdictions/gh/questions.md#8-procurement-security-certification), [US-8.1](../../legal-review/jurisdictions/us/questions.md#8-procurement-security-fedramp-stateramp-and-others) |

## 2. Scope of this mapping

| | |
|---|---|
| Deployment models in scope | Vendor-operated: shared cloud and dedicated cloud. Customer-operated and hybrid sites are the customer's systems; a SOC 2 report of THYRON would cover the THYRON-operated plane and the software delivery (signed releases and images) only |
| System assessed | The THYRON service as operated by THYRON |
| Operator | THYRON; the cloud hosting provider is a subservice organisation (carve-out method expected: its own SOC 2 report covers physical and infrastructure controls) |
| THYRON release | Any; evidence per release in `release-evidence/<release>/` |
| Site evidence | Not applicable |
| Out of scope | Not decided: which categories beyond Security are included is an owner decision (§6) |

Requirements on location, staff nationality or clearance, or component
origin: none in the criteria.

## 3. Requirements

Status as in [04](../../legal-review/04-controls-evidence-index.md): *Built*,
*Partial* (gap named), *Specified* (not built), or *Not covered*. For a Type 2
report, *Built* is only design: operating effectiveness needs records over the
period, which do not exist yet for any criterion. Abbreviations as in the
[ISO/IEC 27001 mapping](../iso-iec-27001-2022/README.md#3-requirements);
"A.x.y" points to its row.

### 3.1 Security — common criteria (CC)

| Requirement | Title | Controls (04) | Other evidence | Provided by | Status | Notes |
|---|---|---|---|---|---|---|
| CC1.1 | Commitment to integrity and ethical values | — | Product rules against misuse ([threat model §7](../../spec/21-threat-model.md#7-abuse-cases-and-misuse-prevention)) | THYRON | Not covered | No code of conduct |
| CC1.2 | Board independence and oversight | — | — | THYRON | Not covered | |
| CC1.3 | Structures, reporting lines, authorities and responsibilities | — | [spec 23 §10](../../spec/23-operations.md#10-raci) | THYRON | Partial | Operational RACI only |
| CC1.4 | Commitment to competence | — | — | THYRON | Not covered | |
| CC1.5 | Accountability for internal control | — | — | THYRON | Not covered | |
| CC2.1 | Relevant, quality information for internal control | C-38 | Monitoring, release-readiness reports | THYRON | Partial | |
| CC2.2 | Internal communication of objectives and responsibilities | — | — | THYRON | Not covered | |
| CC2.3 | Communication with external parties | — | [spec 23 §5.3](../../spec/23-operations.md#53-customer-and-regulator-notification) | THYRON | Specified | No customer-facing security commitments or disclosure channel |
| CC3.1 | Objectives specified to identify risks | — | NFRs ([spec 20](../../spec/20-non-functional-requirements.md)) | THYRON | Partial | |
| CC3.2 | Risk identification and analysis | — | [threat model](../../spec/21-threat-model.md); [risk register](../../spec/25-risk-register.md) | THYRON | Partial | No recurring risk assessment |
| CC3.3 | Fraud risk | C-10, C-12 | Abuse cases | THYRON | Partial | C-12 vetting *Specified* |
| CC3.4 | Changes that affect internal control | — | ADRs | THYRON | Partial | |
| CC4.1 | Ongoing and separate evaluations | — | CI checks; release gates; [penetration testing programme](../penetration-testing.md) | THYRON | Partial | No internal audit; no external test yet |
| CC4.2 | Communication of deficiencies | — | G-03 findings register with SLAs | THYRON | Partial | Penetration findings only |
| CC5.1 | Control activities that mitigate risks | C-01–C-56 | | THYRON | Partial | See the statuses in 04 |
| CC5.2 | General controls over technology | — | K1–K20, T1–T10 | THYRON | Partial | |
| CC5.3 | Policies and procedures | — | [runbooks](../../runbooks/README.md) | THYRON | Not covered | No approved policies |
| CC6.1 | Logical access security: software, infrastructure, architecture | C-01, C-03, C-14, C-47 | G-02; K-rules; KMS envelope encryption | THYRON | Built | |
| CC6.2 | Registration and authorisation of users | C-02, C-05 | | THYRON | Built | Customer side; staff provisioning procedure not written |
| CC6.3 | Role-based access, least privilege, removal | C-03, C-04, C-06, C-07, C-08 | | THYRON | Partial | C-08 *Specified*; no access reviews |
| CC6.4 | Physical access | — | | hosting provider | Not covered | Carved out to the provider's report |
| CC6.5 | Disposal of assets and data | C-49, C-50 | | THYRON | Partial | C-50 *Specified* |
| CC6.6 | Protection against threats from outside the system boundary | — | Network policies; TLS (NFR-SE-08); rate limits (NFR-SE-11) | THYRON | Built | |
| CC6.7 | Restriction of transmission and movement of information | C-36, C-49, C-22 | | THYRON | Partial | |
| CC6.8 | Prevention or detection of unauthorised or malicious software | C-52 | Signed images with SBOM and provenance; admission policy (K17); installer refusals | THYRON | Partial | No malware or vulnerability scanning of images; admission policy opt-in |
| CC7.1 | Detection of configuration changes and new vulnerabilities | — | Policy checks in CI; `npm audit` | THYRON | Partial | No drift detection or image scanning |
| CC7.2 | Monitoring for anomalies and security events | C-30, C-38 | THY-MON alerts; [`infra/monitoring`](../../../infra/monitoring/README.md) | THYRON | Partial | Not operated in production yet (G-10) |
| CC7.3 | Evaluation of security events | C-40 | Severity scheme | THYRON | Partial | |
| CC7.4 | Incident response | C-40 | [spec 23 §6](../../spec/23-operations.md#6-security-incident-and-account-compromise-runbook); [runbooks](../../runbooks/README.md) | THYRON | Partial | Not exercised |
| CC7.5 | Recovery from incidents | C-54 | G-08 | THYRON | Partial | No DR drill recorded |
| CC8.1 | Change management | C-48, C-52 | CI; release gates; signed bundles and images; versioned migrations | THYRON | Partial | Change approval not enforced in the repository (branch protection is a hosting setting) |
| CC9.1 | Risk mitigation for business disruption | — | NFR-DR-01–05 | THYRON | Partial | |
| CC9.2 | Vendor and business partner risk | — | | THYRON | Not covered | No supplier register (A.5.19) |

### 3.2 Availability (A)

| Requirement | Title | Controls (04) | Other evidence | Provided by | Status | Notes |
|---|---|---|---|---|---|---|
| A1.1 | Capacity is maintained, monitored and evaluated | — | G-07 load test; queue and latency alerts; [spec 23 §8](../../spec/23-operations.md#8-capacity-management) | THYRON | Partial | No load test recorded |
| A1.2 | Environmental protections, backup and recovery infrastructure | C-54 | NFR-DR; backup alerts ([backup-failed](../../runbooks/backup-failed.md)) | THYRON, hosting provider | Partial | Object storage and vault backups not covered |
| A1.3 | Recovery plan testing | C-54 | G-08; [`restore_check.sh`](../../../database/tests/restore_check.sh) | THYRON | Partial | Automated restore check; no full DR test |

### 3.3 Confidentiality (C)

| Requirement | Title | Controls (04) | Other evidence | Provided by | Status | Notes |
|---|---|---|---|---|---|---|
| C1.1 | Confidential information is identified and maintained | C-32, C-34 | [spec 22 §2](../../spec/22-data-governance.md#2-classification-scheme) | THYRON | Partial | Classification not enforced as labels |
| C1.2 | Confidential information is disposed of | C-31, C-44, C-45, C-50 | | THYRON | Partial | C-45, C-50 *Specified* |

### 3.4 Processing integrity (PI)

| Requirement | Title | Controls (04) | Other evidence | Provided by | Status | Notes |
|---|---|---|---|---|---|---|
| PI1.1 | Information about processing objectives and specifications | — | [API contracts](../../spec/07-api-contracts.md) | THYRON | Partial | |
| PI1.2 | Inputs are complete and accurate | C-15 | Database CHECK constraints and triggers | THYRON | Partial | |
| PI1.3 | Processing is complete, accurate and timely | C-17 | Outbox and queue alerts; no duplicate publication | THYRON | Partial | |
| PI1.4 | Outputs are complete, accurate and distributed as intended | C-15, C-16, C-18 | | THYRON | Partial | |
| PI1.5 | Inputs and outputs stored completely and accurately | C-34, C-38 | Hash chains | THYRON | Built | |

### 3.5 Privacy (P)

| Requirement | Title | Controls (04) | Other evidence | Provided by | Status | Notes |
|---|---|---|---|---|---|---|
| P1.1 | Notice of privacy practices | — | | THYRON | Not covered | No privacy notice |
| P2.1 | Choice and consent | C-11 | Consent references for named candidates | THYRON | Partial | |
| P3.1 | Collection consistent with objectives | C-26, C-29 | NFR-PR-01, NFR-PR-02 | THYRON | Built | |
| P3.2 | Explicit consent for collection where needed | C-11, C-26 | | THYRON | Partial | |
| P4.1 | Use consistent with objectives | C-24, C-29 | NFR-PR-05 | THYRON | Partial | |
| P4.2 | Retention | C-31, C-44, C-45 | NFR-PR-04 | THYRON | Partial | C-45 *Specified* |
| P4.3 | Disposal | C-31, C-50 | | THYRON | Partial | C-50 *Specified* |
| P5.1 | Access by data subjects | C-41, C-42 | NFR-PR-03 | THYRON | Partial | C-42 *Specified* |
| P5.2 | Correction by data subjects | C-41 | | THYRON | Partial | |
| P6.1 | Disclosure to third parties | C-24 | [processing activities](../../legal-review/02-processing-activities.md) | THYRON | Partial | No subprocessor list published |
| P6.2 | Records of authorised disclosures | C-38, C-39 | | THYRON | Partial | |
| P6.3 | Records of unauthorised disclosures | C-40 | | THYRON | Partial | |
| P6.4 | Commitments from third parties | — | | THYRON | Not covered | No data processing agreements with subprocessors |
| P6.5 | Notification of unauthorised disclosures by third parties | — | | THYRON | Not covered | |
| P6.6 | Notification to affected data subjects | — | [spec 23 §5.3](../../spec/23-operations.md#53-customer-and-regulator-notification) | THYRON | Specified | |
| P6.7 | Accounting of disclosures to data subjects | C-41 | | THYRON | Partial | |
| P7.1 | Quality of personal information | C-41 | | THYRON | Partial | |
| P8.1 | Inquiries, complaints and disputes | C-41 | | THYRON | Partial | DSR records only; no complaints process |

## 4. Gaps

As for ISO/IEC 27001 (organisational controls, policies, people, suppliers,
independent testing), plus, for a Type 2 report, **records over an
observation period** for every control: access reviews, change approvals,
alert handling, backups and restores, incident tickets. None exist yet,
because the service is not yet operated in production.

| Requirement | Gap | Closed by | Owner |
|---|---|---|---|
| CC1.x, CC2.2, CC5.3 | Governance and policies | Record | THYRON management |
| CC9.2, P6.4, P6.5 | Supplier and subprocessor management | Supplier register; agreements | Security lead; counsel |
| CC4.1, CC4.2 | Independent evaluation | First external penetration test; internal audit | Security lead |
| CC6.3 | Least privilege over time | Build C-08; access review records | Engineering lead |
| CC6.8, CC7.1 | Vulnerability and malware scanning of images | Scan the SBOMs; vulnerability register | Engineering lead |
| P1.1 | Privacy notice | Record | Counsel |
| All (Type 2) | Operating evidence | Run the controls in production for the observation period and keep the records | THYRON |

## 5. Evidence for people to provide

The system description (DC section 200), management's assertion, policies,
HR records, the hosting provider's SOC 2 report (carve-out), independent
penetration test reports, and operating records for the period. The evidence
pack ([`tools/assurance`](../../../tools/assurance/README.md)) collects what
the repository can prove.

## 6. Owner decisions

- **Which certification first** (ISO/IEC 27001 or SOC 2), and for SOC 2
  **Type 1 or Type 2** and **which categories** beyond Security: see the
  [options](../README.md#which-certification-first). Not decided.

## 7. Country schemes

As in the [ISO/IEC 27001 mapping §7](../iso-iec-27001-2022/README.md#7-country-schemes):
the jurisdiction question ‹CC›-8.1
([GH-8.1](../../legal-review/jurisdictions/gh/questions.md#8-procurement-security-certification),
[US-8.1](../../legal-review/jurisdictions/us/questions.md#8-procurement-security-fedramp-stateramp-and-others))
names the scheme; some country programmes accept a SOC 2 report as part of
the evidence.

## 8. Review

| Reviewed by | Role | Date | Against 04 as of commit |
|---|---|---|---|
| — | Not yet reviewed | — | — |
