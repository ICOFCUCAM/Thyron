# Blank release-evidence records for Uganda (UG)

Prepared for milestone M18. Uganda is the **first launch country** chosen by
the owner (D-32, 2026-12-23), with a pilot customer not yet named. Uganda is
data like any other country: nothing in `gates.json` names it, and these
records sit beside those of every other jurisdiction.

| Record | Gate | Who signs (`gates.json`) |
|---|---|---|
| `legal-compliance-assessment.UG.json` | G-06 | `legal_counsel` qualified in Uganda; the signed assessment attached |
| `monitoring-operational.UG.json` | G-10 | `platform_on_call_lead` or `engineering_lead` |
| `platform-permissions.<platform>.UG.json` (instagram, x, linkedin, tiktok, youtube) | G-04 | `integration_lead` or `compliance_officer` |

The platforms are those [`tools/pilot/countries/ug.json`](../../../pilot/countries/ug.json)
does not mark unavailable. Facebook is `unavailable` there: independent
measurements report that access to it in Uganda has been blocked by
regulatory order since January 2021 (not verified by THYRON). If it is later
verified as reachable and lawful to use, change the country file first, then
add its record here. The release scope for a release targeting Uganda alone
is [`../scope-ug.example.json`](../scope-ug.example.json); a release
targeting several countries lists each with its own platforms, as in
[`../scope.example.json`](../scope.example.json).

**Every record is blank: no approver, date, reference or outcome.** The
runner therefore reports each of them as missing evidence, never as passed
(`test_release_gates.py`, `test_uganda_blank_records_report_missing_evidence`).
Release-wide gates (G-01, G-03, G-07, G-08 and the suites) need no Uganda
record; they are decided once per release.

To use them for a release: copy them into `release-evidence/<release>/records/`,
set `release`, and fill each record only when the named person has signed:
`approver`, `date`, `reference`, `outcome`, and the signed document under
`documents/` with its SHA-256 (format in
[`release-evidence/README.md`](../../../../release-evidence/README.md)). Do not
commit filled records with the code. The full sequence is in
[`docs/pilot/launch-ug.md`](../../../../docs/pilot/launch-ug.md).
