# Image signature admission (M15)

A Kyverno `ClusterPolicy` (`thyron-signed-images`) that admits a Pod running a
THYRON image (`<registry>/.../thyron/<name>`) only when the image

- is referenced by digest (a tag is resolved to its digest and pinned:
  `verifyDigest`, `mutateDigest`);
- carries a cosign signature by THYRON's image-signing key;
- carries a signed SLSA v1 provenance attestation whose build type is
  `urn:thyron:build-type:release-images:v1` (THYRON's release workflow), and a
  signed SPDX SBOM attestation.

A second rule requires every container in the `thyron` and `thyron-link`
namespaces to be a THYRON image by digest, so nothing unsigned runs there
under another name. The policy fails closed (`failurePolicy: Fail`,
`Enforce`).

Verification is **offline**: only the public key is used; the Rekor
transparency log and certificate transparency are not consulted
(`rekor.ignoreTlog`, `ctlog.ignoreSCT`). It therefore works on a disconnected
sovereign or private site. The signatures and attestations travel in the
release bundle (`signatures/<name>.sig.oci.tar`, `.att.oci.tar`) and
[`tools/sovereign-install`](../../../../tools/sovereign-install/README.md)
loads them into the site's registry next to the images.

## Using it

The component is **opt-in**: no overlay includes it yet. Whether it becomes
mandatory for production overlays is an owner decision. To use it on a site:

1. Install Kyverno 1.12 or later (not part of THYRON's manifests).
2. Add `../../components/image-signatures` to the overlay's `resources`, and a
   patch that replaces `THYRON-IMAGE-SIGNING-PUBLIC-KEY-PLACEHOLDER` (three
   places) with THYRON's cosign public key in PEM. The key's SHA-256 is listed
   under `admission_keys` in the release's signed image attestation
   (`thyron-images.json`), so the site can check the key it was given against
   a document signed with THYRON's offline Ed25519 key
   ([KEY-CEREMONY](../../../../packages/release-tools/KEY-CEREMONY.md)).
3. `python3 -I infra/tools/check_policies.py` (rule K17) refuses an overlay
   that still holds the placeholder, that weakens the policy (Audit,
   fail-open, no digest, no attestations), or that adds keyless checks to a
   customer-operated or no-cloud overlay.

## Keyless (shared cloud only)

[`../image-signatures-keyless`](../image-signatures-keyless) additionally
requires the keyless signature the release workflow makes with its GitHub
OIDC identity, recorded in the public Rekor log. It needs the public Sigstore
services, so K17 refuses it in on-premises, private, sovereign and hybrid
Plane B overlays. Keyless signing is off unless the repository variable
`THYRON_KEYLESS_SIGNING` is `true`.

## Checks

```sh
python3 -I infra/tools/render_kustomize.py infra/k8s/components/image-signatures | kubeconform -strict -schema-location default \
  -schema-location 'https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json' -
python3 -I infra/tools/check_policies.py
```

The policy's behaviour in a real cluster (Kyverno admitting a signed image
and refusing an unsigned one) has not been tested in this repository; only
the manifest's schema and the K17 rules are.
