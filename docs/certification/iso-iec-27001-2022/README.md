# ISO/IEC 27001:2022 Annex A — mapping to THYRON controls

[← Certification](../README.md)

Facts only; not a statement that THYRON or any deployment meets this
standard. **THYRON holds no ISO/IEC 27001 certificate and has no information
security management system (ISMS) in operation.** A certification body
accredited for ISO/IEC 27001 decides, on evidence it examines. This is a
readiness map: what the repository already provides for each Annex A
control, and what is missing. Control titles are the short titles of
ISO/IEC 27001:2022 Annex A (equal to ISO/IEC 27002:2022); read the standard
for the requirement text.

## 1. The scheme

| | |
|---|---|
| Name and version | ISO/IEC 27001:2022 Information security, cybersecurity and privacy protection — Information security management systems — Requirements (with Amendment 1:2024, climate action) |
| Country or organisation | International (ISO and IEC) |
| Authority | Certification bodies accredited by a national accreditation body that is a member of the IAF |
| Published at | iso.org, standard 27001; edition 3, 2022-10 |
| Applies to | An organisation's ISMS for a stated scope. Often asked for by government and regulated customers in procurement, in any country |
| Levels | One level; the scope statement and Statement of Applicability (SoA) define what is covered |
| Assessors | An accredited certification body: stage 1 (documentation) and stage 2 (operation) audits |
| Validity and renewal | Three years, with yearly surveillance audits and a recertification audit |
| Jurisdiction question | ‹CC›-8.1 in each jurisdiction's questions: e.g. [GH-8.1](../../legal-review/jurisdictions/gh/questions.md#8-procurement-security-certification), [US-8.1](../../legal-review/jurisdictions/us/questions.md#8-procurement-security-fedramp-stateramp-and-others) |

## 2. Scope of this mapping

| | |
|---|---|
| Deployment models in scope | Vendor-operated: shared cloud and dedicated cloud (spec 10 §1). For customer-operated (private, sovereign) and hybrid sites, the customer's ISMS is certified, not THYRON's; THYRON is then a supplier (A.5.19–5.22) and this map shows what THYRON's software and supply chain contribute |
| System assessed | THYRON's organisation operating the THYRON service, and the development of THYRON |
| Operator | THYRON, with its cloud hosting provider (inherited physical and infrastructure controls) |
| THYRON release | Any; evidence per release in `release-evidence/<release>/` |
| Site evidence | Not applicable for vendor-operated; for customer sites see `verify-site` and the installation record |
| Out of scope | Nothing excluded yet: the scope statement is an owner decision (§6) |

Requirements on location, staff nationality or clearance, or component
origin: none in ISO/IEC 27001 itself. Country schemes may add them (§7).

### 2.1 The management system (clauses 4–10)

Certification needs a working ISMS, not only controls. **None of this exists
yet; all are gaps** owned by THYRON's management:

| Clause | Needed | Status |
|---|---|---|
| 4 Context | Scope statement; interested parties and their requirements (customers, regulators per jurisdiction) | Not covered |
| 5 Leadership | Information security policy approved by top management; roles (security lead exists as a release-gate role only) | Not covered |
| 6 Planning | Risk assessment and treatment method; risk treatment plan; Statement of Applicability; objectives. Inputs exist: [threat model](../../spec/21-threat-model.md), [risk register](../../spec/25-risk-register.md) | Partial (inputs only) |
| 7 Support | Competence, awareness, documented information control | Not covered |
| 8 Operation | Running the risk treatment; this map's controls in operation | Partial (engineering controls only) |
| 9 Performance evaluation | Monitoring and measurement; internal audit programme; management review | Not covered |
| 10 Improvement | Nonconformity and corrective action | Not covered |

## 3. Requirements

Status as in [04](../../legal-review/04-controls-evidence-index.md): *Built*,
*Partial* (gap named), *Specified* (not built), or *Not covered* (nothing in
THYRON addresses it). A control met only by a policy or by people is *Not
covered* until that policy or record exists, even where the software
supports it. "Provided by" is who must supply the evidence. Abbreviations:
G-xx release gates ([`tools/release-gates`](../../../tools/release-gates/README.md)),
K/T-xx infrastructure policy rules ([`check_policies.py`](../../../infra/tools/check_policies.py)),
THY-MON-xx alerts ([`infra/monitoring`](../../../infra/monitoring/README.md)).

### 3.1 Organisational controls (A.5)

| Requirement | Title | Controls (04) | Other evidence | Provided by | Status | Notes |
|---|---|---|---|---|---|---|
| A.5.1 | Policies for information security | — | [spec 08](../../spec/08-security.md) states intended controls | THYRON | Not covered | No approved policy set |
| A.5.2 | Information security roles and responsibilities | — | Release-gate roles in `gates.json`; [spec 23 §10 RACI](../../spec/23-operations.md#10-raci) | THYRON | Partial | Roles named for releases and operations; no appointed people or ISMS roles |
| A.5.3 | Segregation of duties | C-03, C-15, C-27, C-28, C-33 | G-xx `separate_preparer`; second-person rules in the database | THYRON | Partial | Built in the product and the release gates; organisational segregation (who may deploy, who may approve access) not documented |
| A.5.4 | Management responsibilities | — | — | THYRON | Not covered | |
| A.5.5 | Contact with authorities | — | [spec 23 §5.3](../../spec/23-operations.md#53-customer-and-regulator-notification) | THYRON | Specified | Regulator notification is specified per jurisdiction profile; no contact list |
| A.5.6 | Contact with special interest groups | — | — | THYRON | Not covered | |
| A.5.7 | Threat intelligence | — | [threat model](../../spec/21-threat-model.md) | THYRON | Partial | Threat model exists; no threat intelligence process |
| A.5.8 | Information security in project management | — | ADRs ([index](../../spec/adr/README.md)); threat model per milestone | THYRON | Partial | Security is part of design records; no written project procedure |
| A.5.9 | Inventory of information and other associated assets | — | [system and data inventory](../../legal-review/01-system-and-data-inventory.md); [spec 22 §3](../../spec/22-data-governance.md#3-data-inventory-by-schema); image attestation (SBOM per image) | THYRON | Partial | Data and software inventories exist; no inventory of hardware, accounts and services with owners |
| A.5.10 | Acceptable use of information and other associated assets | — | — | THYRON | Not covered | |
| A.5.11 | Return of assets | — | — | THYRON | Not covered | |
| A.5.12 | Classification of information | — | [spec 22 §2](../../spec/22-data-governance.md#2-classification-scheme) | THYRON | Specified | Scheme defined; not enforced as labels in the data model |
| A.5.13 | Labelling of information | C-32 | Case access levels | THYRON | Partial | Case and evidence access levels only |
| A.5.14 | Information transfer | C-36, C-49 | Signed release bundles; court export; customer export with manifest | THYRON | Partial | Technical transfers built; no transfer policy or agreements template |
| A.5.15 | Access control | C-01–C-07 | G-02, G-03 | THYRON | Built | Policy document still needed (A.5.1) |
| A.5.16 | Identity management | C-02, C-04, C-05 | — | THYRON | Built | Staff identity provider separate from customers' |
| A.5.17 | Authentication information | C-02, C-14 | NFR-SE-01 | THYRON | Partial | MFA required for memberships; staff credential handling procedure not written |
| A.5.18 | Access rights | C-03, C-08 | — | THYRON | Partial | Grants checked in the database; C-08 just-in-time access *Specified*; no periodic access review |
| A.5.19 | Information security in supplier relationships | — | [cross-jurisdiction issues](../../legal-review/03-cross-jurisdiction-issues.md) (AI and hosting providers) | THYRON | Not covered | No supplier register or assessment |
| A.5.20 | Addressing information security within supplier agreements | — | [pilot agreement checklist](../../pilot/agreement-checklist.md) (customer side) | THYRON | Not covered | |
| A.5.21 | Managing information security in the ICT supply chain | C-52 | Signed images with SBOM and SLSA provenance ([`release-images.yml`](../../../.github/workflows/release-images.yml), [`tools/supply-chain`](../../../tools/supply-chain/README.md)); base images pinned by digest (K18); admission policy (K17); `npm audit` in CI | THYRON | Partial | Built for THYRON's own artefacts; third-party actions pinned by tag, not commit; no supplier security review |
| A.5.22 | Monitoring, review and change management of supplier services | — | — | THYRON | Not covered | |
| A.5.23 | Information security for use of cloud services | C-46, C-47 | Terraform and policy rules T1–T7 | THYRON, hosting provider | Partial | Deployment registrations and policy checks built; no cloud provider assessment or exit plan for the provider |
| A.5.24 | Information security incident management planning and preparation | C-40 | [spec 23 §5–6](../../spec/23-operations.md#5-incident-management); [runbooks](../../runbooks/README.md) | THYRON | Partial | Product incident module and runbooks built; no tested organisational plan |
| A.5.25 | Assessment and decision on information security events | C-40 | [spec 23 §5.1 severities](../../spec/23-operations.md#51-severity-definitions); THY-MON alerts | THYRON | Partial | Severity scheme and alerts; on-call not staffed |
| A.5.26 | Response to information security incidents | C-40 | [spec 23 §6](../../spec/23-operations.md#6-security-incident-and-account-compromise-runbook) | THYRON | Partial | Runbook exists; never exercised |
| A.5.27 | Learning from information security incidents | C-40 | [spec 23 §5.4](../../spec/23-operations.md#54-post-incident-review) | THYRON | Specified | Review before SEV1/SEV2 closure is enforced; the learning process is not |
| A.5.28 | Collection of evidence | C-34, C-36, C-38 | Hash-chained custody and audit | THYRON | Built | For customer evidence and audit; forensic procedure for THYRON's own incidents not written |
| A.5.29 | Information security during disruption | C-54 | G-08; [spec 23 §7](../../spec/23-operations.md#7-backup-and-disaster-recovery) | THYRON | Partial | DR drill gate built; no drill recorded |
| A.5.30 | ICT readiness for business continuity | C-54 | NFR-DR-01–05; G-08; [`restore_check.sh`](../../../database/tests/restore_check.sh) | THYRON | Partial | Restore proven by a test; object storage and vault not covered (C-54); no business impact analysis |
| A.5.31 | Legal, statutory, regulatory and contractual requirements | C-19, C-28 | [legal review pack](../../legal-review/README.md); G-06 per jurisdiction | THYRON | Partial | Per-jurisdiction review process built; no assessment signed yet; C-19 *Specified* |
| A.5.32 | Intellectual property rights | — | [spec 15](../../spec/15-intellectual-property.md); SBOM per image (licences of components) | THYRON | Partial | No licence compliance review of the SBOMs |
| A.5.33 | Protection of records | C-34, C-38, C-44 | Release evidence kept per release | THYRON | Partial | Product records protected; no records retention schedule for THYRON's own records (penetration test evidence: [programme §8](../penetration-testing.md#8-evidence-retention)) |
| A.5.34 | Privacy and protection of PII | C-24, C-31, C-41–C-45 | [spec 22](../../spec/22-data-governance.md); [processing activities](../../legal-review/02-processing-activities.md) | THYRON | Partial | C-42, C-45 *Specified* |
| A.5.35 | Independent review of information security | — | [penetration testing programme](../penetration-testing.md); G-03 findings register | THYRON | Partial | Programme and gate built; no independent test or ISMS audit done |
| A.5.36 | Compliance with policies, rules and standards for information security | — | CI policy checks (K-, T-rules; monitoring checks); release gates | THYRON | Partial | Technical compliance checked automatically; no policy compliance reviews |
| A.5.37 | Documented operating procedures | — | [runbooks](../../runbooks/README.md); [sovereign install](../../../tools/sovereign-install/README.md); [key ceremony](../../../packages/release-tools/KEY-CEREMONY.md) | THYRON | Partial | Procedures written; not approved or exercised |

### 3.2 People controls (A.6)

| Requirement | Title | Controls (04) | Other evidence | Provided by | Status | Notes |
|---|---|---|---|---|---|---|
| A.6.1 | Screening | — | — | THYRON | Not covered | Country schemes may require clearance (§7) |
| A.6.2 | Terms and conditions of employment | — | — | THYRON | Not covered | |
| A.6.3 | Information security awareness, education and training | — | — | THYRON | Not covered | |
| A.6.4 | Disciplinary process | — | — | THYRON | Not covered | |
| A.6.5 | Responsibilities after termination or change of employment | C-04 | Revoked principals refused at once | THYRON | Partial | Technical revocation only; no leaver procedure |
| A.6.6 | Confidentiality or non-disclosure agreements | — | — | THYRON | Not covered | |
| A.6.7 | Remote working | — | — | THYRON | Not covered | |
| A.6.8 | Information security event reporting | — | [spec 23 §5](../../spec/23-operations.md#5-incident-management) | THYRON | Specified | No reporting channel for staff or the public (no vulnerability disclosure policy) |

### 3.3 Physical controls (A.7)

Vendor-operated: inherited from the cloud hosting provider's certified data
centres (its ISO/IEC 27001 certificate and SOC 2 report are the evidence);
THYRON's own offices and devices remain THYRON's. Customer-operated: the
customer's.

| Requirement | Title | Controls (04) | Other evidence | Provided by | Status | Notes |
|---|---|---|---|---|---|---|
| A.7.1 | Physical security perimeters | — | — | hosting provider | Not covered | Provider's report to be obtained and reviewed |
| A.7.2 | Physical entry | — | — | hosting provider | Not covered | |
| A.7.3 | Securing offices, rooms and facilities | — | — | THYRON | Not covered | THYRON offices |
| A.7.4 | Physical security monitoring | — | — | hosting provider | Not covered | |
| A.7.5 | Protecting against physical and environmental threats | — | — | hosting provider | Not covered | |
| A.7.6 | Working in secure areas | — | Key ceremony room requirements ([KEY-CEREMONY](../../../packages/release-tools/KEY-CEREMONY.md)) | THYRON | Specified | Ceremony procedure only |
| A.7.7 | Clear desk and clear screen | — | — | THYRON | Not covered | |
| A.7.8 | Equipment siting and protection | — | — | hosting provider | Not covered | |
| A.7.9 | Security of assets off-premises | — | — | THYRON | Not covered | Laptops; HSM tokens |
| A.7.10 | Storage media | — | Offline signing media in [KEY-CEREMONY](../../../packages/release-tools/KEY-CEREMONY.md) | THYRON | Specified | |
| A.7.11 | Supporting utilities | — | — | hosting provider | Not covered | |
| A.7.12 | Cabling security | — | — | hosting provider | Not covered | |
| A.7.13 | Equipment maintenance | — | — | hosting provider | Not covered | |
| A.7.14 | Secure disposal or re-use of equipment | C-50 | Cryptographic erasure specified | THYRON, hosting provider | Specified | |

### 3.4 Technological controls (A.8)

| Requirement | Title | Controls (04) | Other evidence | Provided by | Status | Notes |
|---|---|---|---|---|---|---|
| A.8.1 | User endpoint devices | — | — | THYRON | Not covered | No device management |
| A.8.2 | Privileged access rights | C-05, C-08 | K12; NFR-SE-09 | THYRON | Partial | Staff roles separated; just-in-time access (C-08) *Specified* |
| A.8.3 | Information access restriction | C-01, C-03, C-32, C-39 | G-02 isolation suites | THYRON | Built | |
| A.8.4 | Access to source code | — | — | THYRON | Not covered | Repository access and branch protection settings are outside the repository |
| A.8.5 | Secure authentication | C-02, C-04 | NFR-SE-01, NFR-SE-10; security acceptance tests | THYRON | Partial | Session timeouts specified (NFR-SE-10); passkeys per identity provider |
| A.8.6 | Capacity management | — | [spec 23 §8](../../spec/23-operations.md#8-capacity-management); G-07 load test; queue alerts | THYRON | Partial | Load test gate built; no load test recorded |
| A.8.7 | Protection against malware | — | Distroless, non-root images (K-rules); signed images only at admission (K17) | THYRON | Partial | No malware scanning of uploads or images |
| A.8.8 | Management of technical vulnerabilities | — | `npm audit` in CI ([`node.yml`](../../../.github/workflows/node.yml)); SBOM per image; NFR-SE-05; G-03 findings register | THYRON | Partial | No image vulnerability scanning against the SBOMs; no vulnerability register beyond penetration findings |
| A.8.9 | Configuration management | C-46, C-47 | Kubernetes and Terraform as code; K1–K20 and T1–T10 in CI | THYRON | Built | Drift detection specified (NFR-MT-02) |
| A.8.10 | Information deletion | C-31, C-44, C-45, C-49, C-50 | — | THYRON | Partial | C-45, C-50 *Specified* |
| A.8.11 | Data masking | C-24 | Observation summaries exclude personal data | THYRON | Partial | AI path only |
| A.8.12 | Data leakage prevention | C-14, C-24 | NFR-SE-04; THY-MON secret-in-logs alert ([runbook](../../runbooks/secret-in-logs.md)) | THYRON | Partial | Log scanning alert; no egress DLP |
| A.8.13 | Information backup | C-54 | G-08; NFR-DR-01–05 | THYRON | Partial | Object storage and vault not covered |
| A.8.14 | Redundancy of information processing facilities | — | NFR-DR; replication lag alert | THYRON, hosting provider | Partial | Multi-zone design; multi-region is separate M15 work |
| A.8.15 | Logging | C-38, C-39 | NFR-OB-01, NFR-OB-04; audit chain verification alerts | THYRON | Built | Infrastructure log retention is configuration, checked by review |
| A.8.16 | Monitoring activities | — | [`infra/monitoring`](../../../infra/monitoring/README.md) alerts, SLOs; G-10 | THYRON | Partial | Configuration built and checked; production monitoring not yet operated |
| A.8.17 | Clock synchronization | — | — | hosting provider | Not covered | Platform default; not documented |
| A.8.18 | Use of privileged utility programs | — | No shell in distroless images; K-rules | THYRON | Partial | No procedure for break-glass tools |
| A.8.19 | Installation of software on operational systems | C-52 | Signed release bundles; signed images required at admission (K17); installer refuses unsigned or mismatched images | THYRON, customer | Partial | Admission policy is opt-in until the owner decides (§6) |
| A.8.20 | Networks security | — | Network policies (K-rules); NFR-SE-08 TLS | THYRON | Built | |
| A.8.21 | Security of network services | — | Hybrid link mutual TLS ([`services/hybrid-link`](../../../services/hybrid-link)) | THYRON, hosting provider | Partial | Provider network services not assessed |
| A.8.22 | Segregation of networks | C-47 | Default-deny network policies; separate namespaces | THYRON | Built | |
| A.8.23 | Web filtering | — | — | THYRON | Not covered | Staff browsing |
| A.8.24 | Use of cryptography | C-14, C-47, C-52 | K13; [release-tools](../../../packages/release-tools/README.md) Ed25519 signing; KMS envelope encryption | THYRON | Partial | No cryptography policy; HSM product not chosen |
| A.8.25 | Secure development life cycle | — | CI on every change; ADRs; release gates | THYRON | Partial | Not written as a procedure |
| A.8.26 | Application security requirements | — | [spec 08](../../spec/08-security.md); NFR-SE; [spec 13 security acceptance](../../spec/13-acceptance-tests.md) | THYRON | Built | |
| A.8.27 | Secure system architecture and engineering principles | — | [spec 08 §2 Zero Trust](../../spec/08-security.md#2-zero-trust-security-model-source-a); threat model | THYRON | Built | |
| A.8.28 | Secure coding | — | TypeScript strict checks; tests | THYRON | Partial | No secure coding standard or static analysis tool |
| A.8.29 | Security testing in development and acceptance | — | Security acceptance tests (G-03 suites); isolation suites (G-02); penetration testing programme | THYRON | Partial | No external test yet |
| A.8.30 | Outsourced development | — | — | THYRON | Not covered | |
| A.8.31 | Separation of development, test and production environments | — | Overlays shared-cloud-dev, -staging, -prod; separate environments in Terraform | THYRON | Built | |
| A.8.32 | Change management | C-48 | Pull requests with CI; release gates; versioned migrations (NFR-MT-02) | THYRON | Partial | Approval of changes not enforced in the repository (branch protection is a hosting setting) |
| A.8.33 | Test information | — | Test fixtures are synthetic ([`database/tests/fixtures`](../../../database/tests/fixtures)); penetration tests use test tenants only | THYRON | Built | |
| A.8.34 | Protection of information systems during audit testing | — | [rules of engagement template](../penetration-testing.md#4-rules-of-engagement-template) | THYRON | Specified | |

## 4. Gaps

The organisational gap dominates: an ISMS (§2.1), approved policies, people
controls and supplier management. Engineering gaps that would close
controls:

| Requirement | Gap | Closed by | Owner |
|---|---|---|---|
| Clauses 4–10 | No ISMS | Policies, risk method, SoA, internal audit, management review | THYRON management |
| A.5.1, A.5.4, A.5.10, A.6.x, A.7.x (THYRON's own), A.8.1, A.8.23 | Policies and people controls | Record (policy set, HR procedures, device management) | THYRON management |
| A.5.19–A.5.22 | Supplier management | Supplier register; review of the hosting provider's and AI providers' certificates and reports | Security lead |
| A.5.35, A.8.29 | No independent test | First external penetration test ([programme](../penetration-testing.md)) | Security lead |
| A.8.2, A.5.18 | Just-in-time privileged access | Build C-08; periodic access review record | Engineering lead |
| A.8.8 | Vulnerability scanning of images | Scan the SBOMs in the release pipeline; vulnerability register | Engineering lead |
| A.8.10, A.7.14 | Verified deletion, retention rounds | Build C-45, C-50 | Engineering lead |
| A.8.13 | Backups of object storage and vault | Extend restore checks (C-54) | Engineering lead |
| A.8.4, A.8.32 | Source access and change approval | Branch protection and required reviews, recorded as evidence | Engineering lead |
| A.8.19 | Admission policy optional | Owner decision to make it mandatory in production overlays (§6) | Owner |
| A.5.21 | Third-party CI actions pinned by tag | Pin by commit SHA | Engineering lead |

## 5. Evidence for people to provide

The ISMS documents and records (scope, policy, risk assessment and
treatment, SoA, internal audit reports, management review minutes); HR
records (screening, agreements, training); the hosting provider's ISO/IEC
27001 certificate and SOC 2 report; independent penetration test reports;
the key ceremony records. The evidence pack
([`tools/assurance`](../../../tools/assurance/README.md)) collects what the
repository can prove and lists these as items for people.

## 6. Owner decisions

- **Which certification first** (ISO/IEC 27001 or SOC 2): see the options in
  the [certification README](../README.md#which-certification-first). Not
  decided.
- **Scope statement**: vendor-operated service only, or also THYRON's
  development and release of software for customer-operated sites.
- Making the image signature admission policy mandatory in production
  overlays (A.8.19).

## 7. Country schemes

National schemes often build on ISO/IEC 27001 or accept it as part of the
evidence. The mapping per country starts from the jurisdiction question
‹CC›-8.1 ([GH-8.1](../../legal-review/jurisdictions/gh/questions.md#8-procurement-security-certification),
[US-8.1](../../legal-review/jurisdictions/us/questions.md#8-procurement-security-fedramp-stateramp-and-others));
when counsel names a scheme, its mapping is made from the
[TEMPLATE](../TEMPLATE/README.md) and can reuse the rows above.

## 8. Review

| Reviewed by | Role | Date | Against 04 as of commit |
|---|---|---|---|
| — | Not yet reviewed | — | — |
