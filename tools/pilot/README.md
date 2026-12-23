# Pilot provisioning

Applies a country's national configuration and provisions one pilot customer end to end, **through THYRON's public API only**. Any country: the tool holds no country, currency, language, time zone or region; they all come from the files. The plan and checklists are in [`docs/pilot/`](../../docs/pilot/README.md).

| Path | What |
|---|---|
| `provision.ts` | The tool (plain TypeScript with erasable syntax and no imports; Node 22.18 or later runs it directly, the repository's `ts-jest` tests it) |
| `countries/TEMPLATE.json` | How to write a country's file, field by field |
| `countries/ug.json` | Uganda, the first launch country chosen by the owner (D-32); its data region is a placeholder until the provider's locations are confirmed |
| `countries/us.json` | The United States (the first market planned before D-32) |
| `countries/gh.json` | A second, different worked example (Ghana), the candidate second launch country of M14 |
| `countries/gh-backup-abroad.example.json` | Ghana with backups in a second region abroad under a documented transfer mechanism: prepared, not the default ([backup locations](../../docs/pilot/backup-locations.md)) |
| `pilots/*.json` | Example pilot definitions, one per example country |

TypeScript was chosen over Python because the repository's API and tests are TypeScript: the integration test imports the same functions and runs them against the real application, and the unit tests cover the planning functions without a server.

## Running

```sh
export THYRON_API_URL=https://api.example            # the core-api
export THYRON_STAFF_ADMIN_TOKEN=...                  # a THYRON super administrator (staff identity provider)
export THYRON_COMMERCIAL_TOKEN=...                   # a THYRON commercial administrator
node tools/pilot/provision.ts --national-config tools/pilot/countries/us.json --pilot tools/pilot/pilots/us-example.json --dry-run
node tools/pilot/provision.ts --national-config tools/pilot/countries/us.json --pilot tools/pilot/pilots/us-example.json \
     --secrets-out ./pilot-secrets.json --licence-out ./licence.json
# after the customer's owner has accepted the invitation:
export THYRON_CUSTOMER_TOKEN=...                     # the owner's token
node tools/pilot/provision.ts ... --secrets-out ./pilot-secrets-2.json
```

- `--dry-run` reads only and lists what would change.
- `--json` prints the result as JSON (without secrets).
- `--secrets-out FILE` writes the one-time invitation tokens (mode 0600). Without it they are discarded with a warning; tokens are never printed.
- `--licence-out FILE` writes the licence fields (`thyron.licence/1`) for `licence issue` in [`packages/release-tools`](../../packages/release-tools/README.md).
- Exit codes: 0 complete; 3 stopped at a step that needs a person (the reason is printed); 2 usage; 1 error (a refused request names the API's problem code).

## What it does, in order

1. Country registered and marked as the file says (`POST`/`PATCH /global/countries`).
2. Platform deployments registered as planned (`POST /global/deployments`).
3. National environment created or brought in line with the file (`POST`/`PATCH /national/environments`); residency fields that are fixed once active are reported, not changed.
4. Jurisdictions, parents first (`POST .../jurisdictions`).
5. Rules as **drafts** for counsel (`POST`/`PATCH .../rules`); submitted or decided rules are left alone. The tool never submits or approves rules.
6. Platform and module availability (`PUT .../platforms/{id}`, `PUT .../modules/{id}`); a module needing legal authorisation is not made available without an approved intelligence-law profile.
7. Activation once an approved data-protection profile is in force (`POST .../activate`); otherwise the run says it waits for counsel.
8. Customer onboarded (`POST /global/tenants`); add-ons switched on if listed (`PUT /global/tenants/{id}/addons/own_mention_monitoring`).
9. Pilot contract in the national environment's currency (`POST`/`PATCH /global/contracts`). Once `contract.signature` lists its signed documents, the tool records them (`POST /global/contracts/{id}/documents`) and signs the contract when its approvals are recorded; until then it stops and names the documents and approvals missing (`GET /global/contracts/{id}/lifecycle`). Approvers record their own approvals in the global administration: the tool never approves, and never names an approver (specification 11 §16, migration 0035). Active from its start date.
10. Subscription licence (`POST /global/licences`) and its terms (`PUT /global/licences/{id}/terms`, added in M12).
11. Module entitlements, only where the country makes the module available and the customer's category may hold it (`POST /global/entitlements`).
12. Deployment registration, planned, after the tool's own residency check (`POST /global/deployment-registrations`); the database checks again.
13. The licence file's fields.
14. Customer taken live (`PATCH /global/tenants/{id}`), once the environment is active and the contract signed.
15. With the owner's token: workspaces (`POST /workspaces`) and invitations (`POST /memberships`).

Each step reads first and writes only what differs, so a second run changes nothing. Where a step needs a person (counsel's approval, the signature, the owner's acceptance) the run stops and says so; run it again afterwards. A route the tool needs and the API lacks stops the run with its name (`pilot.route_missing`); the tool never writes to the database.
