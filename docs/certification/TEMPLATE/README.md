# ‹Scheme name› ‹version› — mapping to THYRON controls

[← Certification](../README.md)

Facts only; not a statement that THYRON or any deployment meets this scheme.
The assessor or accrediting authority decides. Replace every ‹…›; delete
nothing without saying why.

## 1. The scheme

| | |
|---|---|
| Name and version | ‹official title, version or edition› |
| Country or organisation | ‹ISO 3166-1 code, or the international body› |
| Authority | ‹the body that runs the scheme and accredits› |
| Published at | ‹official reference; date read› |
| Applies to | ‹which customers or systems must hold it, e.g. government bodies handling ‹classification›› |
| Levels | ‹levels or tiers; the level this mapping is for› |
| Assessors | ‹who may assess: accredited third parties, the authority, self-assessment› |
| Validity and renewal | ‹period; surveillance audits; what triggers reassessment› |
| Jurisdiction question | ‹CC›-8.1 in [`docs/legal-review/jurisdictions/‹cc›`](../../legal-review/jurisdictions/TEMPLATE/questions.md#8-procurement-security-certification) |

## 2. Scope of this mapping

| | |
|---|---|
| Deployment models in scope | ‹shared cloud / dedicated cloud / hybrid / private / sovereign› |
| System assessed | ‹THYRON's service, or the customer's site with THYRON as a component› |
| Operator | ‹who runs it› |
| THYRON release | ‹version; `release-evidence/<release>/`› |
| Site evidence | ‹`verify-site` report and installation record, if a site is assessed› |
| Out of scope | ‹modules, environments, interfaces excluded› |

Requirements on location, staff nationality or clearance, or component origin:
‹list them, or "none found"›.

## 3. Requirements

Status as in [04](../../legal-review/04-controls-evidence-index.md): *Built*,
*Partial* (gap named), *Specified* (not built), or *Not covered* (nothing in
THYRON addresses it). "Provided by" is who must supply the evidence.

| Requirement | Title | Controls (04) | Other evidence | Provided by | Status | Notes |
|---|---|---|---|---|---|---|
| ‹id› | ‹short title› | ‹C-xx› | ‹G-xx, K-xx, verify-site, record› | ‹THYRON / customer / partner / hosting provider› | ‹status› | ‹gap or condition› |

## 4. Gaps

Requirements with status *Partial*, *Specified* or *Not covered*, and what
would close each (a control to build, a record to produce, a person or
organisation to provide it):

| Requirement | Gap | Closed by | Owner |
|---|---|---|---|
| ‹id› | ‹what is missing› | ‹build / record / procurement› | ‹who› |

## 5. Evidence for people to provide

‹Physical security, personnel vetting, policies, assessments, hardware or
cryptographic module certificates the scheme requires, and who provides each.›

## 6. Review

| Reviewed by | Role | Date | Against 04 as of commit |
|---|---|---|---|
| ‹name› | ‹counsel / accreditation lead› | ‹YYYY-MM-DD› | ‹commit› |
