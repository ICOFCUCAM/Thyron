# ADR-0039: Multi-country and sovereign national deployment: the hybrid link, evidence on object lock, verified deletion, sovereign installation and in-country AI, and Ghana prepared as the second country (M14)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (owner decision D-28, 2026-12-23; implemented in M14) |
| Date | 2026-12-22 |
| Reconciliation item | — |
| Deciders | THYRON owner (D-28), on THYRON engineering's proposal |

## Context

The owner adopted M14 (D-25): further launch countries, each with its own national configuration, legal assessment and residency, and the first sovereign deployment run inside a country. ADR-0035 listed what was still missing:
- the hybrid gateway, its private CA and the Plane B agent;
- evidence on object-locked storage, since the API still wrote evidence to a file system;
- deletion after exit with a deletion certificate;
- a second provider.

The work ran on four branches in parallel. Each branch was reviewed and merged, and every suite passes on the merged code.

## Decision

1. **The hybrid link** (`services/hybrid-link`). It joins Plane A, at THYRON, which holds no customer data, to Plane B, in the customer's account, which holds the data.
   - **A private certificate authority** issues certificates and short revocation lists, and signs an allow-list of serials:
     - client certificates name exactly one deployment and last 30 days by default, 90 at most;
     - revocation lists last 30 days by default.
     - Keys are generated where they are used and never printed.
   - **The Plane A gateway** accepts only mutual TLS 1.3 from listed, unrevoked, unexpired certificates, and maps each certificate to one deployment. It offers five operations and nothing else:
     - heartbeat;
     - operational metrics;
     - fetch the signed cancellation list;
     - fetch the signed release index;
     - fetch a listed release file.
   - **No customer content can cross.** The two inbound schemas have no free-text field: every value is a number, an enumeration or a closed pattern. Unknown fields are refused and bodies are capped at 8 KiB. A body naming another deployment is refused.
   - **The Plane B agent connects out only:** it has no listening port, no Service and no inbound rule.
     - It verifies every cancellation list and release itself with its trusted keys, and refuses an older list.
     - It keeps the last verified list while THYRON is unreachable.
     - It downloads updates for the customer's operators to approve and never installs them.
   - **Heartbeats** reach the control plane through its existing route, with a dedicated service identity. New policy rule K14 and three alerts with runbooks cover certificate expiry, revocation-list expiry and location drift.
2. **Evidence on object-locked storage** (`EVIDENCE_STORE=s3`, any S3-compatible store; the file store remains for development and tests; production refuses it).
   - **Writes:**
     - each object is written once, under its SHA-256, checked on write and never overwritten;
     - retention is in compliance mode;
     - an object legal hold is set when a legal hold covers the case;
     - objects are encrypted with the deployment's key.
     - The store refuses a bucket without versioning or object lock.
   - **Reads** re-hash every object and refuse a mismatch.
   - **The API has no delete operation.** The custody chain records each object's version.
   - **Configuration:** bucket, region and both retention periods are required settings, with no defaults.
3. **Verified deletion after exit, with a certificate** (migration 0028; NFR-PO-04).
   - **When it can start:**
     - only after the customer is terminated and has confirmed receipt of its exit export;
     - at the end of the 30-day window, or later only with a contract reference;
     - never while a legal hold is in force: the holds are named, and a hold placed mid-run blocks the run until it is released.
   - **What is deleted, kept or anonymised:** a rule for each table decides.
     - Customer content, evidence records, memberships and the like are deleted in bounded batches.
     - These are kept, each rule with its reason:
       - audit records, for 7 years (spec 22 §4);
       - billing and commercial records;
       - the tombstone and the exit export record.
     - People who belong to no other customer are anonymised.
   - **The finish step proves the result:**
     - deleted tables are empty;
     - kept tables lost nothing;
     - nothing kept points at deleted rows;
     - no new table was missed.
   - **Objects under object lock** cannot be deleted early. The certificate lists each with its state and the date its retention ends, and the storage lifecycle removes it then.
   - **Destroying a customer's key** is done by a person, then recorded with its evidence. The platform never claims it.
   - **The deletion certificate** (`thyron.deletion-certificate/1`) is canonical JSON with its hash, and never changes once issued. It is signed offline with a key for the new `deletion` purpose. A former owner can read it while the tombstone remains.
4. **Sovereign installation and in-country AI.**
   - **In-country AI** (`AI_PROVIDER=self_hosted`): an inference server inside the country or on the customer's premises.
     - The endpoint, the model name (an opaque setting with no default) and the region are configured at deployment.
     - The region must be one of the deployment's registered AI locations.
     - It has the same gateway checks, retries and metadata-only logging as the existing provider. In-flight calls are cancelled at shutdown.
   - **Model packs** (`thyron.model-pack/1`, signing purpose `model_pack`) let a site verify offline that it serves the evaluated and approved weights. A pack whose evaluation failed cannot be signed or verified.
   - **The installation kit** (`tools/sovereign-install`) works offline. It runs in this order:
     1. Verify the bundle, cancellation list, licence, model pack and site description. The verifier comes from the verification kit, never from the bundle.
     2. Render the manifests, pinned to the bundle's image digests, and check them against the bundle's own policy rules.
     3. Load the images.
     4. Run the migrations.
     5. Invite the customer's first administrator.
     6. Run `verify-site` and write an installation record.

     It has a dry-run mode, a second run changes nothing, and every refusal has a code: for example missing customer keys for sovereign, standing vendor access, an older cancellation list, or a licence that doesn't cover the version.
   - **The on-premises reference** (`infra/k8s/overlays/on-premises`) assumes no cloud service:
     - a customer-provided database, S3-compatible object-lock storage and key management (KMIP or a vault);
     - a configurable ingress class.
     - New policy rules K11 to K13 refuse cloud dependencies on premises and standing vendor access on customer-operated sites, and require customer-managed keys for sovereign.
   - **Certification guide** (`docs/certification`): it maps a country's scheme to THYRON's controls and evidence, and states that THYRON holds no certification.
5. **Ghana prepared as the candidate second launch country**, pending the owner's decision. Each preparation says so.
   - Ghana's legal question pack for counsel.
   - Ghana in the release gates: its records are blank, so its gates fail until real evidence is signed.
   - Migration 0029: English (Ghana), plus Akan, Ewe, Ga and Dagbani as beta packs.
   - The backup-location options for a country without its own cloud region, with each option's consequences in the platform.
   - A launch checklist.
6. **Every country stays data:** no country, region, currency, time zone or model default was added anywhere.

## Consequences

- **What a customer can now get:**
  - a hybrid deployment whose data never leaves its account, linked to THYRON by a channel that cannot carry content;
  - evidence that cannot be changed or deleted early;
  - deletion after exit that is proved table by table and certified;
  - a sovereign site, installed offline and verified, that runs AI inside the country.
- **Not built yet:**
  - the CA key in an HSM, and automatic certificate renewal over the link;
  - the platform reading the cancellation list the agent writes;
  - heartbeat columns for licence standing and locations;
  - a rate limit shared across gateway replicas;
  - the storage lifecycle rule;
  - storage and key permissions in each overlay;
  - object legal holds for objects stored before a hold;
  - removing the old evidence volume;
  - a pipeline that assembles sovereign bundles;
  - a rehearsal of the installer on a real cluster;
  - the image builds, which CI runs first;
  - a non-AWS cloud stack: the on-premises overlay covers a customer's own infrastructure, but no second cloud provider's Terraform exists.
- **Owner decisions:**
  - whether Ghana launches, its backup option and region, and its first pilot customer;
  - whether in-country locations are registered before activation;
  - whether disaster-recovery evidence is per country;
  - the HSM product, and the holders of the `deletion` and `model_pack` keys;
  - which models are approved for sovereign sites.
- **Only people can provide:** hardware, accreditation by national authorities, the external penetration test and the drills.

## Alternatives considered

- **A message broker or VPN for the hybrid link.** Rejected: plain mutual TLS with a closed protocol is smaller to audit and cannot carry content by design.
- **Deleting evidence objects at exit.** Rejected: object lock in compliance mode forbids it, which is its purpose. The certificate states the retention date instead.
- **Pseudonymising audit records in place.** Rejected: the hash chain covers them. Actors become pseudonymous through the anonymised users.

## References

- [`services/hybrid-link/README.md`](../../../services/hybrid-link/README.md), [`tools/sovereign-install/README.md`](../../../tools/sovereign-install/README.md), [`infra/k8s/overlays/on-premises/README.md`](../../../infra/k8s/overlays/on-premises/README.md), [`services/core-api/docs/self-hosted-ai.md`](../../../services/core-api/docs/self-hosted-ai.md), [`packages/release-tools/README.md`](../../../packages/release-tools/README.md), [`docs/certification/README.md`](../../certification/README.md)
- [`database/migrations/0028_evidence_objects_verified_deletion.sql`](../../../database/migrations/0028_evidence_objects_verified_deletion.sql), [`database/migrations/0029_language_packs_ghana.sql`](../../../database/migrations/0029_language_packs_ghana.sql)
- [`docs/legal-review/jurisdictions/gh/`](../../legal-review/jurisdictions/gh/), [`docs/pilot/backup-locations.md`](../../pilot/backup-locations.md), [`docs/pilot/launch-gh.md`](../../pilot/launch-gh.md)
- [10](../10-deployment-infrastructure.md), [19 §6](../19-intelligence-modules.md), [22](../22-data-governance.md), [ADR-0029](0029-ai-orchestration-and-content-studio.md), [ADR-0033](0033-cases-evidence-and-court-export.md), [ADR-0035](0035-hybrid-infrastructure-and-sovereign-delivery.md)
