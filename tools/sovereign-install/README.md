# Sovereign installation kit (M14)

Installs THYRON on a private or sovereign site, offline, from a signed
release bundle (spec 10 §6.3–§6.4; ADR-0035 §8). It verifies everything with
`thyron-release` first and refuses on any failure, renders the Kubernetes
manifests for the site from the bundle's on-premises overlay
([`infra/k8s/overlays/on-premises`](../../infra/k8s/overlays/on-premises/README.md)),
loads the images into the site's registry, runs the migrations, invites the
customer's first administrator, and finishes with `thyron-release
verify-site` and an installation record.

Python 3 and PyYAML; `kubectl`, `skopeo` and `thyron-release` on the
installation host. Nothing is fetched from the internet.

```sh
python3 -I tools/sovereign-install/sovereign_install.py \
  --site site.json --bundle /media/thyron-2.1.0 --licence licence.signed.json \
  --trusted-keys trusted-keys.json --state /var/lib/thyron-install --out ./install-2.1.0 \
  --model-pack model-pack.signed.json --weights /srv/models/<pack> \
  --thyron-release '["node","/opt/thyron-kit/release-tools/cli.js"]' \
  --secrets-out ./first-administrator.json --dry-run
# review ./install-2.1.0 (overlay/, rendered/), then run again without --dry-run, with
export THYRON_SITE_ADMIN_TOKEN=...   # the site's own platform administrator, from the customer's staff identity provider
```

| Option | Meaning |
|---|---|
| `--site` | The site description (`thyron.site-description/1`, as `verify-site` reads it) with an `installation` block (below) |
| `--bundle` | The signed release bundle directory |
| `--licence` | The signed licence file |
| `--trusted-keys` | The trusted-keys file, delivered through a controlled channel separate from the bundle (KEY-CEREMONY.md) |
| `--state` | The site's installation state, kept between installations: the highest cancellation list accepted, the installed version, the first administrator's invitation, and every installation record |
| `--out` | Where the site overlay, the rendered manifests and the verify-site report are written |
| `--model-pack`, `--weights` | The signed model pack and the weights directory the inference server loads (required when `installation.ai` is set) |
| `--thyron-release` | The verifier: a program or a JSON list. It must come from the verification kit delivered with the trusted keys, **never from the bundle it verifies** |
| `--renderer` | `bundle` (default: the bundle's `tools/render_kustomize.py`, run only after the bundle verified) or `kubectl` (`kubectl kustomize`) |
| `--site-api`, `--site-ca` | The site API's base URL (default `https://<installation.hostname>`) and its CA |
| `--secrets-out` | File (mode 0600) for the first administrator's one-time invitation token; tokens are never printed or recorded |
| `--dry-run` | Verify, check and render into `--out`, print the plan; run nothing against the cluster, registry or API and write nothing to `--state` |
| `--at` | The time licences are checked at (rehearsals) |
| `--json` | Machine-readable output |

Exit status: 0 installed and verified, or a dry run with no refusal; 1
refused, a step failed, or `verify-site` failed; 2 usage error; 3 installed,
with `verify-site` items for people to review (anything not observed on
site is "review", never "pass").

## Steps

1. **Verify** with `thyron-release`: the bundle (signature, and no file
   added, missing or altered); its signed image attestation
   (`thyron-images.json`, M15: every image by digest, signed by a key trusted
   for the purpose `image`, with its SBOM, build provenance, cosign signature
   and attestations, matching the bundle's image components); the
   cancellation list it carries, against the
   highest list the site has accepted (`--state`); the licence, offline,
   against the bundle's version and that list; the model pack, the configured
   model and the weights on disk; and `verify-site` on the description alone,
   so a declaration that already fails is caught before anything changes.
2. **Check the site description** against the refusal list.
3. **Render**: `--out/overlay/kustomization.yaml` uses the bundle's
   on-premises overlay with the site's values (host, ingress class, identity
   provider, database and service address ranges, storage class, secret
   store, key management declaration, site CA, AI settings), and pins every
   image to the bundle's digest in the site's registry. The output is held to
   the bundle's own policy checks (its K rules), and every container image must
   be one of the bundle's. It is split into `rendered/10-foundation.yaml`
   (everything not labelled `thyron.io/phase=app`, including the migration
   Job) and `rendered/20-application.yaml`. With `"secrets":
   "customer_created"`, the `SecretStore` and `ExternalSecret` objects are
   left out.
4. **Load images** from the bundle into the site's registry:
   `skopeo copy --preserve-digests oci-archive:<bundle>/images/<name>.oci.tar docker://<registry>/<name>:<version>`,
   skipped when `skopeo inspect docker://<registry>/<name>@<digest>` already
   finds the digest. Other tools do the same job if the site prefers them
   (`crane push <archive> <registry>/<name>:<version>`, `oras cp`,
   `ctr images import` for a single node); the manifests always refer to the
   digest, so a wrong image cannot start. The image's cosign signature and
   attestations are loaded next to it
   (`oci-archive:<bundle>/signatures/<name>.sig.oci.tar` to
   `<registry>/<name>:sha256-<hex>.sig`, and `.att`), so a cluster with the
   admission policy (`infra/k8s/components/image-signatures`) can check them
   offline; skipped when the tag already exists.
5. **Prerequisites**: namespaces labelled `thyron.io/role=ingress` and
   `observability` (and `database` for in-cluster PostgreSQL, `inference`
   with AI); with customer-created Secrets, that each exists with its keys
   (key names only are listed; values are never read).
6. **Migrations**: the previous Job is removed, the foundations are applied,
   and the installer waits for Job `db-migrate` (30 minutes at most). When
   the Job of this exact image has already succeeded, the foundations are
   applied again (a no-op when unchanged) and the Job is kept.
7. **Application**: applied after the migrations only, then
   `rollout status` for `core-api`, `worker` and `web`.
8. **First administrator**: through the site's own API
   (`POST /api/v1/global/tenants`), authenticated as the site's own platform
   administrator from the customer's staff identity provider
   (`THYRON_SITE_ADMIN_TOKEN`), so no THYRON account or person is involved.
   It creates the customer, its root organisation and an owner invitation for
   `installation.first_administrator.email`, edition from the installation.
   The national configuration must be applied first
   ([`tools/pilot`](../pilot/README.md) `--national-config`, against the site
   API), and its environment id given. Skipped when the state records the
   invitation, or a customer of that name already exists.
9. **Verify the site and record**: `thyron-release verify-site` with the
   bundle, licence and cancellation list; the report goes to
   `--out/verify-site-report.json`, and the installation record
   (`thyron.installation-record/1`) to `--state/installations/`, with what was
   verified (bundle version, manifest SHA-256, signing key, cancellation list
   number, licence, model pack and weights digest), the SHA-256 of the
   rendered manifests and of the report, each step and its outcome, and who
   ran it. A failed run is recorded too.

Every step reads first and does only what is missing, so running the same
installation again changes nothing. A newer bundle is an upgrade through the
same steps; an older one is refused.

## Refusals

Nothing is changed when any of these applies (codes in `REFUSALS` in the
script):

| Code | When |
|---|---|
| `usage.site_invalid` | The description or its installation block is incomplete or malformed |
| `bundle.invalid` | The bundle does not verify |
| `bundle.incomplete` | It lacks the on-premises overlay, the renderer, the cancellation list, or an image (with digest and archive) for core-api, migrate or web |
| `images.unsigned` | The bundle has no signed image attestation (`thyron-images.json`) |
| `images.mismatch` | The image attestation does not verify: wrong, untrusted or wrong-purpose key; an image archive, SBOM, provenance or signature that differs from what was attested; a digest that differs from the bundle's component or that the archive does not hold; an image in the bundle that is not attested, or the other way round |
| `revocations.invalid` | The cancellation list does not verify |
| `revocations.older_than_recorded` | The list is older than one the site has accepted |
| `licence.invalid`, `licence.cancelled` | The licence does not verify, or the list suspends or terminates it |
| `licence.version_not_covered` | The bundle's version is outside the licensed version scope |
| `licence.in_grace` | The licence is in its grace period: no deployment goes live under it (ADR-0035) |
| `licence.site_mismatch` | The licence's deployment model or jurisdictions do not cover the site |
| `site.not_customer_operated` | The site is not private and customer-operated |
| `site.no_region` | The registration names no processing location; the first is the site's region (`THYRON_REGION`, M15), and the API serves only tenants whose national environment has it as data region |
| `site.declared_failure` | Sovereign edition: `verify-site` fails a declaration (for example a location outside the jurisdiction). Other editions: reported as a warning |
| `keys.customer_keys_missing` | Sovereign edition without customer-managed keys declared in the registration, a KMIP or Vault key manager, and a customer-held key for each of database, object storage, the vault and backups |
| `access.standing_vendor_access` | Standing vendor access is requested, or a grant without expiry is recorded |
| `ai.location_not_registered` | The inference server's location is not a registered AI processing location |
| `ai.model_pack_missing`, `ai.model_pack_invalid` | AI without a signed model pack, or a pack that does not verify, is for another model, or does not match the weights |
| `admin.vendor_address` | The first administrator's address is at a THYRON domain or one listed in `installation.vendor_domains` |
| `install.downgrade` | The bundle is older than the installed version |
| `render.policy` | The rendered manifests fail the bundle's policy checks or name an image outside the bundle |

## The bundle

A release bundle built for sovereign sites (`thyron-release bundle build`)
holds, besides `thyron-release.json` and its signature:

```
thyron-revocations.json          the current signed cancellation list
k8s/base/, k8s/overlays/on-premises/   from infra/k8s
tools/render_kustomize.py, tools/check_policies.py   from infra/tools
images/<name>.oci.tar            one OCI archive per image (core-api, migrate, web, hybrid-link)
thyron-images.json               the signed image attestation (thyron.image-attestation-file/1)
sbom/<name>.spdx.json            each image's SBOM
provenance/<name>.intoto.json    each image's build provenance (in-toto statement, SLSA v1)
signatures/<name>.sig.oci.tar, .att.oci.tar   each image's cosign signature and attestations
```

with one `image` component per archive (`image` the manifests' name, e.g.
`registry.example.invalid/thyron/core-api`, `image_digest` the image's
digest, `files` the archive). The release workflow
(`.github/workflows/release-images.yml`, [`tools/supply-chain`](../supply-chain/README.md))
builds the images, SBOMs, provenance and signatures and assembles the
unsigned attestation; it is signed at the ceremony
(`thyron-release images sign`) before `bundle build`. The workflow has not yet
run on GitHub Actions.

## The installation block

Added to the site description; `verify-site` ignores it. The example is
[`examples/site-description.json`](examples/site-description.json)
(placeholder values).

| Field | Meaning |
|---|---|
| `format` | `thyron.installation/1` |
| `edition` | The edition installed (the licence's) |
| `operator` | Who runs the installation (recorded) |
| `hostname`, `ingress_class`, `tls_secret` | The web and API address, the site's ingress class, the TLS Secret the customer issues |
| `registry` | The site registry and path, e.g. `registry.site.example/thyron` |
| `identity` | `issuer`, `jwks_uri`, `web_client_id` of the customer's identity provider |
| `credential_vault` | The Vault address for platform credentials (core-api `VAULT_ADDR`) |
| `database` | `mode` `external` (with `cidrs`) or `in_cluster` |
| `object_storage` | `endpoint`, `object_lock: true`, `evidence_storage_class` |
| `site_service_cidrs` | Address ranges of site services the API and workers reach on 443 |
| `secrets` | `external_secrets` (with `secret_store`: `vault_server`, `path`, `role`) or `customer_created` |
| `key_management` | `type` (`kmip` or `vault`), `endpoint`, `keys`: `{ purpose, reference, custodian }` for database, object_storage, vault, backups |
| `vendor_access` | `{ "standing": false }` |
| `ai` | Optional: `endpoint`, `model` (the model pack's), `location` (a registered AI location), `auth` |
| `first_administrator` | `email`, `legal_name`, `tenant_type`, `national_environment_id` |
| `site_ca_file` | Optional: PEM CA certificates for the secret store and the inference server |
| `vendor_domains` | Optional: e-mail domains refused for the first administrator |

## What people still do

The kit checks what software can check. People provide and confirm the rest:
the hardware and its placement; the cluster, its storage, ingress and
PostgreSQL; the key manager and the keys; the identity provider; the inference
server and the model pack's evaluation and approval; operators' clearance; the
legal review of the operator's exposure; and the certification or
accreditation the country requires ([docs/certification](../../docs/certification/README.md)).
`verify-site` marks each of these "review" until the site description records
it.

## Tests

`python3 -I tools/sovereign-install/test_sovereign_install.py` builds
`thyron-release` from `packages/release-tools`, signs bundles, licences,
cancellation lists, image attestations (over generated OCI archives) and
model packs with keys made at run time, and runs the
planning, every refusal, rendering, an installation against a fake executor
and its idempotent second run. No cluster is needed. With `KUBECONFORM` set
(or `kubeconform` on the path), the rendered manifests are also validated.
