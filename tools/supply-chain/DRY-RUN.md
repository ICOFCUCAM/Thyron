# Signed release: local dry run (M16)

A local end-to-end rehearsal of a signed THYRON release, with test keys only,
run with [`rehearse-release.sh`](rehearse-release.sh). It is evidence that the
pipeline's steps work together; it is **not** a release, and no key, registry
or site in it is THYRON's. Re-run it after any change to the release workflow,
the supply-chain helpers, `thyron-release` or the installer.

## Run of 2026-12-23

| Item | Value |
|---|---|
| Commit | `f6da8e91751192cdda6c76ceb2f1eceb2ce1e588`, clean working tree (`SOURCE_DATE_EPOCH` 1798016701, the commit time) |
| Release version | `0.16.0-rehearsal.1` (local only) |
| Registry | a local `registry:2` on the loopback address |
| Tools | Docker Engine 29.9.3 with buildx 0.39.0 (docker driver); syft 1.18.1 and cosign 2.4.1, downloaded and checked against the SHA-256 pins in the workflow (both matched); skopeo 1.13.3; SoftHSM 2.6.1 with OpenSC 0.25 `pkcs11-tool`; Node 22 |
| Keys | cosign: a password-protected test key file. THYRON Ed25519: one key per purpose (`release`, `licence`, `revocation`, `model_pack`, `image`) generated inside a SoftHSM token, sensitive and never extractable; signing with `--require-hardware`. The trusted-keys file trusts each key for its own purpose only |
| Duration | about 1 min 40 s |
| Result | **every step passed** (exit 0) |

### Steps and results

| # | Step (workflow or ceremony equivalent) | Result |
|---|---|---|
| 1 | Base images and the Dockerfile frontend pinned by tag and digest (`supply_chain.py bases`, K18), for all four images | passed |
| 2 | Build without cache, push to the registry (`--provenance=false --sbom=false`, `rewrite-timestamp=true`) | passed, 4 images |
| 3 | Rebuild without cache to an OCI archive; same digest required (`supply_chain.py same-digest`) | **reproducible**, 4 of 4 |
| 4 | SPDX SBOM with syft from the registry | passed: core-api 217 packages, migrate 151, web 72, hybrid-link 14 |
| 5 | SLSA v1 provenance (in-toto v1 statement, base images as resolved dependencies) | passed, 4 |
| 6 | cosign signature and SLSA / SPDX attestations, no transparency log; verified with the public key only (`--insecure-ignore-tlog`) | passed, 4 |
| 7 | Image, signature and attestations exported as OCI archives (skopeo, digests preserved) | passed, 12 archives |
| 8 | Unsigned image attestation (`thyron.image-attestation/1`, the cosign public key's SHA-256 in `admission_keys`) and bundle components | passed, 4 images |
| 9 | Ceremony: image attestation signed in the HSM (`image`), cancellation list (`revocation`), bundle built and signed (`release`; 41 files, 4 components), test licence (`licence`), test model pack (`model_pack`) | passed |
| 10 | `thyron-release bundle verify --require-signed-images` | `VALID bundle 0.16.0-rehearsal.1: 41 files ...; 4 images signed with SBOM and provenance` |
| 11 | `thyron-release images verify --bundle` | `VALID images: core-api, hybrid-link, migrate, web` |
| 12 | Sovereign installer `--dry-run` with the example site description, the bundle, the licence, the model pack and its weights | no refusal; verified bundle, images, revocations, licence and model pack; 19 steps planned; manifests rendered |
| 13 | Rendered manifests checked with kubeconform (Kubernetes schemas and the CRD catalogue) | 28 and 12 resources valid, 0 invalid |
| 14 | Tampering: one byte added to one SBOM in a copy of the bundle | refused by `bundle verify` |

Digests of this run (local, not release digests):

| Image | Digest |
|---|---|
| core-api | `sha256:1be0c01df47f799daffb91bba52fcb2808b60d5fef3fdae092374419ef754fd1` |
| migrate | `sha256:675405b460cf8a0da6d2f8d8fb8abec058bc767c9fc0a62965368987c2caf0f6` |
| hybrid-link | `sha256:3861eb6212fee77353d7d03ab086d049e90f7724a0f9ce7ba878af346cf318cc` |
| web | `sha256:7010e0b1e02dbb8dd68985ed3fa4ac29b6997ea03403a62a0e5b1667a854f302` |

### Found and fixed by the dry run

The first attempt refused core-api as **not reproducible**: the first build
reused a build-stage layer cached by an earlier build on the same machine,
made before `SOURCE_DATE_EPOCH`, whose file times `rewrite-timestamp` does
not change (it only lowers later times). Both builds in the workflow and in
the rehearsal now run with `--no-cache`. On a fresh GitHub runner the cache
is empty, so the workflow would usually have passed, but a release must not
depend on that.

### Deviations from a real release

- **Build network.** The rehearsal machine reaches package registries only
  through a proxy with its own CA, so core-api and hybrid-link were built
  from a copy of their Dockerfiles with the CA added to the Node build stage
  (`--dockerfile-filter`), and with the proxy passed as build arguments. Their
  digests therefore differ from what a clean build of the same commit gives;
  migrate and web were built from the unchanged Dockerfiles. Reproducibility
  was shown for the filtered builds on one machine.
- **Keys.** A cosign key file instead of a key management service
  (`THYRON_COSIGN_KEY_REF`); SoftHSM instead of the production HSM; test
  keys generated during the run and discarded.
- **No keyless signature** (shared cloud only, needs the public Sigstore
  services and the workflow's identity).
- **Provenance identities** name the local run (`urn:thyron:local-rehearsal:...`)
  instead of the GitHub workflow and run.
- **Installer**: dry run only, against the example site description; no
  cluster, registry or API was touched, and Kyverno admission of the signed
  images in a cluster was not exercised.
- **Not covered**: the `deletion` purpose is not part of a release bundle; it
  is signed inside SoftHSM by the release-tools tests
  (`packages/release-tools/test/hsm-purposes.test.ts`), with the other five.

### Still to do on real infrastructure (M16)

1. Run the workflow on GitHub Actions on a release-candidate tag, with the
   release registry and the cosign key service the owner chooses.
2. Compare a second build on another machine with the workflow's digests.
3. Sign the attestation and bundle at a real ceremony with the chosen HSM
   (KEY-CEREMONY.md).
4. Install the bundle on a real cluster with the admission component, and
   confirm an unsigned image is refused (THY-MON-28).
