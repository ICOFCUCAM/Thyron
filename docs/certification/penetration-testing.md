# External penetration testing programme

[← Certification](README.md)

How THYRON is tested by independent penetration testers, how often, what is
in scope for each deployment model, how findings are fixed and retested, and
how long the evidence is kept. For the security lead, the engineering lead,
the testing firm and assessors. Requirement: NFR-SE-06 (independent testing
before launch, at least once a year, and after each major release); fix
times: NFR-SE-05. Spec 08 §1 lists penetration testing as a mandatory
control.

**Status.** The programme, the findings register format and the release gate
are built (M15). **No external test has been run yet**, no testing firm has
been chosen, and the register for any release is empty. Gate G-03 therefore
reports missing evidence for every release until a real, independent test is
recorded. The first test is prepared (M16) in the
[engagement pack](penetration-test-1-engagement.md): scope, environments,
accounts, rules of engagement and the criteria for choosing the firm.

## 1. Who does what

| Role | Responsibility |
|---|---|
| Security lead | Owns the programme; commissions each test; agrees the rules of engagement; keeps the reports and the register; triages and assigns findings; may accept the risk of high, medium and low findings (§6) |
| Product owner | Approves the testing budget and firm; the only person who may accept the risk of a critical finding |
| Engineering lead | Fixes findings within their SLA; names the release a fix ships in |
| Testing firm | Independent of THYRON engineering (no one who built or operates the tested system); tests, reports, and retests fixes |
| Customer (customer-operated sites) | Authorises any test of its site in writing, provides the test window and contacts, and owns findings in what it operates (§3) |

The firm is chosen by the security lead and the product owner. A firm the
customer's scheme requires (for example an assessor accredited under a
national scheme, see the country mappings in this folder) is used where a
scheme applies.

## 2. Cadence

| Trigger | Test | Notes |
|---|---|---|
| Before the first production launch | Full test of every deployment model offered at launch | NFR-SE-06 "before M12" |
| At least every 12 months | Full test | The gate refuses a release when the latest test ended more than 365 days ago |
| Each major release (`N.0.0`) | Test of that major version, normally its release candidate | The gate refuses `N.0.0` without a test recorded for `N.x` |
| A significant change between major releases | Focused test of the change | New edition or deployment model, new authentication flow, new external interface, new cryptographic design. The security lead decides; record the decision |
| A remediated critical or high finding | Retest of that finding | Within 30 days of the fix (§5) |

## 3. Scope by deployment model

Deployment models are those of spec 10 §1. Every test names the models it
covers (`deployment_models` in the register) and the release it tested.

| Model | In scope for THYRON's test | Outside THYRON's test (owner) |
|---|---|---|
| Shared cloud | Public web applications and APIs; authentication, sessions, MFA, passkeys; tenant isolation from a tenant's account (two test tenants, never real customers); authorisation of every role; publishing and connector flows against sandbox platform accounts; AI features including prompt injection against the agent tools; file upload, evidence intake and export; the account control plane and credential vault from outside; cloud configuration review of THYRON's accounts (read-only) | The cloud provider's own infrastructure (its shared-responsibility terms); third-party platforms (only sandbox accounts; their terms decide what may be tested) |
| Dedicated cloud | As shared cloud, against one test customer environment; plus network isolation between that environment and others | As shared cloud |
| Private (customer-operated) | THYRON's software and supply chain as installed by [`tools/sovereign-install`](../../tools/sovereign-install/README.md) on a reference site THYRON operates for testing: the installed workloads, the release bundle verification, image signature admission ([`infra/k8s/components/image-signatures`](../../infra/k8s/components/image-signatures/README.md)), licence and cancellation-list handling, the installer's refusals | The customer's data centre, network, identity provider, key management and staff: tested by the customer under its own programme. A test of a customer's live site only with the customer's written authorisation (§4) |
| Hybrid | Both planes as above, and the link between them: [`services/hybrid-link`](../../services/hybrid-link) mutual TLS, certificate and revocation handling, what the cloud plane can reach in the private plane | As each plane |
| Sovereign | As private, with the sovereignty properties: no standing vendor access, customer-held keys, offline operation, the `verify-site` report (spec 10 §6) | As private; the country's scheme may require its own accredited tester |

Always out of scope: denial-of-service and load testing against production
(load tests run under gate G-07 on test environments); social engineering of
customers; physical intrusion; real customer data. A test of THYRON staff
(phishing, physical) needs a separate written approval by the product owner.

## 4. Rules of engagement template

Copy for each test; both sides sign before testing starts. Keep it with the
report (§7).

```
Rules of engagement — test PT-YYYY-NN

1. Parties: THYRON (security lead: <name>), testing firm <firm> (lead tester: <name>),
   customer <name, only for a customer-operated site>.
2. Purpose: independent penetration test under NFR-SE-06; release <version>.
3. Scope: deployment models <...>; targets <hosts, applications, APIs, repositories,
   bundle and images by digest>; test accounts and tenants <...>. Anything not listed is out of scope.
4. Exclusions: production denial of service; real customer data; social engineering and
   physical testing (unless separately approved); third-party platforms beyond sandbox accounts.
5. Window: <start> to <end>, times in UTC; quiet periods <...>.
6. Source IP addresses or ranges of the testers: <...>.
7. Credentials: issued by THYRON for this test only, revoked at the end; never reused.
8. Data handling: no copying of data beyond what proves a finding; anything obtained is
   deleted at the end and its deletion confirmed in writing; findings are reported only to the
   security lead, by an encrypted channel agreed here: <...>.
9. Stop conditions: the tester stops and calls the security lead at once on: access to real
   customer data, an unintended service impact, discovery of a critical finding, or evidence
   of a prior compromise.
10. Emergency contacts (both sides, reachable in the window): <names, phone>.
11. Reporting: draft report within <n> days of the end; severities by CVSS v4.0 base score
    and the firm's rationale, mapped to critical / high / medium / low / informational;
    each finding with a unique id PT-YYYY-NN-Fnn; retest of fixes on request within the SLA.
12. Legal: authorisation to test the listed targets; confidentiality; liability; the law
    that governs this agreement: <...>.
Signed: THYRON <name, role, date>; firm <name, date>; customer <name, role, date, if any>.
```

## 5. Severity and SLAs

The firm proposes a severity for each finding (CVSS v4.0 base score with a
rationale); the security lead may raise it, and may lower it only with a
written reason recorded in the register's tracking ticket.

| Severity | Remediation due (from the report date) | Blocks a release when past due | Risk acceptance by |
|---|---|---|---|
| Critical | 72 hours (3 days) | Yes | Product owner |
| High | 14 days | Yes | Security lead or product owner |
| Medium | 60 days | No (reported) | Security lead |
| Low | 180 days | No (reported) | Security lead |
| Informational | none | No | Security lead |

The critical, high and medium periods are those of NFR-SE-05. A fix counts
from when it is in production (shared and dedicated cloud) or in a published
release bundle (customer-operated sites; the customer then applies it).

**Retest.** A remediated critical or high finding must be retested by the
independent firm within 30 days of the fix; only then is it
`verified_closed`. A finding fixed in time but not retested within 30 days
blocks again. A fix delivered after its due date is past SLA until the
retest closes it.

**Risk acceptance.** Where a finding cannot be fixed in time, the person in
the table above may accept the risk in writing, naming the compensating
control, for at most 180 days; it is then decided again. An expired
acceptance is treated as if there had been none.

## 6. The findings register

Format `thyron.pentest-findings/1`, kept by the security lead and copied for
each release to `release-evidence/<release>/security/pentest-findings.json`.
Template:
[`tools/release-gates/templates/pentest-findings.template.json`](../../tools/release-gates/templates/pentest-findings.template.json).
The register holds ids, severities, dates and status **only**: no exploit
detail, host names, credentials or proof-of-concept code. The reports are
referenced by number and SHA-256.

| Field | Rule |
|---|---|
| `tests[].id` | `PT-YYYY-NN`, unique |
| `tests[].provider`, `independent` | The firm; `independent` must be `true` (a test by THYRON staff is not recorded here) |
| `tests[].deployment_models` | One or more of `shared_cloud`, `dedicated_cloud`, `private`, `hybrid`, `sovereign` |
| `tests[].release` | The semantic version tested |
| `tests[].started_at`, `ended_at` | Dates; not in the future |
| `tests[].report` | `{reference, sha256}` of the final report |
| `tests[].retest_of` | The test this one retests, if any |
| `findings[].id` | `<test id>-Fnn`, unique |
| `findings[].severity` | `critical`, `high`, `medium`, `low`, `informational` |
| `findings[].reported_at` | The date the firm reported it (the SLA counts from here) |
| `findings[].status` | `open`, `remediated` (with `remediated_at`), `verified_closed` (with `remediated_at` and `retest {test, verified_at, outcome: fixed}`), `risk_accepted` (with `risk_acceptance {approved_by {name, role}, approved_at, expires_at, reference}`) |

Open a release's empty register where gate G-03 reads it (never overwrites one):

```sh
python3 -I tools/release-gates/pentest_register.py --init --release <release>
```

Check a register:

```sh
python3 -I tools/release-gates/pentest_register.py --register release-evidence/<release>/security/pentest-findings.json --release <release>
```

It lists each finding's state (`open` within SLA, `past_sla`,
`awaiting_retest`, `retest_overdue`, `risk_accepted`, `resolved`) and exits 1
when a release is blocked. Its tests are in
[`tools/release-gates/test_release_gates.py`](../../tools/release-gates/test_release_gates.py).

## 7. The release gate

Gate G-03 (security assessment) requires, in addition to the signed
`security-assessment` record, the findings register
(`findings_registers.external-penetration-tests` in
[`gates.json`](../../tools/release-gates/gates.json)). The gate:

- **fails** while a critical or high finding is open past its SLA, remediated
  late and not yet retested, past its retest window, or under an expired risk
  acceptance;
- reports **missing evidence** when there is no register, the register is
  invalid, no independent test ended in the last 365 days, or a major release
  has no test of its major version;
- otherwise passes, and records the register's SHA-256 in the readiness report.

## 8. Evidence retention

| Item | Kept by | Kept for |
|---|---|---|
| Final reports, rules of engagement, authorisations | Security lead, in the restricted security records store (encrypted; access by the security lead, the product owner and assessors under confidentiality) | 7 years after the test, or longer where a contract or certification scheme requires; reports for a customer-operated site also go to that customer |
| Findings register | Security lead; a copy in each release's evidence folder | For the life of the product, and at least 7 years after the last release it covers |
| Retest evidence (the firm's retest letters) | Security lead | As the reports |
| Test credentials and any data obtained | Destroyed at the end of the test; written confirmation kept with the report | — |

The retention periods are THYRON's proposal; counsel confirms them against
each jurisdiction's rules and the chosen certification (see the ISO/IEC
27001 and SOC 2 mappings in this folder).
