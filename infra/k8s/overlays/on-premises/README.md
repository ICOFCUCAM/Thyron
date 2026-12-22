# On-premises reference overlay (M14, NFR-PO-05)

THYRON on the customer's own Kubernetes, in its own data centre, with no
cloud service assumed: the "second provider" option of NFR-PO-05, and the
basis of a sovereign installation (spec 10 §6.3–§6.4). The customer, or its
certified in-country partner, operates it. Nothing in it gives THYRON access.

`tools/sovereign-install` renders this overlay from a site description and
replaces every placeholder; this directory is the reference it starts from.
Placeholders: host names end in `.invalid`; address ranges are the
documentation ranges `198.51.100.0/24` and `203.0.113.0/24`.

The policy checks hold it to rules K1 to K13 (`infra/tools/check_policies.py`):
K11, no cloud service (no `LoadBalancer` Services, no cloud-provider
annotations, no cloud secret store, no image from a cloud registry, an
ingress class on every Ingress); K12, no vendor standing access; K13, the site
declaration, with customer-managed keys for the sovereign edition.

## What the customer provides

| Need | Requirement | Where it is set |
|---|---|---|
| Kubernetes | 1.31 or later; NetworkPolicy enforced by the CNI; Pod Security admission (the namespace enforces `restricted`); at least three nodes in separate failure domains labelled `topology.kubernetes.io/zone` | — |
| Ingress controller | Any controller, in a namespace labelled `thyron.io/role=ingress`; TLS with a certificate the customer issues into Secret `thyron-tls` | `ingress.yaml`: `ingressClassName`, host |
| PostgreSQL 16 | Customer-provided (an address range) or in-cluster (an operator in a namespace labelled `thyron.io/role=database`); TLS (`verify-full` with the CA in `database-ca`); storage encrypted with a customer key; continuous archiving and a second copy at the registered backup location | `allow-database`; secrets below |
| Object storage | S3-compatible endpoint on site with object lock in compliance mode, versioning, server-side encryption with the customer's key, and a replica at the backup location. Until the API writes evidence to object storage directly, the evidence volume must be a `ReadWriteMany` storage class with write-once behaviour (`site-evidence-worm`) | `evidence-store` PVC; `allow-site-services` |
| Key management | The customer's own: an HSM or key manager reached over KMIP, or a Vault-compatible transit or KMS engine. It holds the keys of the database, object storage, the secret store and backups. THYRON never holds them | `thyron-site`: `KEY_MANAGEMENT`, `KEY_MANAGEMENT_ENDPOINT` |
| Secret store | The customer's Vault (or another on-site store the External Secrets Operator supports), signing in with the `external-secrets-reader` service account; or Secrets the customer creates itself (below) | `SecretStore/thyron` |
| Identity provider | The customer's OIDC provider with multi-factor sign-in | `core-api-config`, `web-config` |
| Inference server | In the country, at a registered AI location, in a namespace labelled `thyron.io/role=inference`, port 8443, TLS from the site CA, bearer token; serving the model of a signed model pack | `worker-config`; `allow-inference`; services/core-api/docs/self-hosted-ai.md |
| Site CA | The CA certificates (public) that sign the secret store's and the inference server's certificates | ConfigMap `site-ca` |
| Image registry | A registry on site; images are loaded into it from the signed release bundle | `images` |
| Observability | An OpenTelemetry collector in a namespace labelled `thyron.io/role=observability` | base |
| Platform operators | External Secrets Operator (optional), the ingress controller, a storage driver, a PostgreSQL operator if in-cluster: installed and operated by the customer | — |

Workers' general HTTPS rule (from the base) reaches public addresses only,
for platform connectors. Site services on private addresses are listed in
`allow-site-services` (API and workers, port 443) and `allow-inference`
(workers only). A fully disconnected site removes public connectors and can
replace the base rule with an empty one.

## Secrets

Secret names and keys, whichever way they are created (nothing secret is in
these manifests):

| Secret | Keys | Used by |
|---|---|---|
| `core-api-secrets` | `DATABASE_URL`, `VAULT_TOKEN`, connector settings `CONNECTOR_<PLATFORM>_<FIELD>` | API |
| `worker-secrets` | `DATABASE_URL`, `WORKER_DATABASE_URL`, `VAULT_TOKEN`, `AI_SELF_HOSTED_TOKEN`, connector settings | workers |
| `migrate-secrets` | `PGHOST`, `PGDATABASE`, `PGUSER`, `PGPASSWORD` | migration Job |
| `database-ca` | `ca.pem` | API, workers, migration Job |
| `thyron-tls` | `tls.crt`, `tls.key` | ingress controller |

- **With the External Secrets Operator** (default): the remote keys are those
  of `infra/k8s/base/secrets.yaml` (`thyron/core-api`, `thyron/worker`,
  `thyron/worker-ai`, `thyron/connectors`, `thyron/migrate`,
  `thyron/database-ca`) in the customer's store.
- **Without it**: the customer creates the Secrets above in namespace
  `thyron` and applies the rendered manifests without the `SecretStore` and
  `ExternalSecret` objects. `tools/sovereign-install` does this when the site
  description says `"secrets": "customer_created"`, and checks that the
  Secrets exist (by name and key, never reading values) before it starts.

## Applying

Use `tools/sovereign-install` (it verifies the bundle and licence first).
By hand: render with `kubectl kustomize infra/k8s/overlays/on-premises`,
apply `thyron.io/phase=migrate`, wait for Job `db-migrate`, then apply the
rest (`infra/tools/rollout.sh`).
