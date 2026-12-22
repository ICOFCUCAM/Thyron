# Pilot onboarding checklist

For a pilot in any country. Work through it in order; the provisioning tool ([`tools/pilot/provision.ts`](../../tools/pilot/README.md)) does the steps marked **tool**, and stops, saying why, at each step that needs a person. Run it again after each such step: a run changes only what is still missing.

Roles: **SA** THYRON super administrator; **SA2** a second super administrator; **CA** THYRON commercial administrator; **NA** the country's national administrator; **Counsel** qualified counsel for the country; **Owner** the customer's tenant owner.

## A. The country (once per country)

- [ ] A1. Country file written from [`countries/TEMPLATE.json`](../../tools/pilot/countries/TEMPLATE.json): languages, time zones, currency, regions, transfer rule, security settings, jurisdictions, draft rules, platform and module availability (SA, NA).
- [ ] A2. Owner decisions recorded where the file depends on them (for example module availability for political organisations, D-13/D-14; the add-on price, O-16).
- [ ] A3. **tool** Country registered and marked supported; platform deployment registered (planned); national environment created (`pending_validation`); jurisdictions added; rules drafted; platform and module availability set. Each change carries the file's `change_reason` and becomes a configuration version.
- [ ] A4. Counsel reviews every draft profile; NA or SA completes the rules and the effective dates from counsel's advice and submits them.
- [ ] A5. SA2 (not the author) approves the data-protection profile, naming counsel (`POST /national/environments/{id}/rules/{profileId}/review`). Without it the environment cannot be activated.
- [ ] A6. An intelligence-law profile approved before any module that needs legal authorisation (crime intelligence) is made available.
- [ ] A7. **tool** Environment activated on the next run (`activate_when_approved`).
- [ ] A8. Each platform the pilot will connect verified for the country and set to `verified_available` by the person who checked it (records who and when).
- [ ] A9. Platform deployment built from `infra/` and moved to `active` by operations once its checks pass.

## B. The pilot customer

- [ ] B1. Pilot definition written (see the examples in [`tools/pilot/pilots/`](../../tools/pilot/pilots/)): customer, contract, licence and its terms, modules, deployment, workspaces, administrators.
- [ ] B2. Customer vetted; for a political organisation, enhanced vetting recorded (`customer.vetting`) and the add-on decision taken (D-14).
- [ ] B3. **tool** Customer onboarded (status `onboarding`); the owner's one-time invitation token written to `--secrets-out`.
- [ ] B4. **tool** Pilot contract recorded as a draft, in the national environment's currency, with the operating period.
- [ ] B5. Pilot agreement negotiated and signed ([agreement checklist](agreement-checklist.md)); who approved it recorded in `contract.signature` (CA).
- [ ] B6. **tool** Contract signed and, from its start date, active; subscription licence issued; licence terms recorded (jurisdictions, environments, users, connected accounts, deployment model, support and audit rights).
- [ ] B7. **tool** Modules activated, only where the country makes them available and the customer's category may hold them; the run lists every module it skipped and why.
- [ ] B8. **tool** Deployment registration planned in the country's regions (checked by the tool, then by the database).
- [ ] B9. **tool** Licence fields printed (and written with `--licence-out`) for `licence issue` in [`packages/release-tools`](../../packages/release-tools/README.md), if the deployment needs an offline licence file. Signing follows the key ceremony (`KEY-CEREMONY.md`).
- [ ] B10. **tool** Customer taken live, once the environment is active and the contract signed.

## C. The customer's own set-up

- [ ] C1. Owner invitation sent to the owner by a secure channel; the owner signs in with multi-factor authentication and accepts it.
- [ ] C2. **tool** With the owner's token (`THYRON_CUSTOMER_TOKEN`): workspaces created (one per use case); invitations created for the pilot administrators, their one-time tokens written to `--secrets-out`.
- [ ] C3. Invitations delivered; each administrator accepts.
- [ ] C4. Connected accounts registered and verified by the customer (ADR-0028), on verified platforms only.
- [ ] C5. Retention policies approved by the customer's compliance officer.
- [ ] C6. Baseline of the success metrics taken (pilot plan, section 4); evaluator access checked (auditor role).
- [ ] C7. **tool** Final run: `complete`, and a second run reports nothing to change.
- [ ] C8. Go/no-go held (pilot plan, section 8).
