# ADR-0035: Hybrid infrastructure and sovereign delivery: deployments described in code and registered from it, exports the customer can verify, and licences that work offline (M10)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (owner decision D-23, 2026-12-22; implemented in M10) |
| Date | 2026-12-22 |
| Reconciliation item | R-06 (deployment mapping) |
| Deciders | THYRON owner (D-23), on THYRON engineering's proposal |

## Context

Milestone M10 ([12](../12-roadmap.md)) delivers hybrid infrastructure:
- Terraform and the four technical modes of [10 §1.1](../10-deployment-infrastructure.md), with the commercial mapping of [ADR-0006](0006-commercial-deployment-models-mapped-to-technical-modes.md);
- deployment registrations (C-009);
- the customer's data export (C-010, NFR-PO-01–04);
- backup restoration (S-009);
- what a sovereign, disconnected deployment needs ([10 §6.3–§6.4](../10-deployment-infrastructure.md)): signed releases, licence files that need no call home, and a way for the customer to check sovereignty on site.

Before M10:
- `commercial.deployment_registrations` (0004) had only a check that the commercial model matches the technical mode. Anyone with write access could register any locations, and no table recorded a change.
- The data export was specified in the contract but not built.
- There was no infrastructure code, release signing, licence file or restore check.

The work was built in parallel on three branches and merged after review. Every suite passes on the merged code.

## Decision

1. **Infrastructure as code** (`infra/`).
   - **Terraform modules** cover the network, Kubernetes, PostgreSQL, object storage, keys, Redis and observability.
     - The reference implementation is on AWS: the first launch is US-hosted, in us-east-1 with backups in us-west-2.
     - A provider-neutral contract module validates every deployment before anything is built.
   - **One stack per technical mode:** shared cloud, dedicated cloud, private, and hybrid. Hybrid is two stacks in two accounts: Plane A holds no data, and Plane B connects out to it over mutual TLS, never the other way.
   - **Environments:** development, staging and production, each with a separate account and separate state.
   - **Each stack outputs its registration**, with keys equal to the registration table's columns. A policy check fails if the two ever differ.
   - **Locations.** Data, processing, backup and AI locations are separate inputs. A deployment is refused when:
     - a location lies outside its allowed list;
     - customer keys are required but not given;
     - a vendor-operated deployment keeps no backup outside its data locations (the second region of [23 §7](../23-operations.md));
     - a shared cloud is given customer keys;
     - a private deployment gives THYRON standing access;
     - hybrid Plane B lacks customer keys.

     The last four rules go beyond the specification and are adopted here.
   - **Private mode:** the customer applies the stack with its own credentials. It refuses to run in THYRON's accounts.
   - **Kubernetes (kustomize):**
     - traffic is denied unless a network policy allows it; pod security is set to restricted;
     - containers run as non-root on read-only file systems;
     - secrets come only from an external store;
     - the migration job runs before each rollout (with a migration ledger, `thyron_migrations.applied`), and rolling updates keep every replica up.
   - **The API image** is distroless and runs as a numeric non-root user.
   - **CI** runs `terraform fmt` and `validate`, `kubeconform`, and the policy checks with their mutation tests.
2. **Deployment registrations are kept by THYRON commercial administration and checked by the database** (migration 0023, C-009).
   - **Who.** Only THYRON commercial administrators register and change deployments. Customers read their own.
   - **Lifecycle.**
     - planned → provisioning → active → decommissioning → decommissioned, or cancelled before going live;
     - registrations are never deleted;
     - customer, licence, model and mode never change: a change needs a new registration;
     - every change gives a reason, and the database logs it with the values it replaced.
   - **Locations.**
     - Storage, processing, backup and access locations are always recorded.
     - AI processing locations are required once an AI module applies, and an AI task may only run in a registered AI location.
     - Locations are checked against the customer's national configuration: residency, prohibited transfers, and transfers that need safeguards.
   - **Rules by edition and mode.**
     - The sovereign edition is dedicated or private, contract-approved, with customer keys.
     - Customer-operated, hybrid and sovereign deployments give THYRON no standing access.
     - Going live needs an active, in-term licence and an active, dedicated platform deployment.
3. **The customer's data export is complete, verifiable and isolated** (migration 0023, C-010, NFR-PO-01–04).
   - **Who.** The tenant owner requests an export at any time, or for exit bound to an open `exit` compliance case. One open export per tenant; it is due within 30 days.
   - **The worker.** It reads all of the customer's data in one consistent snapshot. The tables are found from the schema, so tables added later are covered, and a test fails if a table is neither exported nor excluded with a reason.
   - **The files.** JSON Lines per table, plus the original evidence files, written to the write-once store.
   - **The manifest.** It lists every file with its SHA-256 and the exact row counts. The database refuses delivery unless the manifest matches the tenant's data.
   - **What is left out.** Credentials and token hashes are excluded by design. Legal holds in force are listed, not removed.
   - **Downloads.** Each download re-hashes the file and is audited.
   - **Exit.** The owner's confirmation of receipt starts the 30-day deletion clock (NFR-PO-04).
4. **Releases are signed bundles** (`packages/release-tools`).
   - **The manifest** lists every file with its size and SHA-256, plus the components and image digests, in canonical JSON, with a detached Ed25519 signature.
   - **Verification** refuses any added, missing or altered file, a wrong or untrusted key, and a tampered manifest.
   - **Trusted keys** carry purposes (release, licence, revocation) and validity windows. A retired key still verifies what it signed before retirement; a revoked key verifies nothing.
5. **Licence files work offline, with a 30-day grace period** (owner's decision). They carry the fields of `commercial.licences` and its entitlements.
   - **A perpetual licence** never expires but covers only its licensed version range.
   - **A subscription** is valid from its start until its term ends, then for 30 more days in grace:
     - it still works, with a warning to renew, and the on-site kit flags it for review;
     - from day 31 it is refused.
   - **The platform applies the same grace period** (migration 0024): modules keep running for 30 days after the term. No module is newly activated, and no deployment goes live, under a licence in grace. `commercial.licence_standing()` reports in term, in grace, ended or not started.
6. **Cancellation reaches sites that do not call home** (owner's decision).
   - **The cancellation list.** THYRON signs a complete, numbered list of suspended and terminated licences.
     - It ships inside every release bundle, so the bundle signature covers it too, and with every update; a hybrid site also receives it over its link.
     - A listed licence is refused from the entry's effective date, with no grace period.
     - A site records the highest list number it has accepted and refuses an older list, so a cancellation cannot be undone by restoring an earlier file.
     - A licence is reinstated by a later list that no longer names it.
     - `database/scripts/revocation-draft.sql` drafts the list from the platform's licence records.
   - **A renew-by date.** A contract may give a subscription a `refresh_by` date. From that date the licence runs in grace, and 30 days later it stops unless a fresh file has been issued. This bounds how long a cut-off site runs on a cancelled contract.
   - **Perpetual and sovereign licences** carry no renew-by date: those customers must be able to keep running through a dispute. A fully disconnected site that never takes an update can only be stopped through the contract.
7. **Signing keys are held in hardware and used at a recorded ceremony** (owner's decision; `packages/release-tools/KEY-CEREMONY.md`).
   - **Where signing happens.** Every signing goes through a signer:
     - a PKCS#11 hardware security module, through OpenSC's `pkcs11-tool`, with the PIN read from an environment variable and never passed as an argument;
     - or any key-service client run as a command.
   - **Key files** are for development only, and `--require-hardware` refuses them.
   - **Checking.** Every signature is checked against the public key before it is used.
   - **Keys and people.**
     - One key per purpose, plus standby keys held apart.
     - Two cleared officers present for every use.
     - Rotation by validity windows; compromise handled by immediate revocation and the standby key.
   - **Tests** sign inside SoftHSM, which CI installs.
8. **The customer can check sovereignty on site.**
   - `verify-site` reports the four dimensions of [10 §6.1](../10-deployment-infrastructure.md) from the registration and the facts observed on site.
   - Each finding says whether it was declared, observed, verified by the kit, or needs a person. Anything not observed is "review", never "pass".
   - Legal sovereignty is never a software pass.
9. **Backups are proven by restoring them** (S-009).
   - `database/scripts/verify-restore.sh` restores a `pg_dump` into a fresh database and compares:
     - every table's row count and row hash, sequences, roles, policies, triggers, grants and the normalised schema;
     - the migration level.
   - It verifies every audit and custody hash chain, and that row-level security is enabled and forced on every tenant table.
   - A dump taken while the source changes is refused.
   - `database/tests/restore_check.sh` runs it in CI. Deliberately damaged copies are all caught: an edited audit row, lost rows, an edited custody event, an added row, row-level security no longer forced, a dropped policy, a revoked grant, a dropped table.

## Consequences

- **A deployment is described once, in code.** Its registration comes from that code, and the database refuses a registration that breaks residency, keys or access rules, whoever submits it.
- **Exit is real.** A customer can take all of its data in open formats, check every file against a manifest, and start the deletion clock.
- **A disconnected or sovereign site can verify its software and licence without THYRON.** Cancellation reaches it with its updates, and a renew-by date bounds a site that takes none.
- **A stolen laptop cannot sign THYRON software.** The keys never leave the hardware.
- **Not built yet:**
  - **Validation and delivery:**
    - `terraform validate` against the AWS provider; it could not be downloaded in the build environment, so the first CI run is its first validation;
    - the choice of HSM product and signing hosts;
    - image signing and provenance.
  - **Hybrid and platform pieces:**
    - the hybrid mutual-TLS gateway, its private CA and the Plane B agent (built in M14, ADR-0039);
    - an evidence store on object-locked storage (built in M14, ADR-0039);
    - a setting to choose which runners a process starts;
    - queue-based autoscaling;
    - platform services such as ingress, WAF and External Secrets;
    - a second cloud provider.
  - **Exports and the platform's licence use:**
    - CSV and SQL dump exports;
    - files kept outside the write-once store;
    - verified deletion after exit, with a deletion certificate;
    - recovery of an export stuck after a worker crash;
    - reading a licence file inside the platform itself.
  - **Restore check scope:** object storage, the vault, and restore timing (RTO and RPO).

## Alternatives considered

- **One Terraform stack with a mode switch.** Rejected: private and hybrid Plane B run in the customer's account with the customer's credentials, and must never share state with THYRON's.
- **Registrations written by the provisioning pipeline.** Rejected: a registration is a commercial and legal record. The pipeline produces it, and a THYRON commercial administrator submits it, with the database checking both.
- **A curated list of tables for the export.** Rejected: it would go stale silently. Discovery from the schema, with an explicit list of exclusions, fails loudly instead.
- **Online licence checks only.** Rejected: sovereign and private deployments must run disconnected ([10 §6.3](../10-deployment-infrastructure.md)).
- **No grace period.** Rejected by the owner: a late renewal must not stop a government's communications overnight.
- **Short-lived licences for every customer.** Rejected: a sovereign or perpetual customer must keep running through a dispute. The renew-by date is a contractual option instead.

## References

- [`infra/README.md`](../../../infra/README.md), [`infra/tools/check_policies.py`](../../../infra/tools/check_policies.py), [`.github/workflows/infra.yml`](../../../.github/workflows/infra.yml)
- [`0023_deployments_portability.sql`](../../../database/migrations/0023_deployments_portability.sql), [`0024_licence_grace_period.sql`](../../../database/migrations/0024_licence_grace_period.sql), [`19_deployments_portability.sql`](../../../database/tests/19_deployments_portability.sql), [`21_licence_grace.sql`](../../../database/tests/21_licence_grace.sql)
- [`verify-restore.sh`](../../../database/scripts/verify-restore.sh), [`restore_check.sh`](../../../database/tests/restore_check.sh), [`revocation-draft.sql`](../../../database/scripts/revocation-draft.sql)
- [`packages/release-tools`](../../../packages/release-tools/README.md), [`KEY-CEREMONY.md`](../../../packages/release-tools/KEY-CEREMONY.md)
- [`deployments-portability.test.ts`](../../../services/core-api/test/integration/deployments-portability.test.ts)
- [10](../10-deployment-infrastructure.md), [11](../11-commercial-architecture.md), [22](../22-data-governance.md), [23](../23-operations.md), [ADR-0006](0006-commercial-deployment-models-mapped-to-technical-modes.md), [ADR-0026](0026-national-configuration-engine.md)
