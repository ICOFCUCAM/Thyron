# THYRON infrastructure

Infrastructure as code for milestone M10 (hybrid infrastructure). Terraform
provisions each deployment; Kubernetes runs the workloads (specification 10,
section 1.1). The first launch is US-hosted, so the reference implementation
is on AWS. The contract every deployment must meet is provider-neutral.

This directory is not a running system: values in it are placeholders
(accounts `111111111111` and so on, host names ending in `.invalid`,
documentation address ranges). Nothing secret is stored here.

## Layout

```
infra/
  terraform/
    modules/
      deployment-contract/   provider-neutral: residency, keys and access rules; emits the registration
      aws/
        kms/                 THYRON-managed, customer-imported (BYOK) or customer-provided keys
        network/             public ingress, private application and isolated data tiers
        kubernetes/          EKS, private API endpoint, encrypted Secrets, NetworkPolicy enforcement
        postgres/            PostgreSQL 16, primary and standby, PITR replicated to the backup region
        object-storage/      versioned content bucket, write-once evidence bucket, replicas
        redis/               primary and replicas across zones, TLS, encrypted
        observability/       log groups, metrics workspace, alert topic
        data-plane/          the above composed into one data plane
        link-service/        hybrid Plane A: PrivateLink service in front of the mTLS gateway
        link-endpoint/       hybrid Plane B: interface endpoint, outbound only
    deployments/             one stack per technical mode
      shared_cloud/  dedicated_cloud/  private/  hybrid/plane_a/  hybrid/plane_b/
      */example/             a root module to copy for each customer deployment
    environments/            THYRON's own shared cloud: dev, staging, prod
  k8s/
    base/                    namespace, policies, API, workers, web application, migration Job, external secrets
    overlays/                shared-cloud-{dev,staging,prod}, dedicated-cloud, private,
                             hybrid-plane-a, hybrid-plane-b, on-premises (M14: the customer's
                             own Kubernetes, no cloud service; README inside),
                             control-plane-region-{a,b} (M15: the global control plane, one per region)
    platform/                cluster-wide add-ons THYRON configures: prometheus-adapter (worker queue metrics)
    components/              opt-in pieces an overlay adds as a resource: global-admin;
                             image-signatures (M15: Kyverno admission of signed, attested
                             THYRON images by digest, checked offline) and image-signatures-keyless
                             (shared cloud only); README inside
  migrate/migrate.sh         migration runner used by the Job
  docker/migrate.Dockerfile  migration image (PostgreSQL 16 client and the migrations)
  web/                       web application image: unprivileged nginx, runtime configuration, strict headers
  tools/                     policy checks, Kustomize renderer, registration helper, rollout
```

The API image is built by `services/core-api/Dockerfile` from the repository
root. Workers use the same image. Every base image is pinned by tag and
digest (rule K18). Release images are built reproducibly, with an SBOM and
SLSA provenance, and signed by `.github/workflows/release-images.yml`
([`tools/supply-chain`](../tools/supply-chain/README.md)); a site can require
signed images at admission with `k8s/components/image-signatures`.

## Web applications

`infra/web/Dockerfile` packages one built web application (`--build-arg
APP_DIST=apps/<app>/dist`) with an unprivileged nginx (user 101). The image
holds nothing deployment-specific: at start, `infra/web/start.sh` reads

| Variable | Meaning |
|---|---|
| `THYRON_API_BASE_URL` | the API, ending in `/api/v1` (required) |
| `THYRON_OIDC_ISSUER` | the identity provider's issuer (required) |
| `THYRON_OIDC_CLIENT_ID` | this application's public client id (required) |
| `THYRON_OIDC_AUDIENCE`, `THYRON_OIDC_SCOPES`, `THYRON_OIDC_REDIRECT_URI`, `THYRON_OIDC_POST_LOGOUT_REDIRECT_URI`, `THYRON_OIDC_MFA_ACR_VALUES` | optional, as the identity provider needs |
| `THYRON_CSP_CONNECT_EXTRA` | further origins the app may call (for example a token endpoint on another host) |

checks them (https only, except loopback addresses for local development;
no quotes, credentials or fragments), writes `/config.json` for the
application (keys `apiBaseUrl`, `issuer`, `clientId` and the optional ones,
as `@thyron/web-core` reads them) and builds the Content-Security-Policy
from the same values, so one image serves every country, customer and
identity provider.

Headers on every response: `Content-Security-Policy` (`default-src 'self'`,
scripts and styles from the application's own origin only, no inline script,
`connect-src` limited to the application, the API and the identity
provider, `frame-ancestors 'none'`, `base-uri 'none'`, `object-src 'none'`),
`Strict-Transport-Security` (two years, subdomains; preload is a per-domain
decision), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
`Referrer-Policy: no-referrer`, `Permissions-Policy` (camera, microphone,
geolocation, payment and other device features off),
`Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy`
`same-origin`. Caching: `/assets/*` (content-hashed build output) one year,
immutable; `index.html` and client-side routes `no-cache`; `/config.json`
`no-store`. Only `GET` and `HEAD` are served; `/healthz` answers probes.
The root file system is read-only; only `/tmp` is written (rendered
configuration and nginx's temporary files).

The API allows browser calls only from the origins in `WEB_ALLOWED_ORIGINS`
(core-api configuration, set by each overlay to the web address).

## Identity providers

Each data plane trusts one customer identity provider (core-api `OIDC_*`) and the global control plane THYRON's staff identity provider (`PLATFORM_OIDC_*`); the web images name theirs in `THYRON_OIDC_*`. The production product is an open owner decision: nothing here deploys one. For candidates, [docs/identity](../docs/identity/README.md) has the requirements, the guides and how to check one with `tools/idp-conformance`. `infra/identity/keycloak` writes production realm templates for the self-hosted Keycloak candidate (a reference, not a choice), without users, hardened beyond the test site's (`infra/test-site/id`, synthetic users, file database, for the test site only). The customer identity provider runs where the tenants' data is, one per data plane region, so identity data follows the national environment's residency; the staff one runs with the global control plane.

## Technical modes

| Mode | Stack | Who applies it | Keys | THYRON access |
|---|---|---|---|---|
| `shared_cloud` | `deployments/shared_cloud` (roots in `environments/`) | THYRON | THYRON-managed only | Just-in-time roles |
| `dedicated_cloud` | `deployments/dedicated_cloud` | THYRON, in an account per customer | THYRON-managed, or customer keys if contracted | Just-in-time roles |
| `private` | `deployments/private` | The customer, in its own account, with its own credentials | Customer keys by default | None: the stack refuses any administrator role in a THYRON account and refuses to run in one |
| `hybrid` | `deployments/hybrid/plane_a` and `deployments/hybrid/plane_b` | Plane A: THYRON. Plane B: the customer | Plane B: customer keys (required) | Plane A cannot reach Plane B |

Hybrid follows specification 10, section 2:

- **Plane A** (THYRON control plane) holds no customer data store. Its stack
  adds one PrivateLink endpoint service for the customer, which only the
  customer's Plane B account may connect to. The load balancer passes TLS
  through to the hybrid link gateway (`services/hybrid-link`, overlay file
  `hybrid-plane-a/link-gateway.yaml`, namespace `thyron-link`, port 8443),
  which requires a client certificate from THYRON's private link CA (mutual
  TLS) and records heartbeats through the API with its own service account.
- **Plane B** (customer private data plane) is a complete data plane in the
  customer's account: database, storage, Redis, cluster and workers, with
  customer-controlled keys. Its only path to Plane A is an interface endpoint
  that the link agent (`hybrid-plane-b/link-agent.yaml`, no port, no ingress)
  opens outbound; no other Plane B workload may reach it. PrivateLink carries connections in one
  direction only, there is no peering or transit gateway, and the Plane B
  overlay admits no ingress from address ranges.

The private and Plane B overlays point the secret store at the customer's own
Vault. The cluster API endpoint is private in both.

## Locations, keys and refusals

Each stack takes separate inputs for the five kinds of location in
`commercial.deployment_registrations`:

| Input | Registration column | Checked against |
|---|---|---|
| `data_storage_locations` | `data_storage_locations` | `allowed_data_locations`; must include the primary region |
| `processing_locations` | `processing_locations` | `allowed_processing_locations`; must include the primary region |
| `backup_locations` | `backup_locations` | `allowed_backup_locations`; must include the backup region |
| `access_locations` | `access_locations` | `allowed_access_locations` |
| `ai_processing_locations` | `ai_processing_locations` | `allowed_ai_processing_locations` (the national environment's `ai_processing_regions`) |

The `allowed_*` lists come from the contract and the jurisdiction profile.
Locations use the same vocabulary as the national configuration's regions
(lower-case letters, digits and hyphens; on AWS, the region code).

`terraform plan` stops with an error, before anything is created, when:

- any location is outside its allowed list;
- the AWS provider's region is not a declared data and processing location,
  or the backup provider's region is not a declared backup location (checked
  in the stack, and again in the database and storage modules);
- a vendor-operated deployment keeps no backup outside its data locations;
- `customer_managed_keys_required` is true but no customer key is given;
- the shared cloud is given customer keys (one shared database cannot use
  per-customer keys), or a hybrid Plane B has none;
- a shared-cloud stack is given a tenant, or a single-customer stack lacks one;
- a private deployment would give THYRON standing access, or runs in a THYRON account;
- Plane A and Plane B are in the same account.

`modules/deployment-contract/tests/contract.tftest.hcl` proves these
refusals with `terraform test`; it needs no cloud provider.

## Registering a deployment from its outputs

Every stack (and Plane B for hybrid) outputs `deployment_registration`, an
object whose keys are exactly the columns of
`commercial.deployment_registrations` that a deployment determines (`id` and
`registered_at` are set by the database):

```
tenant_id, licence_id, deployment_model, technical_mode, global_deployment_id,
data_storage_locations, processing_locations, backup_locations,
access_locations, ai_processing_locations, customer_managed_keys
```

`deployment_model` follows from the technical mode (ADR-0006), so the
table's check always holds. `customer_managed_keys` is true exactly when the
stack uses customer keys. To register:

```bash
terraform output -json deployment_registration \
  | python3 -I infra/tools/registration_sql.py > register.sql
# For the shared cloud, once per tenant onboarded:
#   ... | python3 -I infra/tools/registration_sql.py --tenant-id <uuid> --licence-id <uuid>
```

THYRON commercial administration runs the statement (`thyron_commercial_admin`
is the only role that writes commercial records). The policy check compares
the output's keys with the table definition in migration 0004, so a new
column cannot be missed.

## Environments

`environments/dev`, `staging` and `prod` are THYRON's shared cloud. Each has
its own AWS account (`allowed_account_ids` on every provider), its own state
bucket and lock table in that account (`backend.hcl`), and its own deploy
role. Initialise with `terraform init -backend-config=backend.hcl`.
Development turns off the database standby and runs fewer replicas; staging
and production use the full sizing. Customer deployments copy the matching
`deployments/*/example` root, which keeps its state in the customer's
deployment account.

## Kubernetes

The base runs in namespace `thyron`:

- **Policies.** Default deny for ingress and egress, then allow lists: DNS;
  PostgreSQL to the data-tier ranges only (each overlay sets them from the
  Terraform output `data_subnet_cidrs`); the OpenTelemetry collector; HTTPS
  to public addresses (private ranges and the metadata address excluded);
  API ingress from the ingress controller's namespace (label
  `thyron.io/role=ingress`) only. Plane B keeps public HTTPS for workers
  (platform connectors) and reaches Plane A through the link endpoint.
- **Pods.** Restricted Pod Security enforced on the namespace; non-root
  numeric users, read-only root file systems, all capabilities dropped,
  RuntimeDefault seccomp, no service account tokens, requests and limits on
  every container.
- **API** (`core-api`): 3 to 5 replicas by CPU and memory (development 2 to
  3), rolling updates with `maxUnavailable: 0`, a disruption budget of 2,
  startup and liveness probes on `/health/live` and readiness on
  `/health/ready`.
- **Web application** (`web`): the image above with `web-config` as its
  environment (each overlay sets the API and issuer); 2 to 3 replicas
  (spec 10, section 4), a disruption budget of 1, probes on `/healthz`,
  ingress from the ingress controller's namespace only and no egress beyond
  DNS, an `emptyDir` on `/tmp`.
- **Workers** (`worker`): the same image, running the AI, publishing and
  monitoring runners; 2 to 20 replicas, scaled on queue depth (below). Only
  workers get the AI provider settings and key.
- **Metrics.** The API and the workers serve Prometheus metrics on port
  9464 (`METRICS_PORT`), reachable only from the namespace labelled
  `thyron.io/role=observability` (policy `allow-metrics-scrape`); the
  catalogue is `infra/monitoring/METRICS.md`.
- **Migrations.** Job `db-migrate` runs `infra/migrate/migrate.sh` before
  the application rolls. `infra/tools/rollout.sh` applies everything except
  `thyron.io/phase=app`, waits for the Job, then applies the application.
  The runner holds an advisory lock, applies each pending migration in one
  transaction, records it with its SHA-256 in `thyron_migrations.applied`,
  and refuses a migration that changed after it was applied.
- **Secrets.** Only ExternalSecrets (External Secrets Operator) appear; the
  values live in the deployment's secret store (AWS Secrets Manager, or the
  customer's Vault for private and Plane B).

### Queue-based worker autoscaling (M15)

The workers read the depth of each queue every `QUEUE_METRICS_INTERVAL_MS`
(15 s) through `security.queue_depths()` (migration 0031, workers' login
only) and publish `thyron_queue_depth{queue}` for publishing, AI tasks,
takedowns, monitoring collection and data exports. The worker
HorizontalPodAutoscaler (`base/worker.yaml`) scales on each queue as an
External metric through the Prometheus adapter
(`platform/prometheus-adapter/adapter-config.yaml`, rule
`max by (queue)` over 2 minutes), aiming at no more than two due items per
worker (specification 23, section 8), with CPU (70%) and memory (80%) as a
floor:

| Setting | Value | Why |
|---|---|---|
| Replicas | 2 to 20 | Two keep the queues served through a node loss. Each worker holds up to 3 workers' connections and up to `DATABASE_POOL_MAX` application connections, so 20 workers can hold 260 at the default of 10: check the database's `max_connections` (or a pooler) before raising the maximum |
| Scale up | at once, by up to 4 pods or 100% a minute | A publishing burst is served within minutes |
| Scale down | after 10 minutes below target, 1 pod each 2 minutes | No flapping; a worker leaving is never in the middle of a long job of a busy queue |
| Shutdown | `WORKER_SHUTDOWN_GRACE_MS` 150 s, termination grace 180 s | A worker asked to stop takes no new work, finishes the job in hand, then exits; the last 30 s record the outcome |

Without the adapter the External metrics are missing and the autoscaler
falls back on CPU and memory; alert THY-MON-25 fires when the depths are not
read or the workers are at their maximum with a backlog. Installing the
adapter (the cluster's Prometheus and `prometheus-adapter` with this rule
file) is a platform step outside these manifests.

### Regions and the global control plane (M15)

Each country's national environment has one data region
(`national.environments.data_region`) and, when THYRON operates it, a
deployment (`global.deployments`) in that region. A plane says what it is in
`core-api-config`:

- **Data plane** (`THYRON_PLANE=data`, every overlay except the two below):
  serves only tenants whose national environment has `THYRON_REGION` as its
  data region and, when `THYRON_DEPLOYMENT_CODE` is set, runs on that
  deployment. Any other tenant is answered 421 (`residency.wrong_region`,
  header `Thyron-Home-Region`) before any of its data is read, and a tenant
  whose environment has no data region is refused too. The workers refuse to
  start unless the deployment is registered, active and in `THYRON_REGION`,
  and report tenants stored here but homed elsewhere (THY-MON-23). A data
  plane takes no part in the control plane's multi-region operation: nothing
  in its overlay names another region, its backup copies go only to the
  backup locations its registration allows (checked by the deployment
  contract, above), and recovering a data plane is a restore into an allowed
  location, never a routing change that serves its tenants from elsewhere.
- **Global control plane** (`THYRON_PLANE=control`,
  `overlays/control-plane-region-a` and `-b`): the staff console
  (`components/global-admin`, staff identity provider) and the global
  registries, run active in every region of `CONTROL_PLANE_REGIONS`. It
  refuses every customer route (421 `residency.control_plane`) and runs no
  tenant work: no workers' login, no AI provider, no evidence bucket, no
  connector settings. Its API is stateless; its database holds the global
  registries only (no tenant data), with one writer and a replica in each
  other control-plane region. If a region is lost, the edge sends staff to
  the others and, if it held the writer, a replica is promoted (runbook
  `docs/runbooks/control-plane-region-down.md`, THY-MON-22).

`region-a`, `region-b`, the registries and the address ranges in the two
control-plane overlays are placeholders: which provider regions host the
control plane is an owner decision. The base sets `THYRON_REGION` to a
placeholder the API refuses, so an overlay that forgets it does not start.
The sovereign installer sets the on-premises site's region to the first
processing location of its registration.

Policy rules K15 (data planes) and K16 (the control plane, also across
overlays: the same region list everywhere and one overlay per region)
encode these rules; see the header of `tools/check_policies.py`.

Overlays use only `resources`, `images` and JSON 6902 `patches`, so
`infra/tools/render_kustomize.py` can render them where the kustomize binary
is not installed. CI renders with `kubectl kustomize` and with the Python
renderer and fails if they differ.

## Checks

| Check | Command |
|---|---|
| Format | `terraform fmt -check -recursive infra/terraform` |
| Validate | `terraform -chdir=<dir> init -backend=false && terraform -chdir=<dir> validate` for every directory with `.tf` files (CI) |
| Contract refusals | `terraform -chdir=infra/terraform/modules/deployment-contract test` |
| Manifests | `kubeconform -strict` on every rendered overlay and the prometheus-adapter rule file, Kubernetes 1.31, with the CRD catalogue for External Secrets |
| Policies | `python3 -I infra/tools/check_policies.py` (rules K1 to K18 and T1 to T7 in its header; M15 adds K15, regions and residency with queue-based worker autoscaling, K16, the global control plane, K17, the image signature admission policy and its offline key check, and K18, base images pinned by digest and the release workflow's reproducible, signed, attested builds) |
| Components | `kubeconform -strict` on each rendered component under `k8s/components`, with the CRD catalogue for Kyverno |
| Supply chain | `python3 -I tools/supply-chain/test_supply_chain.py` |
| Web server | `python3 -I infra/web/test_web_server.py` (needs nginx and envsubst; runtime configuration, headers, caching, refusals) |
| Policy tests | `python3 -I infra/tools/test_check_policies.py` |
| Keycloak realm templates | `python3 -I infra/identity/keycloak/test_make_production_realms.py` (the reference production templates, M16) |
| Migrations | `.github/workflows/infra.yml` runs the migration runner twice on PostgreSQL 16 as a non-superuser login |

All of these run in `.github/workflows/infra.yml`, with image builds for the
API, migration and web images (the web image is also started read-only and
its headers and `/config.json` checked).

## Not built yet

- **Evidence store on object lock: the remaining wiring.** The API now has an
  object-storage evidence backend (`EVIDENCE_STORE=s3`, required in
  production): it writes each object once to the versioned, object-locked
  evidence bucket in compliance mode, with an object legal hold when a legal
  hold covers the case, encrypted with the deployment key, and never deletes
  or overwrites. Still to do: each overlay sets the bucket, region, key and
  the two retention periods (Terraform's `evidence_store_settings` output
  gives the first three; the base ConfigMap holds placeholders the API
  refuses), and grants the API's and worker's service accounts S3 access to
  the evidence bucket (PutObject, GetObject, GetObjectVersion,
  GetObjectRetention, GetObjectLegalHold, no delete) and KMS use of the key;
  the evidence bucket needs a lifecycle rule that expires versions whose
  retention has ended (deletion after exit lists those objects as awaiting
  it); the shared `evidence-store` volume, used only by the development file
  store, can then be removed with the overlay patches that name it.
- **Separate API and worker roles in the code.** The API process also starts
  the publishing and monitoring runners; the manifests turn off only the AI
  runner in the API (`AI_PROVIDER=none`). A setting that chooses which
  runners start would let the API and worker Deployments run one role each.
- **Hybrid link, remaining parts.** The gateway, the private CA and the
  Plane B agent are built (`services/hybrid-link/README.md`). Not built: the
  registration of the gateway pods with the link service's target group
  (TargetGroupBinding or equivalent), the provisioning of the release volume
  (`link-releases`, storage class `thyron-releases`), and the platform in
  Plane B reading the cancellation list the agent writes. The address ranges
  in `link-gateway-ingress` (Plane A) and `allow-control-plane-link`
  (Plane B) are placeholders for the Terraform outputs. The API now has a
  control-plane mode (`THYRON_PLANE=control`, M15), but Plane A still runs
  as a data plane; whether it becomes a control-plane instance is open.
- **Multi-region control plane, the remaining parts** (M15). Not built:
  Terraform for the control-plane stacks (cluster, database writer and
  cross-region replicas per region), the global edge that routes staff to a
  healthy region and customers to their home region, and automated
  promotion of a replica. The control-plane overlays still contain the
  base's customer web application and workers (idle: one worker replica,
  no tenant work); a base without them would remove that.
- **The production identity provider.** Not chosen (owner decision) and not deployed: no manifests or Terraform for it, and the overlays' `OIDC_*` addresses are placeholders. Requirements, guides, the Keycloak realm templates and the conformance checker are in `docs/identity`, `infra/identity` and `tools/idp-conformance`.
- **Prometheus adapter installation.** Only its rule file is here
  (`k8s/platform/prometheus-adapter`).
- **Further web applications.** The `web` component serves one
  application; the agency portal and global administration need their own
  copies (name, image, client id), global administration only on the
  internal instance with the staff identity provider. The ingress (host
  names, TLS certificates) for the web address is not defined here.
- **Edge and in-cluster platform services:** WAF and API gateway, ingress
  controller, External Secrets Operator, OpenTelemetry collector, the AWS
  Load Balancer Controller and storage drivers are assumed, not installed.
- **Event streaming** (NATS JetStream, 3 nodes) and **search** (OpenSearch).
- **Redis authentication:** access is limited by security group and TLS;
  IAM or user-group authentication is not configured yet.
- **Database logins:** the application, worker and staff logins and their
  credentials in the secret store are created outside this code. The
  migration login must be able to create roles; on a managed PostgreSQL 16,
  the Job sets `createrole_self_grant=set,inherit` so later migrations can
  `SET ROLE thyron_owner`. A database created before the migration ledger
  existed needs one run with `MIGRATE_BASELINE=<last applied file>`.
- **A second cloud provider** (NFR-PO-05): only the contract module and the
  Kubernetes manifests are provider-neutral. On-premises Kubernetes has a
  reference overlay (`k8s/overlays/on-premises`, M14) and an installer
  (`tools/sovereign-install`); there is no Terraform for on-premises
  hardware, which the customer provisions.
- **Image signing and scanning** (offline release bundles, signing and
  licence files are built in `packages/release-tools`; monitoring rules and
  runbooks are in `infra/monitoring` and `docs/runbooks`),
  and the policy guardrails (service control policies) that keep data in
  the registered region (NFR-DRS-02).
- **Disaster-recovery automation:** backups and replicas exist; failover
  and restore runbooks and their tests (spec 23, section 7) do not.
