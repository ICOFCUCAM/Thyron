# Launch rehearsal: the rehearsal country XT

THYRON is global and has no default country. Before Uganda's staging (the first real launch, [D-32](../spec/17-decisions-log.md)), the whole customer path is rehearsed on the hosted test site ([`infra/test-site`](../../infra/test-site/README.md)) in an invented country, **Rehearsal Republic (XT)**, with one invented customer and its people. Nothing in it names a real country, law, entity or person, and nothing in it becomes a default for anyone.

- What is configured, and why: [section 1](#1-what-is-configured-and-why).
- The checklist, item by item: [section 2](#2-the-checklist).
- What must pass before Uganda's staging, what needs production-sized infrastructure, and what waits for the owner: [section 3](#3-the-gate).
- Results of each run: [`rehearsal-results/`](rehearsal-results/) (written by the runner; no secret in them).

It complements, and does not repeat: the M16 infrastructure harness [`tools/rehearsal`](../../tools/rehearsal/README.md) (health, residency, backup and restore, failover, exit, load against one environment); the [Uganda launch checklist](launch-ug.md) (the real launch's steps), the [production rehearsal of the infrastructure](production-rehearsal-infrastructure.md) (M16: regions, failover, edge, autoscaling), the [onboarding checklist](onboarding-checklist.md) (who does what for a real customer) and the [Uganda pilot plan](pilot-plan-ug.md).

## 1. What is configured, and why

Everything is in one SQL fixture, [`tests/rehearsal/fixtures/xt.sql`](../../tests/rehearsal/fixtures/xt.sql). The test site's core container loads it once per volume, also on a site set up before it existed, and records it in `public.thyron_test_fixtures` ([README](../../infra/test-site/README.md#the-rehearsal-country-xt)). The file itself is idempotent: loaded twice, it changes nothing the second time.

### Why XT

`XT` is in ISO 3166's user-assigned range: it can never be a real country's code. The test site's synthetic country ZZ is unsuitable: migration 0057 treats ZZ, XX and T1 as an unknown country, which would hide exactly the country-dependent behaviour the rehearsal must show. XT has its own environment, rules, invoicing and people, so a rehearsal never touches the fixtures the end-to-end suites use.

### The national environment

| Setting | Value | Why |
|---|---|---|
| Name | Rehearsal Republic national (country "Rehearsal Republic (XT)") | Plainly fictional |
| Languages | `en` (default), `fr`, `ar` | Three packs of different completeness; `ar` is right to left, so every right-to-left screen and PDF is exercised |
| Currency | `XTS` | ISO 4217's code reserved for testing: no real money can be meant |
| Time zone | `Pacific/Chatham` | UTC+12:45 (+13:45 in summer): a quarter-hour offset with daylight saving, whose day starts while it is still the previous day in UTC. Date bugs that whole-hour zones hide show here |
| Regions | data, processing and AI processing all `test-region` | The test site's one region |
| Cross-border transfers | prohibited | So that residency checks have something to refuse |
| Deployment | `xt-rehearsal-1`, shared cloud, `test-region`, the newest released product version | An active environment needs an active deployment in its data region |
| Status | active | Approved like a real environment (pending, then active) |
| Session timeout | 30 minutes; phishing-resistant MFA not required | Passkeys are off (below) |
| Jurisdictions | XT (national); Ashfall Coast and Lantern Highlands (regions); Port Meridian (district) | Invented places |
| Country rules | Seven profiles (data protection, privacy, intelligence law, evidence, platform rules, accessibility, records), approved by "Rehearsal counsel (fictional)" | As a real country's are once counsel signs. The intelligence-law pack permits coordinated-activity detection (behind the customer's ethics review); the evidence pack does not permit forensic web capture |
| Modules | all available in XT | The customer's licence decides what it uses |
| Platforms | all `unverified`, with a note | No real publishing account exists in a rehearsal |
| Public source registry | one feed, *Port Meridian Gazette (fictional)*, at an `.invalid` address; drafted by one super administrator, approved by the other | The registry's two-person rule is exercised; the address can never resolve |

### The M21/M22 switches

The switches of [ADR-0046](../spec/adr/0046-intelligence-depth-and-integrations.md#owner-decisions-still-open) and [ADR-0047](../spec/adr/0047-trust-scale-and-customer-success.md#owner-decisions-still-open) are off by default everywhere ([08 §8.1](../spec/08-security.md), [11](../spec/11-commercial-architecture.md), [20 §15](../spec/20-non-functional-requirements.md), [23 §8.1 and §11](../spec/23-operations.md), [identity README](../identity/README.md)). In XT each was turned on only where it works on the test site; the reason for each is also stored in the environment's configuration (`feature_switch_reasons`).

| Switch | XT | Reason |
|---|---|---|
| `risk_based_sign_in` | **on** | New-device step-up works on the test site. The unusual-country rule needs an edge country header (`SIGN_IN_COUNTRY_HEADER`), which the test site does not have: untested there |
| `customer_managed_keys` | **on** | The test site's core-api can run the in-process key simulator (`THYRON_TEST_KEY_SERVICE=simulator`, refused in production); the whole enable, rotate, revoke and restore cycle is rehearsed on it |
| `training_sandbox` | **on** | Needs no provider; publishes only to the sandbox's simulator |
| `training_academy` | **on** | The English customer course is published; French and Arabic drafts wait for review (owner decision 13) |
| `public_api` | **on** | API keys need no provider |
| `briefing_links` | **on** | Share links need no provider |
| `guest_access` | **on**, behind its approved ethics review | Guests need no provider; the customer still switches it on itself |
| `web_push` | off | Needs VAPID keys on the API and the browsers' push services |
| `passkeys` | off | Needs a configured identity broker and a WebAuthn policy in the realm. On the test site the security centre runs on core-api's *simulated* broker (non-production only), which registers no passkey |
| Coordinated-activity detection | permitted by the XT rules; approved ethics review | The customer still switches it on (intelligence feature settings) |
| Forensic web capture | not permitted | No capture worker or headless browser on the test site |
| Collectors | off on the test site | No egress, no feed. The six observations are seeded by the fixture through the worker's own recording function |
| Machine translation, speech and image text | not configured | Need real providers (ADR-0046 decision "Providers") |
| Real-user page speed | off | Needs a privacy notice first (ADR-0047 decision 7) |

**Ethics review**: reviewers are the compliance officer and the auditor, at least two (ADR-0047 decision 6 is open: this is the rehearsal's own setting). Two reviews are approved, for guest access and coordinated activity, valid one year; forensic web capture and individual watchlists get none.

**Production refusals stay as they are.** core-api refuses the key simulator in production, and now also refuses the simulator's two new settings there (`KEY_SERVICE_SIMULATOR_KEYS`, `KEY_SERVICE_SIMULATOR_STATE_FILE`, both only with `KEY_SERVICE=simulator`); no other refusal was touched.

### Commercial

- **Invoicing**: an XT configuration scoped to the environment, legal entity *THYRON Rehearsal Entity (fictional)*, a fictional "Rehearsal service levy" of 7.5% on every invoice type, numbers `XT-RH-000001` onward, currency XTS only. Recorded by one commercial administrator, approved by the other, naming fictional counsel and accountant (migration 0071's rule). Uganda's own configuration stays a draft until counsel and an accountant confirm it (ADR-0047 decision 14).
- **Service levels**: not touched. They are global placeholders until the owner approves them (ADR-0047 decision 11), so a ticket's timer cannot start in the rehearsal either (SUP-02 is skipped with that reason).
- **Transparency**: publishing quarterly, a site-wide setting the fixture turns on (it publishes nothing until a report is approved). Policy documents (privacy, acceptable use, AI use) in en, fr and ar, written by one super administrator and approved by the other.

### The customer and its people

*Lanternfield Public Information Office (rehearsal)*: a government tenant in XT (national edition), one organisation (ministry), one workspace *Rehearsal operations*, contract `XT-REHEARSAL-MSA-001` (master services, national edition, XTS), a pilot contract `XT-REHEARSAL-PILOT-001`, a 12-month subscription licence, and module entitlements for communications, analytics, governance, incidents, public-source intelligence, threat detection, evidence, media monitoring and integrations. It has a source linked to the registry, an active collection task, a saved search with an alert severity, and six observations in three languages.

The personas ([`tests/rehearsal/personas.json`](../../tests/rehearsal/personas.json)) cover every role the checklist needs: in the customer realm `thyron`, a tenant owner, client admin, analyst, case investigator, evidence custodian, incident coordinator, content creator, editorial manager, publishing operator, contract manager (billing), compliance officer and auditor; in the staff realm `thyron-staff`, two platform super administrators and two commercial administrators. Each keeps a fixed subject (its Keycloak id and THYRON identity), so the fixture's memberships match.

Their sign-in accounts are made by [`tests/rehearsal/personas.py`](../../tests/rehearsal/personas.py) (Keycloak's admin API, standard library only): passwords are generated into a file outside the repository, never printed; the one-time code is set up by the runner at the first sign-in and its secret kept in the same file. The test site's Keycloak imports its realms once, so the script is run after deployment instead of rebuilding the sign-in service.

## 2. The checklist

Each item: its ID, the steps, the expected result, how it is checked (**auto**: [`tests/rehearsal/run.mjs`](../../tests/rehearsal/run.mjs) does it through the real API, signed in as the persona; **manual**: a person does it and records the evidence), and the evidence kept. The runner writes each run's results to `rehearsal-results/<date>.md` and `.json`; a manual item's evidence goes in the same folder or the launch ticket, named after the item ID.

### Configuration

| ID | Steps | Expected | Check | Evidence |
|---|---|---|---|---|
| CFG-01 | As the owner, open the residency page; as the client admin, the onboarding wizard | Data placed in `test-region` under *Rehearsal Republic national*, deployment `xt-rehearsal-1` | auto | Runner result |
| CFG-02 | Read the security centre overview, the academy and key protection | Risk-based sign-in on, passkeys not offered, academy on, key protection switched on | auto | Runner result |
| CFG-03 | As the owner and the contract manager, read entitlements and contracts | The nine modules entitled; the contract active in XTS | auto | Runner result |
| CFG-04 | As a commercial administrator, list the invoicing configurations | XT approved, prefix `XT-RH`, XTS only | auto | Runner result |
| CFG-05 | In the staff console, open the XT environment, its switches with their reasons, rules and jurisdictions | Matches section 1; each switch's reason shown | manual | Screenshot |
| CFG-06 | Start core-api with `NODE_ENV=production` and `KEY_SERVICE=simulator`, or with either simulator setting | Refused at start | manual (and core-api's unit tests) | Test output |
| CFG-07 | In the client portal, switch the language to Arabic, then French | The whole portal right to left in Arabic; dates in Pacific/Chatham | manual | Screenshots |

### Sign-in and identity

| ID | Steps | Expected | Check | Evidence |
|---|---|---|---|---|
| SIG-01 | Each of the 16 personas signs in: password, then one-time code (set up at the first sign-in) | Every token proves a second factor (`amr` has `otp`) | auto | Runner result |
| SIG-02 | The analyst calls a staff route and the billing route | Refused (staff token required; role required) | auto | Runner result |
| SIG-03 | Read the security centre's passkey option | Not offered in XT, with the reason in section 1 | auto | Runner result |
| SIG-04 | The analyst signs in from a new device | The sign-in is recorded with the `new_device` risk, satisfied at once by the fresh second factor | auto | Runner result |
| SIG-05 | The analyst revokes one of their sessions in the security centre | That session is refused at once (`auth.session_revoked`); the other session and a new sign-in work | auto | Runner result |
| SIG-06 | A sign-in that needs a step-up and is not fresh (a risky session whose second factor is older than 15 minutes) | Refused with `auth.mfa_required` until the person signs in again | manual; covered by `database/tests/47_trust_centre_sign_in.sql` and core-api's `trust-centre` integration test (a fresh sign-in always satisfies it, so a run cannot produce one through the providers) | Test output |
| SIG-07 | The analyst changes their password in Keycloak's account page; the owner resets a persona's one-time code (`personas.py --reset-otp`) | New password works; the old one is refused; a new authenticator is set up at the next sign-in | manual | Notes |
| SIG-08 | Unusual-country step-up | Not rehearsable on the test site (no edge country header) | manual, in staging | Staging evidence |

### The customer's first day

| ID | Steps | Expected | Check | Evidence |
|---|---|---|---|---|
| DAY-01 | The client admin opens the onboarding wizard | Its steps and their state | auto | Runner result |
| DAY-02 | The client admin invites a new analyst, sees the invitation, revokes it | Listed, then revoked | auto | Runner result |
| DAY-03 | The analyst creates a first alert rule (saved search with a severity) | Saved | auto | Runner result |
| DAY-04 | Walk the wizard in the client portal as a new customer would, in French | Every step reachable and understandable | manual | Screenshots |

### Intelligence

| ID | Steps | Expected | Check | Evidence |
|---|---|---|---|---|
| INT-01 | List the sources | The Port Meridian Gazette source, linked to the registry | auto | Runner result |
| INT-02 | List the collection task's observations | Six, in en, fr and ar | auto | Runner result |
| INT-03 | Search "reservoir", then the Arabic word for it | Results in both | auto | Runner result |
| INT-04 | Open the alerts and an alert's "why" | Alerts raised by the enrichment worker for the seeded observations, each explained (rule, match, source) | auto | Runner result |
| INT-05 | Acknowledge an alert with a note | Acknowledged | auto | Runner result |
| INT-06 | The coordinator declares an incident and logs an action | The timeline shows the declaration and the action | auto | Runner result |
| INT-07 | The investigator opens a case and gives the custodian access; the custodian uploads and registers evidence | Registered with the server's own hash | auto | Runner result |
| INT-08 | The custodian records an analysis with the observed hash, then a wrong hash | Chain starts with the registration and its hashes link; the wrong hash is refused (`evidence.integrity_failure`) | auto | Runner result |
| INT-09 | The custodian produces a court export | The package is produced (its size and hash recorded) | auto | Runner result; package kept by the custodian |
| INT-10 | The new alert rule of DAY-03 raises an alert | Needs newly collected observations: collectors are off on the test site | manual, in staging | Staging evidence |

### Content

| ID | Steps | Expected | Check | Evidence |
|---|---|---|---|---|
| CON-01 | The content creator writes a French draft | Saved as a draft | auto | Runner result |
| CON-02 | The creator and the editorial manager change the draft at the same time (Yjs updates), then the creator saves a version | Both changes in the draft; both present | auto | Runner result |
| CON-03 | The creator asks for review and tries to approve; the editorial manager approves the exact version (and, once, a wrong hash) | The author's approval and the wrong hash are refused; the exact version is approved | auto | Runner result |
| CON-04 | Publish to the simulator: in the training sandbox, simulate a publication; try it outside the sandbox | Simulated, never published; refused outside the sandbox | auto | Runner result |
| CON-05 | The creator opens a correction of the approved text | Reopened from `approved`, with its public notice | auto | Runner result |
| CON-06 | Co-edit in two browsers in the client portal (cursor presence, comments, suggestions) | Both people see each other's changes live | manual | Screen recording |
| CON-07 | Publish to a real platform account | Not rehearsable: no real account (all platforms `unverified`) | manual, in staging | Staging evidence |

### AI on the synthetic model

| ID | Steps | Expected | Check | Evidence |
|---|---|---|---|---|
| AI-01 | With `THYRON_TEST_AI_PROVIDER=synthetic`, the analyst asks for an observation summary and reviews it | Runs on `self_hosted/synthetic` in `test-region`, usage recorded, reviewed by a person | auto | Runner result |
| AI-02 | Read the output's citations | The synthetic model cites nothing (it does not read for meaning): skipped with that reason; its themes reference the observations given | auto (skip on the synthetic model); manual with a real model | Runner result |
| AI-03 | The client admin sets a monthly token budget | Listed | auto | Runner result |
| AI-04 | Exceed a hard budget | The next task is refused | manual | Screenshot |

### Trust

| ID | Steps | Expected | Check | Evidence |
|---|---|---|---|---|
| TRU-01 | The owner opens the security centre | Sign-ins and devices of the organisation | auto | Runner result |
| TRU-02 | The compliance officer downloads a CSV report and the Arabic printable page | Both produced; the page right to left | auto | Runner result |
| TRU-03 | The compliance officer exports the audit chain and runs [`tools/audit-chain-verifier`](../../tools/audit-chain-verifier/README.md) on it | The server's verification answers and the offline verifier says intact; the last hash is kept | auto | Runner result (last hash) |
| TRU-04 | Read the ethics reviews; the owner requests one and tries to decide it; withdraw it | XT's settings in force; two approved reviews; the requester cannot decide (`ethics.not_reviewer`) | auto | Runner result |
| TRU-05 | Read the policies and the transparency reports page | Policies in en, fr and ar | auto | Runner result |
| TRU-06 | The customer switches guest access on, citing its approved review; then tries forensic web capture | Guest access on; capture refused (not permitted in XT) | manual | Screenshots |

### Keys (on the simulator)

Start the test site with `THYRON_TEST_KEY_SERVICE=simulator` (key `xt-rehearsal-kek` by default).

| ID | Steps | Expected | Check | Evidence |
|---|---|---|---|---|
| KEY-01 | The owner asks to enable the customer key; tries to approve it; the compliance officer approves | The requester's approval refused (`keys.same_person`); enabled | auto | Runner result |
| KEY-02 | Store evidence under the key; rotate (two people) | Rotated; the court package still readable | auto | Runner result |
| KEY-03 | Revoke: a wrong typed key name, then the right one | The wrong name refused (`keys.confirmation_mismatch`); revoked; the protected package unreadable (`keys.revoked`) while the evidence records stay readable | auto | Runner result |
| KEY-04 | Restore (the simulator plays the customer's backup) | Readable again | auto | Runner result |
| KEY-05 | The same cycle on a real key service (Vault Transit) | Same results | manual, in staging (ADR-0047 decision 1) | Staging evidence |

### Commercial

| ID | Steps | Expected | Check | Evidence |
|---|---|---|---|---|
| COM-01 | A commercial administrator records the pilot under the pilot contract, adds a criterion and measures it; the customer reads the report | Measured as met; the customer's pilot report available | auto | Runner result |
| COM-02 | The contract manager opens the business review and its PDF | Produced | auto | Runner result |
| COM-03 | Issue an XTS invoice under the approved configuration | Number `XT-RH-…`, levy 7.5%, entity and wording from the configuration | auto | Runner result |
| COM-04 | The contract manager's billing view, the invoice PDF and the statement | Listed and produced | auto | Runner result |
| COM-05 | Issue an XT invoice in USD | Refused (`billing.currency_not_configured`) | auto | Runner result |
| COM-06 | Issue an invoice for a customer whose country has no approved configuration | Refused (`billing.country_config_required`). The test site has no such customer: skipped, checked by `database/tests/56_sandbox_academy_invoicing.sql` | auto with `--unconfigured-contract`; database test | Runner result or test output |

### Support and status

| ID | Steps | Expected | Check | Evidence |
|---|---|---|---|---|
| SUP-01 | The client admin opens a ticket; staff answer it | The first response recorded | auto | Runner result |
| SUP-02 | The ticket's service-level timer | Starts only from approved service levels: skipped while they are placeholders (ADR-0047 decision 11) | auto (skip) | Runner result |
| SUP-03 | A super administrator opens a status incident; the other publishes it; it is resolved | Published and resolved; with `THYRON_TEST_STATUS_PAGE_URL` set, the public feed lists it | auto | Runner result |
| SUP-04 | Open the status page app on the feed | The incident shown in en, fr and ar | manual (the test site does not host the status app) | Screenshot |

### Training

| ID | Steps | Expected | Check | Evidence |
|---|---|---|---|---|
| TRN-01 | The owner resets the training sandbox (Arabic) | A new generation of example data in the sandbox's language and time zone | auto | Runner result |
| TRN-02 | The analyst completes the English course, passes its quiz, and the certificate is checked by its code without signing in | Passed; the certificate verifies (the code itself is not written to the results) | auto | Runner result |

### Operations

| ID | Steps | Expected | Check | Evidence |
|---|---|---|---|---|
| OPS-01 | Run the [synthetic journeys](../../tests/e2e/synthetic/journeys.mjs) against the test site as the analyst | All six read-only journeys pass | auto (keycloak sign-in) | Runner result |
| OPS-02 | Seed and run the national load test with [`profiles/xt-rehearsal.json`](../../tests/load/national/profiles/xt-rehearsal.json) (a stated reduced volume, about a tenth of the local reduced run) and check it with `gate.py --rehearsal` | The gate does not pass: a reduced run can never pass G2 (it is not at the projected volume of a real environment). Every other finding is read | auto check of the profile, and of the run's result when given (`THYRON_REHEARSAL_LOAD_RESULT`, `THYRON_REHEARSAL_LOAD_REPORT`); the run itself is manual (it needs database access to seed, [tests/load/README.md](../../tests/load/README.md)) | Gate output |
| OPS-03 | Run [`infra/migrate/restore-test.sh`](../../infra/migrate/restore-test.sh) on a copy of the test site's backup | The restore test passes, XT's records included | manual | Script output |
| OPS-04 | Monitoring alerts: stop the core container's worker for a while, then [`infra/tools/chaos.py`](../../infra/tools/chaos.py) on staging | The matching alert fires and clears | manual (the test site has no Prometheus); staging | Alert history |

## 3. The gate

**Before Uganda's staging** every *auto* item must pass on the test site, or be skipped only for the reasons stated in the tables (AI-02 on the synthetic model, COM-06, SUP-02, OPS-02 without a load result), and the manual items CFG-05 to CFG-07, SIG-06, SIG-07, DAY-04, CON-06, AI-04, TRU-06, SUP-04 and OPS-03 must be done with their evidence. A failed item is fixed and the run repeated; each run's results stay in `rehearsal-results/` (ignored by git, like every `rehearsal-results/` folder: keep them with the launch evidence, or add a chosen run with `git add -f`).

**Need production-sized infrastructure** (staging, not the test site): the national load run at the launching environment's own projected volume (G2 can pass only there, [gate.py](../../tests/load/national/gate.py)); OPS-04's alerts and chaos; INT-10 (collectors and egress); SIG-08 (edge country header); KEY-05 (a real key service); CON-07 (a real platform account); and the infrastructure rehearsal of [production-rehearsal-infrastructure.md](production-rehearsal-infrastructure.md).

**Need owner decisions** ([ADR-0046](../spec/adr/0046-intelligence-depth-and-integrations.md#owner-decisions-still-open), [ADR-0047](../spec/adr/0047-trust-scale-and-customer-success.md#owner-decisions-still-open)): passkeys (0047 #3) and risk-based sign-in (#4) per environment; key services per country (#1); service levels per edition (#11, for SUP-02); Uganda's invoicing (#14, for COM-03 in Uganda); the ethics reviewer roles and minimum (#6) and transparency publication (#6); the sandbox, academy and partner-track switches (#16) and the courses' authors (#13); the status page's host (#11); per-country coordinated-activity detection and forensic web capture (0046), and the providers for translation, speech and image text (0046). Until each is decided, its switch stays off in Uganda whatever XT shows.

## 4. What the rehearsals found

| Date | Run | Result | Finding | Outcome |
|---|---|---|---|---|
| 2026-12-24 | first, on the test site ([results](rehearsal-results/2026-12-24.md)) | 46 passed, 1 failed (OPS-01), 4 skipped | The dashboard journey never became ready. The portals asked Keycloak for `offline_access`. On Keycloak 26.4.5 that creates an offline session *instead of* a browser session, so a reload's silent restore (`prompt=none`) was answered `login_required`. Every reload signed the person out. | Fixed in configuration: `THYRON_OIDC_SCOPES=profile email` on the test site's three web apps, and in the Keycloak guide ([guide-keycloak.md](../identity/guide-keycloak.md)) for every Keycloak environment, Uganda's included. The portals' default is unchanged, because other providers need `offline_access` for a refresh token. |
| 2026-12-24 | second, after the fix ([results](rehearsal-results/2026-12-24-R2612242014-c439b7.md)) | 47 passed, 0 failed, 4 skipped (AI-02, COM-06, SUP-02, OPS-02: the reasons the gate allows) | — | The automated part of the gate passes. The manual items in §3 remain. |

SIG-06 stays manual. Through a real provider, a sign-in from a new device always has a fresh second factor at its first request, so a run cannot make the stale case. core-api's `identity-provider` integration test covers it: a risky session with an old `auth_time` is refused with `auth.mfa_required`.

### The manual items (2026-12-24)

Evidence: [`rehearsal-results/manual-2026-12-24/`](rehearsal-results/manual-2026-12-24/). Each item was done on the test site as the persona the checklist names, unless the row says otherwise.

| Item | Result | What was done and seen | Finding |
|---|---|---|---|
| CFG-05 | pass, with a note | The staff console's XT environment page: en, fr and ar, Pacific/Chatham, currency XTS, region test-region, transfers prohibited, legal pack xt-rehearsal-1 version 1, Active. | The switches and their reasons show only inside the raw "Regulatory configuration" JSON; a readable list of switches would be easier to check. Usability, not a blocker. |
| CFG-06 | pass | core-api in production mode with an otherwise valid configuration starts (the control). Each of `KEY_SERVICE=simulator`, `KEY_SERVICE_SIMULATOR_KEYS`, `KEY_SERVICE_SIMULATOR_STATE_FILE`, both together, and the keys setting without the simulator outside production is refused at start, exit 1, with a clear message. Unit tests: 36 suites, 2,799 tests pass. | — |
| CFG-07 | pass, after a fix | Arabic: `lang=ar`, `dir=rtl`, the whole portal mirrored. French throughout. Dates in the environment's Pacific/Chatham with the device set to America/Lima: 20:16 UTC shows as 10:01 the next day, in French and Arabic; Settings offers the environment's zone only. | The first try showed dates in UTC (known gap G-1: the API gave customers no route to their environment's settings, so the portal used the device's zone). Closed in commit 5d2ddbf with `GET /organisation/locale`, used by the client and agency portals; the test site was redeployed and the item done again on 2026-12-25 (`CFG-07-after-G1-*`). |
| SIG-06 | pass | Database test 47 (32 checks) and core-api's step-up integration cases: a stale second factor gets 401 `auth.mfa_required`, a fresh one 200. See the paragraph above on why no run can make the stale case through a real provider. | — |
| SIG-07 | pass | The analyst changed their password through Keycloak's update-password action; the old password is refused ("Invalid username or password."), the new one signs in. The auditor's authenticator was reset; the next run set it up again (SIG-01 pass). The other personas kept theirs. | — |
| DAY-04 | pass | The owner, in French: all five steps reachable and in French (Votre organisation, Personnes et rôles, Comptes connectés, Sources de veille, Première règle d'alerte); no untranslated message keys. | The owner opened in the training sandbox, where the fixture had already done four steps. |
| CON-06 | pass, after a fix | The editor and the approver in two browsers on one French draft: each sees the other editing, typing syncs both ways, a suggestion the approver makes appears for the editor without a reload, and when the editor accepts it the approver's text has it. Screen recordings of both browsers. | The first try found that a comment from the other person appeared only after a reload (the comments panel read its list once). Fixed in commit fb69468: the panel reads it again every 5 s while the editor is open and the page is visible; the test site was redeployed and the item re-run. |
| AI-04 | pass | The client administrator set a hard token budget already spent; the analyst's next AI task was refused at creation, 409 `ai.budget_exhausted`. The soft 500,000-token budget was put back. | — |
| TRU-06 | pass | The owner switched guest access on (30 days at most), as XT's approved review allows; the console shows it on. The custodian's case shows "Forensic web capture is off here" with no request form, and the API refuses a capture, 403 `intelligence.web_capture_not_permitted`. | — |
| SUP-04 | pass, locally hosted | A super administrator wrote an incident in en, fr and ar and the second published it; the public feed listed it. The status app (built from this branch, served on this machine because the test site does not host it) showed it in each language, Arabic right to left. Resolved afterwards. | To serve the public feed, the test site's core now has `THYRON_TEST_STATUS_PAGE_URL` set (to an address with no page behind it, so e-mailed links would lead nowhere; no e-mail provider is set either). The browser's request for the feed was answered with the live feed fetched from the test site, because the API allows only the test site's own origins. |
| OPS-03 | pass, on a copy | `infra/migrate/restore-test.sh` restored a backup and verified it: every row hash, schema, roles, row-level security, the audit and custody hash chains ("RESTORE VERIFIED"). | The test site's database lives inside its core container (local socket, no backups), so it cannot be copied out. The backup was of a copy built the way the test site builds it: every migration, the same fixtures, then the XT fixture. Production must run it on its real backups (the restore-test CronJob). |

**The gate:** the automated part passes (47/0/4, 2026-12-24) and all eleven manual items pass (CFG-07 on 2026-12-25, after gap G-1 was closed). Two findings were fixed on the way: CON-06 (comments not live) and CFG-07 (time zone). The gate is met, and the owner signed XT off on 2026-12-25 (D-47).

## How to run it

1. Deploy the test site's core service (the image carries the fixture; it loads at the next start). Set `THYRON_TEST_KEY_SERVICE=simulator` for the KEY items, `THYRON_TEST_AI_PROVIDER=synthetic` for the AI items, and `THYRON_TEST_STATUS_PAGE_URL` for the public status feed. The sign-in service needs no rebuild.
2. Make the personas' accounts (once; again only to repair):

   ```sh
   python3 -I tests/rehearsal/personas.py --id-url https://<sign-in host> --admin-user <admin> \
     --admin-password-file <file outside the repository> --out <credentials file outside the repository>
   ```
3. Run the checklist's automated items (Playwright and its Chromium from `tests/e2e`):

   ```sh
   node tests/rehearsal/run.mjs --api https://<API host> --id https://<sign-in host> \
     --client-url https://<client portal host> --admin-url https://<staff console host> \
     --credentials <credentials file>
   ```
   The first run sets each persona's authenticator up (about half a minute per persona). The results go to `docs/pilot/rehearsal-results/`. Locally, against core-api on this machine: [`tests/rehearsal/README.md`](../../tests/rehearsal/README.md).
