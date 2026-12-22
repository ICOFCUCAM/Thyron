# Blank release-evidence records for Ghana (GH)

Prepared for milestone M14, in which Ghana is the **candidate** second launch
country. The owner has not yet decided the next launch countries (roadmap
[12 §2.1](../../../../docs/spec/12-roadmap.md), M14 "decide first"); these
records prepare the evidence, they do not decide the launch.

| Record | Gate | Who signs (`gates.json`) |
|---|---|---|
| `legal-compliance-assessment.GH.json` | G-06 | `legal_counsel` qualified in Ghana; the signed assessment attached |
| `monitoring-operational.GH.json` | G-10 | `platform_on_call_lead` or `engineering_lead` |
| `platform-permissions.<platform>.GH.json` (facebook, instagram, x, linkedin, youtube) | G-04 | `integration_lead` or `compliance_officer` |

The platforms are those [`tools/pilot/countries/gh.json`](../../../pilot/countries/gh.json)
does not mark unavailable (TikTok is unavailable there). The release scope for
a release targeting the United States and Ghana is
[`../scope.example.json`](../scope.example.json).

**Every record is blank: no approver, date, reference or outcome.** The
runner therefore reports each of them as missing evidence, never as passed
(`test_release_gates.py`, `test_ghana_blank_records_report_missing_evidence`).
Release-wide gates (G-01, G-03, G-07, G-08 and the suites) need no Ghana
record; they are decided once per release.

To use them for a release: copy them into `release-evidence/<release>/records/`,
set `release`, and fill each record only when the named person has signed:
`approver`, `date`, `reference`, `outcome`, and the signed document under
`documents/` with its SHA-256 (format in
[`release-evidence/README.md`](../../../../release-evidence/README.md)). Do not
commit filled records with the code. The full sequence is in
[`docs/pilot/launch-gh.md`](../../../../docs/pilot/launch-gh.md).
