# Supply chain: signed release images with provenance (M15)

How THYRON's container images are built, described and signed, so that a
site can verify each image by digest, offline, with THYRON's own keys.

| Part | Where |
|---|---|
| Release workflow (build, SBOM, provenance, cosign signatures) | [`.github/workflows/release-images.yml`](../../.github/workflows/release-images.yml) |
| Helpers it runs (base image check, provenance, attestation assembly, reproducibility check) | [`supply_chain.py`](supply_chain.py), tests [`test_supply_chain.py`](test_supply_chain.py) |
| THYRON's signed image attestation (purpose `image`) | [`packages/release-tools`](../../packages/release-tools/README.md#signed-image-attestations) (`thyron-release images sign` / `images verify`) |
| Installer refusals | [`tools/sovereign-install`](../sovereign-install/README.md) (`images.unsigned`, `images.mismatch`) |
| Cluster admission | [`infra/k8s/components/image-signatures`](../../infra/k8s/components/image-signatures/README.md) (Kyverno) |
| Policy rules | [`infra/tools/check_policies.py`](../../infra/tools/check_policies.py) K17 (admission policy), K18 (pinned bases, reproducible signed builds) |

## The images

| Image | Dockerfile | Notes |
|---|---|---|
| `thyron/core-api` | `services/core-api/Dockerfile` | Also runs the worker |
| `thyron/migrate` | `infra/docker/migrate.Dockerfile` | Database migrations |
| `thyron/web` | `infra/web/Dockerfile` | Client portal, built first with Node |
| `thyron/hybrid-link` | `services/hybrid-link/Dockerfile` | Hybrid Plane A–B link |

## What the workflow does

On a tag `v<release>`, or by hand for an existing tag:

1. Checks every base image and the Dockerfile frontend are pinned by tag and
   digest (`supply_chain.py bases`; K18).
2. Builds each image for `linux/amd64` with BuildKit, `SOURCE_DATE_EPOCH` set
   to the commit time and `rewrite-timestamp=true`, without BuildKit's own
   provenance and SBOM (so the digest depends only on the inputs), and pushes
   it to the registry in `vars.THYRON_RELEASE_REGISTRY`.
3. **Reproducibility:** builds it again without cache to an OCI archive and
   refuses the release if the digest differs (`supply_chain.py same-digest`).
4. Writes the SBOM (SPDX JSON, syft pinned by SHA-256) and the build
   provenance (in-toto statement v1, SLSA provenance v1 predicate with the
   source commit and the base images by digest as resolved dependencies).
5. Signs the image and attests the provenance and SBOM with cosign (pinned by
   SHA-256), using a key held in a key management service
   (`secrets.THYRON_COSIGN_KEY_REF`, a KMS URI, never a key file), with no
   transparency log upload; and verifies them offline. Optionally
   (`vars.THYRON_KEYLESS_SIGNING == 'true'`) also signs keyless for the shared
   cloud.
6. Exports the image, its signature and its attestations as OCI archives and
   assembles the **unsigned** image attestation (`thyron.image-attestation/1`)
   and the bundle components, as the artifact `release-images-<release>`.

The attestation is then signed **offline at the signing ceremony** with
THYRON's Ed25519 key of purpose `image`
(`thyron-release images sign --base DIR`), and the files go into the release
bundle with `thyron-release bundle build`. CI never holds THYRON's Ed25519
keys.

## Refreshing a pinned base image

Base images are pinned by tag and digest and are changed only deliberately:

1. Choose the new tag (a supported release of the same image).
2. Resolve its digest for the multi-platform index, for example
   `docker buildx imagetools inspect node:<tag>` (the `Digest:` line), or
   `skopeo inspect --raw docker://docker.io/library/node:<tag> | sha256sum`.
3. Replace `name:tag@sha256:…` in the Dockerfile, and the comment's date.
4. Run `python3 -I tools/supply-chain/supply_chain.py bases <Dockerfile>` and
   `python3 -I infra/tools/check_policies.py`, then the image's tests.
5. The change is reviewed like code; the release's SBOM and provenance record
   the new digest.

## Ready to run (M16)

- Every third-party action in the workflow is pinned by full commit SHA, with
  its version in a comment (policy K18 refuses a tag or branch reference).
  The SHAs are those of the latest release of each action's major version
  when pinned (2026-12-23), resolved from the actions' public repositories;
  each major tag pointed at the same commit. Refresh them deliberately, like
  base images: resolve the new tag's commit with
  `git ls-remote --tags https://github.com/<owner>/<repo> 'refs/tags/<tag>*'`
  (the `^{}` line for an annotated tag) and review the action's changes.
- cosign and syft are downloaded by version and refused unless their SHA-256
  matches the pins in the workflow (checked again on 2026-12-23).
- Both builds of each image run without cache, so a layer cached earlier,
  with file times before `SOURCE_DATE_EPOCH`, cannot make the release
  differ from its rebuild (found by the local rehearsal).
- What the owner must set before the first run, and the decisions it waits
  for, are in [KEY-CEREMONY.md §8](../../packages/release-tools/KEY-CEREMONY.md#8-the-release-workflows-part).

## Local rehearsal

[`rehearse-release.sh`](rehearse-release.sh) runs the workflow's steps, the
signing ceremony and a site's offline checks on one machine, with test keys
made at run time (cosign key file; Ed25519 keys in SoftHSM with `--hsm
softhsm`), against a local registry:

```sh
docker run -d --name thyron-registry -p 127.0.0.1:5000:5000 registry:2
tools/supply-chain/rehearse-release.sh --work /tmp/thyron-rehearsal --registry localhost:5000/thyron-rehearsal --hsm softhsm
```

It needs docker with buildx, syft, cosign, skopeo, node with the workspace
installed, python3 with PyYAML, and for `--hsm softhsm` SoftHSM and OpenSC.
The last run and what it could not cover are in [DRY-RUN.md](DRY-RUN.md).

## Not verified in this repository

The workflow has not run on GitHub Actions; cosign with a real key service
and Kyverno admission in a real cluster are untested here. Reproducibility
has been shown locally (each image built twice without cache gives the same
digest), not yet on a GitHub runner, and not across two different machines.
Images are built for one platform (`linux/amd64`).

## Tests

```sh
python3 -I tools/supply-chain/test_supply_chain.py
```
