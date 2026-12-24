# 09 — Governance, compliance and responsible operations

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-09 |
| Version | 1.1 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-21 |

Because THYRON serves institutional and political clients, governance must be built into the product rather than added later. (Source A)

---

## 1. Six governance systems (source A)

### A. Client transparency

- Verify client identity.
- Record account ownership.
- Record organisational affiliation.
- Identify who funds and authorises communications.
- Keep client activity separate.

### B. Editorial governance

- Source verification.
- Content provenance.
- Human approval.
- Correction and withdrawal procedures.
- Disclosure of AI-generated media where appropriate.

**Implemented in M7 (editor).** Source verification, human approval, correction and withdrawal are enforced in the database ([ADR-0030](adr/0030-editorial-governance.md), migration 0018). An approval needs every source verified and comes from a person holding `approval.decide`, never the author, on the exact text. Content provenance is the immutable version history, the append-only status history and the decisions with their reviews. A correction reopens approved or published content for review, with a reason and a public notice. A withdrawal is final and stops queued publishing. Disclosure of AI-generated text has been enforced since M6; for media it follows with the media agents.

### C. Political advertising controls

- Distinguish organic communications from paid political advertising.
- Record sponsors and funding information.
- Check applicable political advertising restrictions.
- Maintain required advertising disclosures.
- Prevent unauthorised political advertising.

### D. Data protection

- Minimise personal data.
- Avoid sensitive political profiling.
- Set retention periods.
- Provide deletion and access workflows.
- Maintain processing agreements with clients.

### E. Platform compliance

- Follow individual platform automation rules.
- Respect API rate limits.
- Honour account suspensions and restrictions.
- Never use fake engagement or engagement manipulation.

### F. Incident response

- Account compromise procedures.
- Emergency publication suspension.
- Token revocation.
- Incident investigation.
- Client notification.
- Evidence preservation.

---

## 2. Multi-jurisdiction governance (sources A, D)

THYRON supports multi-jurisdiction governance through versioned compliance profiles per jurisdiction, reviewed before deployment (see [02, section 8](02-platform-architecture.md#8-jurisdiction-independence-source-d)).

Example: if the operating country is Norway, the legal assessment should include applicable GDPR requirements, Norwegian election and political advertising rules, and the EU Digital Services Act and political advertising framework where applicable. Other national jurisdictions require their own assessment. Political advertising and election-period rules must be checked before launch. (Source A)

---

## 3. US regulatory configuration (source C)

The initial US environment requires a formal legal and compliance workstream.

The compliance engine supports configurable checks covering:

| Area | Implementation |
|---|---|
| Federal and state election rules | Jurisdiction-specific rule registry |
| Political advertising | Sponsor, funding and disclosure records |
| Campaign finance | Relevant client classification and reporting controls |
| Privacy | Applicable federal and state privacy requirements |
| Data protection | Collection, access, retention and deletion policies |
| Platform rules | Provider-specific political and automation policies |
| Accessibility | Accessible content and interface checks |
| Records | Evidence retention and audit procedures |

The legal rules must be reviewed by qualified US counsel before activation. The system must not claim legal compliance simply because a configuration profile has been selected.

Political advertising, election activity and public communications may have different requirements depending on the client, jurisdiction, activity and timing.

---

## 4. Compliance, trust and responsible operations (source E)

The full text of source E's section 15 is in [11, section 15](11-commercial-architecture.md#15-compliance-trust-and-responsible-operations). It requires the platform to be designed for lawful public-source monitoring, documented source provenance, defensible evidence preservation, role-based case access, human review of consequential findings, data minimisation, defined retention periods, independent auditability, lawful access authorisation, transparent incident reporting and customer-controlled data governance, and it prohibits covert political influence operations, fabricated identities, artificial public engagement and unlawful mass surveillance.

Editor's note (GAP): source E's intelligence modules need governance rules of their own that the six systems above do not yet cover — legal basis and authorisation records per investigation, chain of custody for evidence, and oversight of consequential findings.

**Responsible use of the M21 integrations.** Every way M21 lets information leave THYRON is off by default and governed:
Web Push carries only an identifier; guest access and briefing share links are time-boxed, approved, watermarked,
revocable and audited; the public API is read-only and scoped; outbound webhooks refuse private destinations; governed
automation cannot publish, approve or delete, and every run is audited. None of them widens what the responsible-use
limits in this specification allow: a guest or an API key sees no more than a person in that role could. The switches and limits are
in [docs/integrations](../integrations/README.md).

**Trust centre (M22).** Customers see and act on how THYRON treats them, in the client portal's trust centre:

- *Explainability.* Each alert explains why it fired: the rule (through the indicator's rule, never by guessing from the
  code), the matched terms and the source. A rule from another tenant is never shown; watchlist values of individuals
  are hidden from people who are not investigators. Each refusal explains itself from a catalogue by problem code
  (what happened, the rule, who can change it, what to do), in English, French and Arabic.
- *Ethics review before sensitive uses.* Coordinated-activity detection, forensic web capture, watchlists of individuals
  and guest access need an approved ethics review by named reviewers (a decision and conditions, optionally an end date)
  before they can be switched on or used. It is an extra gate and never replaces the country's own gate. The reviewer
  roles and the minimum number are configurable per national environment (open owner decision; by default compliance
  officer and tenant owner, at least two, and never the requester). Withdrawing or expiring a review blocks new
  switch-ons and new uses; it does not switch off what is already on, which the tenant must do itself.
- *Transparency reports.* THYRON staff record government requests about customers and how they were answered. Only
  requests approved for publication by a super administrator are counted, figures are computed from the records and
  nothing is invented. Publishing is off until a super administrator switches it on with a cadence and a reason (open
  owner decision).
- *Plain-language policy summaries.* Privacy, acceptable use and AI use are summarised beside the legal text, versioned
  with it, written and approved by two different super administrators; the legal text prevails.
