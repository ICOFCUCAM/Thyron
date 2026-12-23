# ADR-0041: Production readiness: provider-neutral infrastructure for the control plane, the first country and the edge, signed releases with keys in an HSM, production sign-in requirements and checker, the partner check on the control plane, and the rehearsal harness (M16)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Proposed (implemented in M16; awaiting the owner's decision) |
| Date | 2026-12-23 |
| Reconciliation item | — |
| Deciders | THYRON engineering (proposal); the THYRON owner decides |

## Context

The owner adopted M16 (D-30): production readiness before a first real customer, with no new product scope. It builds what ADR-0035 to ADR-0040 list as not built, and it is accepted on a full rehearsal on production infrastructure with synthetic data.

The owner has not yet chosen the cloud provider and regions, the production identity provider, the HSM and key holders, the first launch country and pilot customer, or the penetration-testing firm. The work is therefore built so that each choice plugs in later. Where a concrete implementation was needed, it uses what the repository already had (its existing cloud provider in Terraform, Keycloak in the test site), and each such implementation is labelled a reference, not a decision.

The work ran on four branches in parallel. Each branch was reviewed and merged, and every suite passes on the merged code.

## Decision

1. **Infrastructure behind provider-neutral contracts** (`infra/terraform`).
   - **The global control plane:** a contract module (`control-plane-contract`) that requires at least two distinct regions, matching the overlays' `CONTROL_PLANE_REGIONS`, one database writer and a cross-region replica in each other region; a reference implementation for the existing provider; one example root per region with placeholder regions.
   - **Failover is scripted and operator-confirmed** (`infra/tools/control_plane_failover.py`): a dry run by default; it refuses while the writer still answers, so a network partition cannot create two writers, and alert THY-MON-30 reports a control plane without exactly one writer.
   - **The first country's data plane** (`national_data_plane`): the country, deployment code, data region, backup region and allowed locations are required inputs with no defaults, validated by the deployment contract.
   - **The edge** (`edge-contract`, design in `docs/architecture/edge-and-dns-routing.md`): staff go to a healthy control-plane region by `/health/ready`; each customer host name goes to its home data plane only, and a 421 residency refusal goes back to the caller, never retried in another region.
   - **The Prometheus adapter** installed in the cluster (`infra/k8s/platform/prometheus-adapter`), so workers scale on queue depth; its image is pinned by tag until the digest is resolved, and a release check refuses it until then.
   - Policy rules K19, K20 and T8 to T10; alerts THY-MON-29 to THY-MON-31. A pre-existing error in the key-management module, which made every Terraform root fail validation, is fixed.
2. **Signed releases, ready to run.**
   - Every third-party action in every workflow is pinned by full commit SHA, and rule K18 refuses an unpinned action in the release workflow.
   - A local rehearsal of the whole release (`tools/supply-chain/rehearse-release.sh`, report in `tools/supply-chain/DRY-RUN.md`) built the four images reproducibly, made their SBOMs and provenance, signed them, signed the bundle inside a software HSM, and verified it offline; a tampered bundle was refused. It found and fixed a cache that made one image unreproducible.
   - All six signing purposes are tested inside a software HSM: keys are not extractable, and one purpose's key cannot sign for another. The key ceremony is product-neutral, with criteria for choosing the HSM, the cosign key service and the key holders.
   - The first external penetration test has its engagement pack (`docs/certification/penetration-test-1-engagement.md`); release gate G-03 treats it as missing until a test is recorded.
3. **The production identity provider, specified rather than chosen** (`docs/identity`).
   - 25 requirements (IDP-01 to IDP-25) any candidate must meet, and a conformance checker (`tools/idp-conformance`) that judges a candidate's tokens with core-api's own verifier, so "a token without the required factor is refused" is decided by the API's code.
   - Guides for self-hosted Keycloak, a managed cloud service and a national provider behind a broker, recommending none. A production Keycloak realm generator (`infra/identity/keycloak`) with no users, staff signing in with a password and a security key, rotated refresh tokens, and a password reset that also asks for the existing second factor (Keycloak's built-in reset removed it after an e-mail link alone).
   - New optional core-api settings: which factors count as MFA, for customers and staff separately; a maximum sign-in age with a step-up challenge; JWKS caching. Existing deployments behave as before.
4. **The partner-expiry check on the control plane** (migration 0032). A dedicated least-privilege login runs it, only on the database writer and at most once per interval across regions; data planes refuse its setting, and workers can no longer run it. Alerts THY-MON-26 and THY-MON-27 cover expiring certifications and arrangements without cover.
5. **Applications and devices.**
   - An installed iOS web app can lose session storage while the user is at the identity provider, which loses the sign-in's PKCE state. In standalone mode the pending sign-in (verifier and state only, never tokens) is now kept in local storage, keyed by its state, and swept.
   - A device test plan, checklist and results template (`docs/device-testing`).
   - The test site's web images are production builds, and its sign-in service, like its core, locks its data folder so overlapping deploys cannot run two copies on the same files.
6. **The rehearsal harness** (`tools/rehearsal`): runs the M16 acceptance steps against any environment from settings in the environment, never in the repository. A step whose infrastructure does not exist reports "not available", never a pass; the outcome is then "incomplete". Reports redact every credential.
7. **Every country stays data:** no country, region, provider, currency, language or time-zone default was added.

## Consequences

- **What is now ready:** once the owner chooses a provider and regions, the infrastructure for the control plane, the first country and the edge can be planned; a release can be cut with signed images and keys in an HSM; any sign-in candidate can be checked against written requirements; the rehearsal can be run and its evidence kept.
- **Not built or not run yet:**
  - nothing has been applied to a real cloud account; the provider's behaviour is proven against mocked providers only;
  - the adapter's image digest; the web applications switching host on a 421; a private staff edge, its WAF and certificates; automatic rebuilding of replicas after a failover;
  - the release workflow on GitHub, a real HSM or key service, and admission in a real cluster;
  - a deployed production identity provider; security-key sign-in and the password reset tested end to end;
  - testing on real devices;
  - production backup, failover and tenant-exit procedures for the rehearsal's hooks (until then those steps report "not available");
  - the first external penetration test.

## Owner decisions still open

1. The cloud provider and regions, the initial writer region, host names and DNS zones, and the cloud accounts for each plane.
2. The production identity provider, where staff sign-in runs and who administers it, whether customers may register themselves, event retention and sign-in languages, and whether the first country needs its national provider.
3. The HSM product, the cosign key service and the holders of every signing key; the release registry.
4. The first launch country and pilot customer, and which deployment models are offered at launch.
5. The penetration-testing firm and the test window.
6. The partner policy when cover lapses, and the notice period.
7. Real devices or a device farm for the checklist.

## Alternatives considered

- **Choosing a provider now to build faster:** rejected; the provider, regions and identity provider are the owner's decisions, and contracts let one reference implementation stand in until they are made.
- **Automatic control-plane promotion:** rejected for now; an operator-confirmed promotion cannot create two writers during a network partition.
- **Copying the API's token rules into the conformance checker:** rejected; the checker runs the API's own verifier, so the two cannot drift.
- **Counting missing infrastructure as a rehearsal pass:** rejected; "not available" keeps the outcome honest.

## References

- [12 Roadmap](../12-roadmap.md) §2.2 (M16, D-30); [10 Deployment and infrastructure](../10-deployment-infrastructure.md); [23 Operations](../23-operations.md); [08 Security](../08-security.md) §4.1
- [ADR-0035](0035-hybrid-infrastructure-and-sovereign-delivery.md) to [ADR-0040](0040-global-scale-and-partner-ecosystem.md)
- [infra/README.md](../../../infra/README.md); [docs/identity](../../identity/README.md); [docs/device-testing](../../device-testing/README.md); [tools/rehearsal](../../../tools/rehearsal/README.md); [tools/supply-chain/DRY-RUN.md](../../../tools/supply-chain/DRY-RUN.md); [docs/certification/penetration-test-1-engagement.md](../../certification/penetration-test-1-engagement.md)
