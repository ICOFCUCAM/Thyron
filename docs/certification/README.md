# Certification and accreditation

How a country's security certification or accreditation scheme for
government or regulated systems is mapped to THYRON's controls, and where the
evidence for each control is. For the customer's accreditation team, the
assessor, and THYRON's own compliance staff.

Facts only. **THYRON holds no certification or accreditation in any
country.** Nothing in this folder states, or should be read as stating, that
THYRON or any deployment of it meets a scheme. Whether a deployment meets a
scheme is decided by the scheme's assessor or accrediting authority, for that
deployment, on evidence they examine.

## Who is certified

Most schemes accredit a *system* as operated by someone, not a product. Which
party a scheme looks at depends on the deployment model (spec 10 §6;
ADR-0035):

| Deployment model | System operated by | Usually assessed |
|---|---|---|
| Shared or dedicated cloud, vendor-operated | THYRON | THYRON's service, its cloud provider's inherited controls, the customer's use |
| Private or sovereign, customer-operated ([`infra/k8s/overlays/on-premises`](../../infra/k8s/overlays/on-premises/README.md), [`tools/sovereign-install`](../../tools/sovereign-install/README.md)) | The customer, or a partner it appoints | The customer's site, with THYRON's software and supply chain as a component |
| Hybrid | Both | Each plane by whoever runs it, and the link between them |

The question for each jurisdiction is asked in the legal review pack
([jurisdiction template §8](../legal-review/jurisdictions/TEMPLATE/questions.md#8-procurement-security-certification),
‹CC›-8.1 and ‹CC›-8.2); the answer names the scheme and the mapping is done
from this folder's [TEMPLATE](TEMPLATE/README.md).

## Where the evidence is

The mapping never restates controls; it points to the existing records:

1. **Controls** — [`docs/legal-review/04-controls-evidence-index.md`](../legal-review/04-controls-evidence-index.md):
   each control C-01 to C-56 with its layer (database, API, infrastructure,
   tool), the migration, the automated test that proves it, the design
   decision, and its status (*Built*, *Partial* with the gap named,
   *Specified* = not built). Map a scheme requirement to these ids. A
   requirement met only by a *Specified* control is a gap, not a pass.
2. **Release evidence** — [`tools/release-gates`](../../tools/release-gates/README.md):
   gates G-01 to G-12 (spec 13 §9) with the evidence each release needs —
   automated suite results (tenant isolation, security acceptance, editorial
   controls, export, database rules), and records signed off by named people
   (architecture review, security assessment / penetration test, platform
   permissions, legal compliance assessment per jurisdiction, load test,
   disaster-recovery drill, monitoring). `release-evidence/<release>/` holds
   what a release was decided on; an assessor can be given that folder and
   the runner's report.
3. **The site itself** — `thyron-release verify-site`
   ([`packages/release-tools`](../../packages/release-tools/README.md)) reports
   data, operational, legal and technical sovereignty for one site, marking
   everything not observed on the site as "review"; the installation record
   of [`tools/sovereign-install`](../../tools/sovereign-install/README.md)
   records what was verified at installation (bundle, licence, cancellation
   list, model pack and weights digests, rendered manifests).
4. **Infrastructure policy** — [`infra/tools/check_policies.py`](../../infra/tools/check_policies.py)
   rules K1–K13 and T1–T7 (pinned images, non-root, network policy, no cloud
   services or standing vendor access on-premises, customer-managed keys for
   sovereign), run in CI on every change.
5. **Specification** — security ([08](../spec/08-security.md)), threat model
   ([21](../spec/21-threat-model.md)), data governance ([22](../spec/22-data-governance.md)),
   non-functional requirements ([20](../spec/20-non-functional-requirements.md)):
   what is intended, including what is not yet built.

## Typical areas of a scheme and the controls they meet

Scheme structures differ; most cover these areas. The right-hand column is
where to look, not a claim that a requirement is met.

| Area | Controls (04) | Other evidence |
|---|---|---|
| Access control, identity, privileged access | C-01–C-08 (C-08 just-in-time access: *Specified*) | G-02, G-03; K12 |
| Separation of customers / tenants | C-01, C-05–C-07 | G-02 (isolation suites) |
| Cryptography and key management | C-14, C-47, C-52 (HSM not chosen) | K13; on-premises key management (KMIP or Vault, customer-held) |
| Logging, audit and monitoring | C-38, C-39 | G-10 |
| Incident management | C-40 | [runbooks](../runbooks/README.md); G-08 |
| Data protection, retention, subject rights | C-31, C-41–C-45 (C-42, C-45 *Specified*) | G-06 |
| Data location and sovereignty | C-22, C-46–C-48, C-53 | `verify-site`; residency registration |
| Supply chain and software integrity | C-52 | signed bundles, cancellation lists, model packs; installation record |
| Backup, continuity, exit | C-49–C-51, C-54 (C-50 *Specified*) | G-08, G-09 |
| AI use | C-20–C-25 (C-25 *Specified*) | model pack evaluation and approval record; self-hosted provider ([core-api docs](../../services/core-api/docs/self-hosted-ai.md)) |
| Secure development and testing | — | CI suites; G-01, G-03, G-12 |
| Physical, personnel and environmental security | none in software | the operator's: data centre, staff vetting and clearance |
| Accessibility (where in scope) | C-55, C-56 (*Specified*) | — |

## What no repository evidence covers

These are always for people and organisations, and a mapping must say who
provides each: physical security of the hardware and premises; personnel
vetting and clearance of operators (customer's and THYRON's); the operator's
policies and procedures; penetration tests and assessments by an assessor the
scheme accepts; HSM and hardware certification (for example a cryptographic
module validation the scheme requires); and the assessor's or authority's own
decision. Gates G-03 (security assessment), G-07 (load test) and G-08
(disaster recovery) need records signed by people before any release is
ready.

## Doing a mapping

1. Copy [`TEMPLATE/`](TEMPLATE/README.md) to `docs/certification/<scheme-id>/`
   (lower-case, e.g. `xx-cloud-security-scheme`), one folder per scheme and
   version.
2. Fill in the scheme's facts from its official publication (title, version,
   authority, where published), the deployment models in scope, and who is
   assessed.
3. For each requirement, give the scheme's id and short title, the control ids
   from 04 and other evidence, who provides it (THYRON, customer, partner,
   hosting provider), and the status from 04 (*Built*, *Partial*, *Specified*,
   or *Not covered*). Never mark a requirement as met: the assessor decides.
4. List the gaps: requirements with *Specified* or *Not covered* status.
5. Have counsel or the customer's accreditation lead review the mapping;
   record the review and the date. Update it when 04 changes (a status moving
   from *Specified* to *Built* is the usual reason).
