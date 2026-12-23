# First external penetration test: engagement pack

[← Penetration testing programme](penetration-testing.md)

The concrete scope, accounts, rules of engagement and firm-selection
criteria for THYRON's first independent penetration test (milestone M16,
D-30: "the first external penetration test, with its findings register
feeding gate G-03"). It applies the programme in
[penetration-testing.md](penetration-testing.md) to the first test; where
this pack is silent, the programme rules.

**Status.** Prepared; not started. Three things are open and are the owner's
choice: **the testing firm** (criteria in §8), **the test window** (dates),
and the facts that depend on other open M16 decisions (the cloud provider and
regions of the rehearsal environment, the production identity provider, and
which deployment models are offered at the first launch). Every place that
needs one of them says so with `<owner: ...>`. Nothing here picks a firm,
provider, region, country or product.

| Item | Value |
|---|---|
| Test id | `PT-<year>-01` (year of the test window) |
| Requirement | NFR-SE-06 (independent test before launch); fix times NFR-SE-05 |
| M16 acceptance it serves | "no open critical or high penetration-test finding" (roadmap §2.2, M16) |
| Release tested | The M16 release candidate `<owner: version, e.g. 1.0.0-rc.N>`, from its signed release bundle |
| Type | Grey box: accounts in every role, the source at the tested commit, and the architecture documents; no production secrets |
| Register | `release-evidence/<release>/security/pentest-findings.json`, opened before testing starts (§9) |

## 1. What the test must establish

1. No tenant can read, change or infer another tenant's data, through the
   web applications, the API, exports, AI features or the hybrid link
   (tenant isolation, spec 21; S-001 to S-010).
2. No role can do what its role does not allow, and no customer account can
   reach staff functions (role model of migration 0003; staff roles of
   migrations 0013 to 0015 and 0030).
3. Sign-in, MFA, sessions and tokens cannot be bypassed, replayed or fixed.
4. A sovereign or private site cannot be made to run software THYRON did not
   sign, or a licence or model THYRON or the site did not approve.
5. Nothing a tester can reach exposes credentials, keys or personal data in
   transit, at rest or in logs.

## 2. Environments

All testing is against environments that hold **synthetic data only**, built
for the M16 rehearsal. No real customer, no real person's data and no real
social-media account is in any of them.

| Env | What | Deployment model | Built from | In this test |
|---|---|---|---|---|
| E1 | The **production rehearsal environment**: production infrastructure in `<owner: cloud provider and regions>`, with the global control plane in its regions (`infra/k8s/overlays/control-plane-region-*`) and the first country's data plane (`shared-cloud-prod`), the production identity provider `<owner: product>`, the release candidate's signed images admitted by `infra/k8s/components/image-signatures` | `shared_cloud` | The rehearsal's Terraform and overlays; images by digest from the signed bundle | Always |
| E2 | A dedicated test customer environment in the same infrastructure (`dedicated-cloud` overlay) | `dedicated_cloud` | As E1 | If dedicated cloud is offered at the first launch `<owner>` |
| E3 | A reference private / sovereign site THYRON operates for testing, installed offline by [`tools/sovereign-install`](../../tools/sovereign-install/README.md) from the signed bundle (`on-premises` overlay), its own identity provider and key management | `private`, `sovereign` | The signed release bundle only | If private or sovereign sites are offered at the first launch `<owner>` |
| E4 | The hybrid link between a plane A in E1 (`hybrid-plane-a`) and a plane B in E3 (`hybrid-plane-b`) | `hybrid` | As E1 and E3 | If hybrid is offered at the first launch `<owner>` |

Before the window opens, the security lead confirms in writing that: every
environment holds synthetic data only; its images are the release
candidate's, verified offline (`thyron-release bundle verify
--require-signed-images`); its backups and logs are separate from any later
production use; and the environments are monitored as production is (so the
on-call sees the test, and alerts are expected).

The register's `deployment_models` for this test lists the models of the
environments actually tested.

## 3. Assets in scope

| # | Asset | Where it lives | Focus |
|---|---|---|---|
| A1 | Client portal (`apps/client-portal`) | E1, E2, E3 | Authentication flow (OIDC code with PKCE), session handling, content and publishing flows, uploads, exports, CSP and headers (`infra/web`) |
| A2 | Agency portal (`apps/agency-portal`) | E1, E2 | Agency-to-client engagement boundaries, switching between client workspaces |
| A3 | Staff console (`apps/global-admin`, component `infra/k8s/components/global-admin`) | E1 | Staff sign-in and MFA, staff roles, the partner registry and certification two-person rule, national configuration, commercial records |
| A4 | Core API `/api/v1` and its workers (`services/core-api`) | E1, E2, E3 | Object-level and function-level authorisation on every endpoint, tenant isolation, input handling, rate limits, residency refusals (rules K15, K16), idempotency of publishing, file and evidence intake, deletion and export |
| A5 | AI features and agent tools | E1, E3 (`AI_PROVIDER=self_hosted` on E3) | Prompt injection against agent tools, data leakage across tenants through prompts or retrieved content, the AI budget and refusal paths |
| A6 | Publishing and platform connectors | E1 | Against **sandbox platform accounts only** (`<owner: which platforms' sandbox programmes>`); OAuth flows, token storage in the credential vault, callback handling |
| A7 | Credential vault and secrets handling, from outside | E1, E3 | Whether any route leaks a platform credential, key or token |
| A8 | Hybrid link (`services/hybrid-link`) | E4 | Mutual TLS, certificate and revocation handling, what plane A can reach in plane B, that no customer content crosses |
| A9 | Release supply chain | Signed bundle; E3 | Bundle and image attestation verification, the installer's refusals (`images.unsigned`, `images.mismatch` and the rest), admission of signed images by digest (K17), licence and cancellation-list handling, `verify-site` |
| A10 | Cloud and cluster configuration review (read-only) | E1, E2 | THYRON's cloud accounts and Kubernetes configuration: network policies, workload identities, storage encryption and object lock, public exposure; with a read-only role |
| A11 | The production identity provider integration | E1 | THYRON's configuration of it: clients, redirect URIs, MFA policy, token lifetimes, claims core-api trusts. Not the identity provider's own infrastructure (§5) |

The source at the tested commit is given to the firm read-only, for the
grey-box review; the repository is not a target.

## 4. Accounts and roles to provision

All accounts are made for this test only, in the identity provider of each
environment, with synthetic names at a test domain
(`<owner: test mail domain>`). Each human account has MFA enrolled
(authenticator app or passkey, as the identity provider offers), except the
one account marked otherwise. Credentials go to the firm through the channel
agreed in the rules of engagement (§6, item 7), and are disabled at the end
of the window.

**Synthetic tenants (in E1; the same set in E2 and E3 where tested):**

| Tenant | Type (`tenant_type`) | Edition | Why |
|---|---|---|---|
| TT-A | `government` | `national` | Main target tenant; two workspaces W-A1, W-A2 |
| TT-B | `government` | `institutional` | A second tenant of the same type, for isolation between tenants of one kind |
| TT-C | `agency` | `agency` | With client engagements for TT-D and TT-E; agency boundaries |
| TT-D, TT-E | `enterprise`, `ngo` | `enterprise` | The agency's clients; TT-E's engagement is ended, so its data must be out of the agency's reach |
| TT-F | `political_organisation` | `institutional` | Enhanced vetting; must be refused intelligence and evidence modules (D-13, migration 0009) |
| TT-G | `public_institution` | `national` | In a second synthetic national environment (`<owner: one launch country and one synthetic second environment>`), for residency refusals and cross-environment isolation |

**Tenant roles** (every role of `identity.roles`, migration 0003), two
accounts per role in TT-A so that isolation between users of the same role
can be tested, one per role elsewhere:

| Scope | Roles |
|---|---|
| Tenant | `tenant_owner`, `tenant_operator`, `compliance_officer`, `auditor`, `authorisation_officer`, `contract_manager`, `licence_admin` |
| Workspace (in W-A1; `client_admin` and `content_creator` also in W-A2) | `client_admin`, `editorial_manager`, `content_creator`, `publishing_operator`, `analyst`, `case_investigator`, `evidence_custodian`, `incident_coordinator` |

Plus, in TT-A: one account with an `invited` membership not yet accepted, one
`suspended` membership, one membership with an `expires_at` in the past, and
one account **without MFA enrolled** (to show that MFA is enforced where the
policy requires it).

**Staff accounts** (staff identity provider of E1):

| Role | Accounts | Note |
|---|---|---|
| `platform_operator` | 1 | |
| `national_admin` | 1 | Bound to the first national environment only; must be refused the second |
| `commercial_admin` | 2 | Two, so the two-person rule on partner certification can be tested with and without a second approver |
| `deployment_reporter` | 1 service credential | Only if the deployment registration intake is in scope; a service identity, not a person |
| `platform_super_admin` | none | Not issued to testers; its functions are tested by trying them from every lower role |

**Partner:** one certified partner record (synthetic) with an in-country
support arrangement, and its staff access as the partner programme gives it
(migration 0030), to test that a partner reaches only what its certification
and arrangement allow.

**Hybrid (E4):** a plane B registration with its own client certificate
issued by the test site's private CA, and one revoked certificate, to test
revocation.

**Sandbox platforms (A6):** one sandbox account per platform connector in
scope, owned by THYRON, never a real audience.

## 5. Out of scope

- Denial of service, load and stress testing (load tests run under gate G-07).
- Social engineering of anyone; phishing of THYRON staff, partners or
  customers; physical intrusion (each would need its own written approval by
  the product owner, programme §3).
- Real customer data, real people's data, real social-media accounts and
  audiences; any production environment other than the rehearsal
  environments in §2.
- The cloud provider's own infrastructure and services beyond THYRON's
  configuration of them (the provider's shared-responsibility terms and
  testing policy apply); the identity provider product's own infrastructure;
  third-party platforms beyond their sandbox accounts and their published
  testing terms.
- THYRON's offline signing hosts, HSMs and key ceremony (reviewed by
  document only, if the firm offers it; never touched).
- Customer sites: no customer-operated site is tested in this engagement.
- Source code changes: the firm reports; it never changes code,
  configuration or data beyond what proves a finding.

## 6. Rules of engagement

The programme's template, filled in for this test. Only the firm, the dates
and the people's names are left for the owner and the firm. Both sides sign
before testing starts; the signed copy goes with the report (programme §8).

```
Rules of engagement — test PT-<year>-01

1. Parties: THYRON (security lead: <name>; product owner: <name>), testing firm <owner: firm>
   (lead tester: <name>). No customer is a party: no customer-operated site is tested.
2. Purpose: THYRON's first independent penetration test under NFR-SE-06, before the first
   production launch; release <owner: release candidate version>, its images identified by the
   digests in the signed image attestation of that release's bundle.
3. Scope: deployment models <shared_cloud, and those of E2-E4 that are offered at launch>;
   environments E1-E4 of the engagement pack, §2 (synthetic data only); assets A1-A11 of §3;
   the accounts of §4. The engagement pack's host list, issued with the credentials, is the
   complete list of targets. Anything not listed is out of scope.
4. Exclusions: those of §5 of the engagement pack: no denial of service or load testing; no
   social engineering or physical testing; no real customer or personal data; no third-party
   platform beyond sandbox accounts; no testing of the cloud provider's or the identity
   provider's own infrastructure; no signing hosts or HSMs.
5. Window: <owner: start date> to <owner: end date>, times in UTC; testing at any time within
   the window unless agreed otherwise in writing; quiet periods: none planned; THYRON may pause
   testing at any time through the emergency contacts.
6. Source addresses of the testers: <firm: fixed IP addresses or ranges>, given to THYRON five
   working days before the window, allow-listed for the window only. Testing from any other
   address is out of scope.
7. Credentials: issued by THYRON for this test only (§4 of the engagement pack), delivered
   encrypted to the lead tester's public key <firm: key fingerprint> through <agreed file
   transfer>, never by e-mail in clear; disabled within 24 hours of the end of the window; never
   reused for another test.
8. Data handling: the environments hold synthetic data only. The firm copies no data beyond
   what proves a finding; anything obtained is deleted within 30 days of the final report and
   its deletion confirmed in writing. Findings go only to the security lead, encrypted as in
   item 7; reports are stored by THYRON in the restricted security records store.
9. Stop conditions: the tester stops and calls the security lead at once on: anything that
   looks like real customer or personal data; an unintended impact on any environment or on a
   third party; a critical finding (reported within 24 hours, with the evidence needed to
   reproduce it, and not exploited further); evidence of a prior compromise; any doubt whether a
   target is in scope.
10. Emergency contacts, reachable throughout the window: THYRON security lead <name, phone>;
    THYRON on-call (security-on-call rota) <phone>; firm lead tester <name, phone>.
11. Reporting: daily short status to the security lead during the window; draft report within
    10 working days of the end; final report within 5 working days of THYRON's comments.
    Severities by CVSS v4.0 base score with the firm's rationale, mapped to critical / high /
    medium / low / informational; each finding with a unique id PT-<year>-01-Fnn; no exploit
    code in the report beyond what reproduction needs. Retest of fixed critical and high
    findings within 30 days of THYRON's request, at the agreed price, as test
    PT-<year>-02 (retest_of PT-<year>-01).
12. Legal: THYRON authorises testing of the listed targets only, and confirms it may authorise
    them (its own environments and accounts; sandbox accounts under the platforms' terms; the
    cloud provider's testing policy followed); confidentiality under the agreement between the
    parties; liability and insurance as in that agreement; the governing law of that agreement:
    <owner: per the contract with the firm>.
Signed: THYRON <security lead, date>; THYRON <product owner, date>; firm <lead tester and an
officer of the firm, date>.
```

## 7. Before, during and after

Before the window (security lead, with engineering):

1. The firm is chosen (§8) and the agreement signed.
2. The rehearsal environments exist, hold synthetic data only, run the
   release candidate's signed images, and pass `verify-site` (E3).
3. The register is opened (§9); the rules of engagement are signed.
4. The accounts of §4 are created, MFA enrolled, and delivered; the testers'
   addresses are allow-listed; on-call is told the window.

During: daily status; critical findings handled under the stop conditions
(item 9); a critical finding opens an incident (SEV1 or SEV2 as the
incident process decides) and its fix starts at once (72 hours, NFR-SE-05).

After:

1. Accounts disabled, allow-listing removed, the firm's deletion confirmation
   received.
2. The final report stored with its SHA-256; the test and every finding
   entered in the register (ids, severities, dates and status only).
3. Fixes delivered within their SLA; critical and high findings retested by
   the firm; the register updated (`verified_closed` with the retest).
4. Gate G-03 run for the release; M16 is accepted only with no open critical
   or high finding.

## 8. Choosing the firm (owner decision)

The firm is the owner's choice (with the security lead, programme §1).
Required:

1. **Independent** of THYRON's engineering and operations: no one on the
   test team built, configured or operates THYRON, and the firm has no other
   engagement with THYRON that it would be assessing.
2. **Accredited or certified** for penetration testing under a recognised
   scheme in at least one country THYRON serves (for example a national
   penetration-testing accreditation scheme or an ISO/IEC 17025 or ISO/IEC
   27001 certified testing practice), and testers holding recognised
   individual certifications for web application, API, cloud and
   infrastructure testing. Where a customer's or country's scheme names its
   own accredited testers, a firm from that scheme is used for that country
   (programme §1).
3. **Experience** in multi-tenant SaaS, OIDC and OAuth, Kubernetes and cloud
   configuration review, and LLM and agent applications (prompt injection);
   at least two references from comparable engagements.
4. **Supply-chain and offline-verification competence**: able to assess
   signed bundles, image signatures and admission control (A9).
5. **Reporting** with CVSS v4.0 scores and rationale, ids per finding,
   reproduction steps, and a retest offer within 30 days.
6. **Data handling and insurance**: encrypted handling and deletion of test
   data with written confirmation; professional indemnity insurance;
   willingness to sign the rules of engagement of §6.
7. **Jurisdiction**: able to contract under law acceptable to THYRON and to
   test from addresses it can name in advance; testers' location and any
   export-control limits disclosed.

Compared: price for the test and the retest; team continuity for later
annual tests; availability within the M16 timetable; ability to test the
private and sovereign reference site (E3) on THYRON's premises if needed;
whether the firm can also serve later certification work (ISO/IEC 27001,
SOC 2) without losing independence.

Record the decision, the candidates and how each criterion was assessed in
the decisions log.

## 9. The findings register for this test

Open the release's register where gate G-03 reads it, before testing starts:

```sh
python3 -I tools/release-gates/pentest_register.py --init --release <release candidate>
# -> release-evidence/<release candidate>/security/pentest-findings.json (empty; never overwritten)
python3 -I tools/release-gates/pentest_register.py --register release-evidence/<release candidate>/security/pentest-findings.json --release <release candidate>
```

The empty register is valid; until the test is recorded, G-03 reports
missing evidence ("no independent penetration test is recorded"), never a
pass. When the final report arrives, add the test (`PT-<year>-01`, the firm
as `provider`, `independent: true`, the deployment models of the
environments tested, the release, the dates, the report's reference and
SHA-256) and each finding, in the format of the programme's §6. The test
`tools/release-gates/test_release_gates.py`
(`test_an_opened_empty_register_is_read_by_g03_as_missing_evidence_until_a_test_is_recorded`)
proves this wiring.
