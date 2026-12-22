# ADR-0033: Cases, findings, evidence and court export: need-to-know grants by level, two-person release, custody by authority, write-once evidence and verifiable packages (M9 part 2)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (owner decision D-21, 2026-12-22; implemented in M9 part 2) |
| Date | 2026-12-22 |
| Reconciliation item | — |
| Deciders | THYRON owner (D-21), on THYRON engineering's proposal |

## Context

Part 2 of milestone M9 ([ADR-0032](0032-monitoring-and-analytics.md)) builds cases, findings, evidence and custody, the court export and AI summaries of observations ([19 §4, §6](../19-intelligence-modules.md)). Its acceptance tests are I-007 to I-012, I-014 and I-016 ([13 §6](../13-acceptance-tests.md)).

Before part 2, migrations 0006 and 0008 had these rules:

- a crime-intelligence case needs a legal authorisation;
- a consequential finding is released only after review by a second person;
- case material is visible only to the lead and to holders of an access grant;
- evidence items never change;
- custody events are append-only, numbered and hash-chained, and an event whose hash differs from the item's is refused.

Everything else was open to the application role:

- anyone could open a case naming anyone as lead, under any authorisation, pending or revoked;
- grants were written by anyone with access, at any level, to anyone, including themselves;
- the levels `read`, `contribute` and `manage` were stored but not enforced;
- the application wrote the reviewer of a finding itself, so the two-person check trusted the application;
- anyone with access registered evidence and recorded custody as any actor, sealed items were still analysed, and disposal ignored legal holds;
- an integrity failure was refused but nobody was told;
- nothing produced a package a court could check.

## Decision

1. **Cases are opened by authority, and their authorisation is checked whenever they open** (migration 0021).
   - **Opening.** It needs `case.write`, held by the case investigator. The database makes the caller the lead and records the opener, and the case always starts `open`.
   - **The module.** A crime-intelligence case needs the `crime_intel` module. Any other case needs one of the intelligence modules (`crime_intel`, `psi`, `threat_detection` or `evidence`).
   - **The authorisation.** A case with an authorisation opens, or reopens, only under an active authorisation of its workspace that has not passed `valid_until`. For a crime-intelligence case it must also cover `crime_intel`. Otherwise: 403 `intelligence.authorisation_required` (I-007).
   - **The lifecycle.**
     - open → suspended or closed;
     - suspended → open or closed;
     - closed → archived;
     - archived is final.

     Suspending and closing need a reason. The database records who closed the case and when.
   - **Who changes a case.** Only the lead or a `manage` holder. The number, type, workspace and lead never change. The authorisation changes only when a suspended case reopens under a new one. Cases are never deleted.
   - **Revocation and expiry.** When an authorisation is revoked or expires, its open cases are suspended along with its collection tasks, with the reason recorded.
2. **Grants are given by need to know, at enforced levels.**
   - **Who grants.** Only the lead or a `manage` holder, never to oneself (403 `intelligence.self_grant`). Only a member of the case's workspace may receive a grant, never the lead. A grant states why the person needs to know, and its expiry is in the future.
   - **The levels.**
     - `read`: reads the case, its findings, evidence and custody log, and records the reader's own `accessed` and `analysed` events;
     - `contribute`: also writes findings, and for evidence custodians, registers and handles evidence;
     - `manage`: also grants access and changes the case.
   - **No edits.** A grant never changes. It is revoked with a reason, which is final, and access is given again as a new grant. A closed case takes no new grants.
   - **Who sees grants.** Those with access to the case, and the grantee.
   - **404, not 403.** Without access, a case, its evidence and its custody log read as not found (I-009).
3. **Findings are written by contributors and released by a second person, recorded by the database.**
   - **Writing.** It needs `finding.write` and contribute access to an open case. The database records the author. A finding starts as a draft or pending review, never released.
   - **Drafts.** Only the author edits a draft, and only the author submits it. Nothing else is ever edited.
   - **Release.** Pending review → released needs contribute access. The author of a consequential finding is refused (403 `intelligence.same_person`, I-008). The application cannot write `reviewed_by`; the database records the person who releases it (I-012), and the release is audited and announced as `intelligence.finding.released`.
   - **Withdrawal.** Withdrawal from any other state needs a reason, and a withdrawn finding stays withdrawn. Findings are never deleted.
   - **AI-drafted findings.** A finding drafted by an AI task names the task, and only once a person has approved the task's result. It is then marked `ai_assisted`. AI never releases a finding.
4. **Evidence is registered by the custodian, and registration is its first custody event.**
   - **Registering.** It needs `evidence.register` (the evidence custodian) and contribute access to an open or suspended case, with the `evidence` module.
   - **The database's checks.** It records who registered the item and refuses an acquisition time in the future. A source or observation must be of the case's workspace.
   - **Registration as custody.** Registering writes the custody event `registered`, which is never recorded twice.
5. **Custody is recorded by authority, with the actor from the session.**
   - **Who records what.**
     - Anyone with read access records their own `accessed` and `analysed`.
     - Every other action needs `custody.write` (the evidence custodian) and contribute access.
     - The actor is always the session's, whatever the request says.
   - **Transfers.** A transfer names a receiving custodian who is a member of the workspace. The API records the giving custodian.
   - **Sealed items.** A sealed item is only accessed, exported, returned or disposed.
   - **Disposal.** Nothing follows disposal. Disposal is refused while a legal hold covers the item, its case or its workspace (409 `intelligence.legal_hold`).
6. **An integrity failure is refused and declared as an incident** (I-010).
   - The API re-computes the stored object's hash at every custody event, export and download.
   - If it, or a hash the handler gives, differs from the registered hash, the event is refused with 422 `evidence.integrity_failure`.
   - In a transaction of its own, `intelligence.declare_integrity_failure()` then declares a SEV2 `data_breach` incident on the case, commanded by its lead, with both hashes in its first action. The database checks that the hashes really differ.
   - The failure is audited and announced as `intelligence.evidence.integrity_failed`.
7. **Evidence objects are stored write-once.**
   - An object is uploaded on its own (`application/octet-stream`, at most `EVIDENCE_MAX_BYTES`, read only after the caller's role and case access are checked), then registered.
   - The store names each object by tenant and SHA-256, creates it exclusively and makes it read-only, so storing the same bytes again finds the same object and nothing is overwritten.
   - A reference names its tenant: another tenant's is refused. Registration re-reads the object and refuses a hash that differs from the submitter's (422 `evidence.hash_mismatch`).
   - `EVIDENCE_STORE_DIR` is required in production, where it is object storage with object lock (THR-041).
   - The original never goes to an AI provider (19 §6).
8. **Court exports are packages anyone can verify** (I-016).
   - **Who exports.** Only the evidence custodian (`evidence.export`) with contribute access, and never for an archived case.
   - **One transaction.**
     - Every item's object is re-read and its hash re-computed.
     - An `exported` custody event is appended for each item.
     - Every chain must verify, or 409 `intelligence.custody_broken`; the database checks this again.
     - The manifest is hashed and recorded in `intelligence.case_exports`, which never changes.
   - **The manifest** holds:
     - the case and its authorisation;
     - the released findings;
     - each item with its hash, size, acquisition and full custody log;
     - how everything is hashed.

     Its hash is the SHA-256 of its canonical JSON (keys sorted, no whitespace, UTF-8).
   - **The package.** It is the recorded manifest, its hash and the files (base64), each checked against its hash again when downloaded, and the download is audited.
   - **Verifying.** `packages/contracts/tools/verify_case_export.py` uses only the Python standard library, so it runs on a clean machine without THYRON. It checks the manifest hash, each file's hash and each custody chain, row by row, with the database's own formula.
9. **AI summarises a collection task's observations as untrusted material** (I-014).
   - **The task type.** `observation_summary` runs on the monitoring agent (the `psi` module). Analysts and case investigators ask for it, and its result needs a person's review.
   - **What it refuses.** It names a collection task of its workspace, and is refused for a task about named individuals (422 `ai.individuals_excluded`).
   - **What the model is sent.** Observations holding personal data are left out unless anonymised. The others' summaries go to the model numbered, inside an untrusted block whose tag carries a random marker (ADR-0029).
   - **What the model returns.** Themes, gaps and any suspected instructions found in the observations. Tools the model asks for are refused and recorded unless the agent holds them, and none is run on the model's word.
   - **The API.** The AI endpoints now admit the analyst and the case investigator. Which task types each role may ask for stays the database's rule.
10. **The API.**
    - `CasesController`:
      - cases: open, list, read and change;
      - grants: give, list and revoke;
      - findings: record, list, edit a draft, and submit, release or withdraw;
      - evidence: upload, register, list and read;
      - custody: record, read the log and verify;
      - exports: create, list and download the package.
    - New operations in the contract: `editFinding`, `uploadEvidence`, `getEvidence`, `exportCase`, `listCaseExports` and `getCaseExportPackage`.
    - New responses: 413 and 415.
    - Problem codes about the request itself (`intelligence.grant_invalid`, `.evidence_invalid`, `.custody_invalid`, `.export_incomplete`, `ai.input_invalid`, `ai.individuals_excluded`) map to 422.
    - Events:
      - `intelligence.case.opened` and `.status_changed`;
      - `intelligence.finding.released` and `.withdrawn`;
      - `intelligence.evidence.registered` and `.integrity_failed`;
      - `intelligence.case.exported`.

## Consequences

- **Need to know is enforced below the API, at every level.**
  - A defect in the API cannot open a case under an unverified authorisation.
  - It cannot let anyone grant themselves access, release their own finding or record custody as someone else.
  - It cannot dispose of held evidence or export a broken chain.
- **The review record cannot be forged by the application.** The reviewer is always the session's actor.
- **Packages are checked without trusting THYRON.** Anyone with the package and the script can show that nothing was changed after export.
- **What is not built yet:**
  - signing packages with the tenant's key (19 §6 step 6);
  - the nightly chain verification (19 §6 step 5);
  - removing uploads that were never registered;
  - streaming packages larger than `EVIDENCE_EXPORT_MAX_BYTES` (default 200 MiB);
  - case and evidence screens.

## Alternatives considered

- **Store evidence in the database.** Rejected: object storage with object lock is the write-once control THR-041 names. The database keeps the hash, so a changed object is detected either way.
- **One upload-and-register call with the file in JSON.** Rejected: base64 in JSON is a third larger and hits the JSON body limit. A separate upload is read only after the role and case checks.
- **A zip package with a detached signature.** Deferred: the JSON package can be checked with the standard library alone. Signing follows with the tenant's key management.

## References

- [`0021_cases_evidence.sql`](../../../database/migrations/0021_cases_evidence.sql), [`17_cases_evidence.sql`](../../../database/tests/17_cases_evidence.sql), [`04_intelligence_controls.sql`](../../../database/tests/04_intelligence_controls.sql)
- [`cases.controller.ts`](../../../services/core-api/src/intelligence/cases.controller.ts), [`evidence-store.ts`](../../../services/core-api/src/intelligence/evidence-store.ts), [`case-export.ts`](../../../services/core-api/src/intelligence/case-export.ts), [`verify_case_export.py`](../../../packages/contracts/tools/verify_case_export.py)
- [`cases.test.ts` (integration)](../../../services/core-api/test/integration/cases.test.ts), [`cases.test.ts` (unit)](../../../services/core-api/test/unit/cases.test.ts)
- [19 §4, §6](../19-intelligence-modules.md), [ADR-0029](0029-ai-orchestration-and-content-studio.md), [ADR-0032](0032-monitoring-and-analytics.md)
