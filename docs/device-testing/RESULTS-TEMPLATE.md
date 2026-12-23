# Device test results: round <YYYY-MM-DD>

Copy this file to `release-evidence/device-testing-<YYYY-MM-DD>.md` and fill it in.
Cases: [docs/device-testing/CHECKLIST.md](../docs/device-testing/CHECKLIST.md).
Synthetic data and test users only; screenshots show synthetic data only.

## Round

| Field | Value |
|---|---|
| Date(s) (UTC) | |
| Testers | |
| Environment | test site / staging (addresses) |
| Build under test (commit) | |
| Applications | client portal, agency portal, staff console |
| Identity provider | the environment's (test site: Keycloak, a reference, not a decision) |
| Languages run | e.g. English, Arabic |

## Devices

| Device ID (matrix) | Model | OS and version | Browser and version | Installed? | Language | Text size |
|---|---|---|---|---|---|---|
| DEV-IOS-PHONE | | | Safari | yes / no | | |
| | | | | | | |

## Results

One row per case and device. Result: **pass**, **fail**, **blocked** (could not be
run: say why) or **not run**. Never mark a case passed without having seen it.

| Case | Device ID | App | Result | Evidence (file, defect) | Notes |
|---|---|---|---|---|---|
| I-01 | | client | | | |
| P-01 | DEV-IOS-PHONE | client | | | identity provider shown in: app / Safari sheet / Safari |
| P-02 | DEV-IOS-PHONE | client | | | app reloaded on return: yes / no |
| P-03 | DEV-IOS-PHONE | client | | | outcome: signed in / restarted at start page / error |
| | | | | | |

## Defects

| ID | Case | Device | Severity | Summary | Status |
|---|---|---|---|---|---|
| | | | | | |

## Summary

| | Count |
|---|---|
| Cases planned | |
| Passed | |
| Failed | |
| Blocked | |
| Not run | |

Installed-app sign-in on iOS (CHECKLIST §3): confirmed working / not working / not
tested, with the iOS versions seen.

Sign-off (name, role, date):
