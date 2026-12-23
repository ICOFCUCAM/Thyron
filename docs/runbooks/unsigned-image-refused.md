# Unsigned or unattested image refused

| Field | Value |
|---|---|
| Alert | `ThyronUnsignedImageRefused` (THY-MON-28) |
| Severity | SEV2 (major) |
| Routed to | Security on-call (24/7): security lead, then CISO |
| Rule file | [`infra/monitoring/rules/supply-chain.yaml`](../../infra/monitoring/rules/supply-chain.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the deployment's code in `global.deployments`), `region` and
`resource_namespace` (the Kubernetes namespace of the refused Pod). The
signal belongs to the deployment's cluster, not to one country.

## Symptom

The Kyverno policy `thyron-signed-images`
([`infra/k8s/components/image-signatures`](../../infra/k8s/components/image-signatures/README.md))
refused one or more Pods: a THYRON image (`.../thyron/<name>`) had no valid
cosign signature by THYRON's image-signing key, lacked its SLSA provenance or
SPDX SBOM attestation, or a container in the `thyron` or `thyron-link`
namespace was not a THYRON image referenced by digest.

## Impact

The refused image did not run. The workload it belongs to may be down or
degraded (a rollout stalls; replicas are not replaced). If the image was not
built by THYRON's release workflow, someone with access to the cluster or the
registry tried to run unreleased software: treat it as a possible
supply-chain compromise until shown otherwise.

## Severity

SEV2 (major). Page. Acknowledge within 15 minutes; respond within 1 hour (specification 23 §4 and §5.1). Declare an incident if the image is not a known THYRON release or a workload is down.

If customers are affected, the communications lead notifies them within 1 hour of declaring the incident (specification 23 §5.3).

## Immediate actions

1. Acknowledge. Do not disable or weaken the policy to "get the rollout through": that is exactly what an attacker needs.
2. Find what was refused (Diagnosis) and whether it is a THYRON release.
3. If it is not a THYRON release, or its digest is not in the release's signed image attestation: declare a SEV2 security incident, preserve the registry's image and the cluster's events and audit log, and find who deployed it.
4. If it is a THYRON release that should verify: keep the previous ReplicaSet running (roll back the Deployment: [rollback](rollback.md)) and continue with Diagnosis.

## Diagnosis

Replace `$NAMESPACE`, `$POD` and the other placeholders with the alert's labels
and what the commands show.

Refusals and their messages:

```sh
kubectl get events -n $NAMESPACE --field-selector reason=PolicyViolation --sort-by=.lastTimestamp | tail -20
kubectl get policyreport -n $NAMESPACE -o wide
kubectl describe replicaset -n $NAMESPACE | grep -A3 "admission webhook"
```

Is the digest a THYRON release? Compare it with the release's signed image
attestation (`thyron-images.json` in the bundle):

```sh
thyron-release images verify --bundle $BUNDLE --trusted-keys $TRUSTED_KEYS
```

Are the signature and attestations in the site's registry (a sovereign site
loads them from the bundle with `tools/sovereign-install`)?

```sh
skopeo inspect --format '{{.Digest}}' docker://$REGISTRY/thyron/$NAME:sha256-$HEX.sig
skopeo inspect --format '{{.Digest}}' docker://$REGISTRY/thyron/$NAME:sha256-$HEX.att
cosign verify --key $COSIGN_PUBLIC_KEY --insecure-ignore-tlog $REGISTRY/thyron/$NAME@sha256:$HEX
```

Common causes: the image was referenced by tag in a hand-made manifest; the
signature or attestation tags were not copied to the registry; the policy
holds a different cosign public key from the one listed in the attestation's
`admission_keys` (after a key rotation); the image was built outside the
release workflow.

## Escalation

Security lead at once; engineering lead for a broken release or rollout; the
key holders at Wankong Inc, the custodian of the signing keys (KEY-CEREMONY
§2), if the cosign key or the policy's public key is in question. For a customer-operated site, the customer's operator owns the
cluster and the registry: tell them through the support channel.

## Recovery

- Signature or attestation missing in the registry: copy them from the bundle (`skopeo copy --preserve-digests oci-archive:<bundle>/signatures/<name>.sig.oci.tar docker://$REGISTRY/thyron/$NAME:sha256-$HEX.sig`, and `.att`), then let the rollout continue.
- Wrong public key in the policy: correct the overlay patch with the key whose SHA-256 is in `admission_keys`; `check_policies.py` (K17) must pass.
- An image THYRON did not release: remove it from the registry after evidence is preserved; deploy the released digest.

## Post-incident

Record the cause and the refused digests in the incident. For an unknown image, the post-incident review covers how it reached the registry and the cluster, and who had the access. If a rotation caused it, update the key rotation procedure (KEY-CEREMONY §5).
