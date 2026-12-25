#!/usr/bin/env python3
"""Policy checks for THYRON infrastructure code.

Run from anywhere:  python3 -I infra/tools/check_policies.py
Exit status 0 when every invariant holds; 1 with one line per violation.

Kubernetes invariants (checked on every rendered overlay):
  K1  every namespace has a default-deny NetworkPolicy for ingress and egress
  K2  every namespace enforces the restricted Pod Security profile; every
      namespaced object belongs to a namespace declared in the overlay
  K3  no privileged pods: no privileged containers, host namespaces, host
      paths or added capabilities; privilege escalation off; all capabilities
      dropped; non-root; read-only root file system; RuntimeDefault seccomp
  K4  every container has CPU and memory requests and limits; images carry a
      tag or digest and never "latest"
  K5  no inline secrets: no Secret objects, no secret-like keys in ConfigMaps
      or literal env values, no credential-looking strings anywhere
  K6  Deployments roll with maxUnavailable 0, have a PodDisruptionBudget and
      a HorizontalPodAutoscaler; API 3-5 and web 2-3 replicas outside
      development; the API probes its health endpoints
  K7  the migration Job exists and is ordered before the application
  K8  ExternalSecrets use a SecretStore defined in the same overlay
  K9  hybrid Plane B admits no ingress from address ranges (only the
      ingress controller namespace), so Plane A cannot open connections
  K10 the web application (M13): a web Deployment exists, probes /healthz,
      accepts ingress only from the ingress controller namespace and has no
      egress beyond DNS; web-config names https API and issuer URLs and a
      client id; core-api's WEB_ALLOWED_ORIGINS lists bare https origins only
  K11 on-premises (M14, NFR-PO-05) assumes no cloud service: no Service of
      type LoadBalancer, no cloud-provider annotations, no cloud secret store,
      no image from a cloud registry; every Ingress names its ingress class
  K12 customer-operated overlays (private, hybrid Plane B, on-premises) give
      THYRON no standing access: no RoleBinding or ClusterRoleBinding to a
      User or Group, no service account or binding for vendor access, and
      the site declaration (ConfigMap thyron-site, where present) says
      VENDOR_STANDING_ACCESS "false"
  K13 the site declaration: required on-premises; a sovereign edition must
      declare customer-managed keys held in the customer's key management
      (kmip or vault) and a dedicated or private technical mode
  K14 the hybrid link (M14): Plane A runs link-gateway in a namespace labelled
      thyron.io/role=link-gateway, admitting ingress only on its TLS port 8443
      and its metrics port 9464 (from the observability namespace only); Plane B
      runs link-agent with no container ports, no Service and no ingress, its
      egress limited to DNS and TCP 443 to address ranges other than 0.0.0.0/0;
      the link's secrets are mounted only by the link workload they belong to
  K15 regions and residency (M15): every overlay names its plane
      (THYRON_PLANE data or control) and one region code (THYRON_REGION) in
      core-api-config. A data plane stays in its region: it lists no
      control-plane or failover regions, carries no staff settings and no
      staff console, names its deployment (THYRON_DEPLOYMENT_CODE) when THYRON
      operates it, keeps evidence (EVIDENCE_S3_REGION, once set) and its
      cloud secret store in its own region. The worker autoscales on the
      depth of every queue it drains (External metric thyron_queue_depth),
      scales down slowly, and its termination grace period covers
      WORKER_SHUTDOWN_GRACE_MS
  K16 the global control plane (M15): a control-plane overlay lists at least
      two distinct regions in CONTROL_PLANE_REGIONS, its own among them; it
      runs the staff console with https staff identity settings, holds no
      tenant work (AI_PROVIDER none, no evidence bucket, no workers' login, AI
      key or connector settings) and keeps its secret store in its region.
      Across the overlays, every control plane lists the same regions and
      there is exactly one control-plane overlay for each of them, so it runs
      active in every region it names. Since M16 the control plane runs the
      partner-expiry check with a login of its own: its worker secret holds
      PARTNER_EXPIRY_DATABASE_URL (a member of thyron_partner_expiry only,
      migration 0032), which no data plane holds
  K17 signed images (M15): the image-signature admission policy
      (infra/k8s/components/image-signatures, a Kyverno ClusterPolicy) exists
      and, wherever an image-verification policy appears (components and
      overlays), it is enforced and fails closed, covers every THYRON image
      (*/thyron/*), requires a signature, digest verification and digest
      pinning, and checks keys offline (no transparency or certificate log)
      with signed SLSA v1 provenance and SPDX SBOM attestations; keyless
      (public Sigstore) verification only in a component named *-keyless and
      never in a customer-operated or on-premises overlay; an overlay never
      holds the placeholder key
  K18 release image builds (M15): every release Dockerfile pins each base
      image by tag and digest (name:tag@sha256:...), and the release workflow
      (.github/workflows/release-images.yml) builds each of them reproducibly
      (SOURCE_DATE_EPOCH) and makes the SBOM, the provenance and the signatures
      of every one of them; every third-party action the release workflow uses
      is pinned by full commit SHA (M16)

  K19 the Prometheus adapter (M16, infra/k8s/platform/prometheus-adapter):
      it renders; its Deployment runs at least 2 hardened replicas (K3/K4
      apart from the service account token it needs) with a disruption budget,
      mounts the rule file where --config points and names --prometheus-url;
      its image is pinned by digest, or declared in annotation
      thyron.io/digest-pending, which is listed as pending and fails with
      --release; every External metric the worker autoscaler uses is served by
      an externalRules entry that maps namespaces and takes max by (queue);
      the APIService v1beta1.external.metrics.k8s.io points at the adapter's
      Service and port with TLS verified (a CA bundle, never
      insecureSkipTLSVerify); kube-system/horizontal-pod-autoscaler may read
      External metrics
  K20 the edge (M16, terraform/deployments/edge/example/routing.yaml): its
      control_plane_regions equal the overlays' CONTROL_PLANE_REGIONS, with
      one staff origin per region; health checks use /health/ready; a 421 is
      passed back (misdirected_requests pass_through); each data plane has one
      origin and no failover, matches a data-plane overlay's deployment code
      and region, and shares no host name with staff or another data plane;
      every control-plane overlay's WEB_ALLOWED_ORIGINS lists the staff host
      names

Reliability invariants (M22, checked on every rendered overlay):
  R1  every rolling Deployment has minReadySeconds of at least 5 and a
      progressDeadlineSeconds of 60-1800 (readiness gates for zero-downtime
      rollouts; infra/tools/rollout.sh and canary.py wait on them)
  R2  every CronJob names its timeZone, forbids concurrent runs and bounds
      its Job with activeDeadlineSeconds (the scheduled restore test)

Terraform invariants (checked on the source):
  T1  every deployment stack exports deployment_registration from the
      contract module, whose keys equal the columns of
      commercial.deployment_registrations (database/migrations/0004)
  T2  data, processing, backup, access and AI processing locations are
      separate variables in every stack, each passed to the contract and
      validated there against its own allowed list
  T3  the contract refuses missing customer keys when they are required
  T4  no route targets the data-tier route table
  T5  the hybrid Plane A stack holds no customer data stores
  T6  dev, staging and prod have separate state and separate accounts; every
      root module has a backend and pins allowed_account_ids
  T7  no literal credentials in Terraform
  T8  the global control plane (M16): deployments/control_plane passes every
      placement input (regions, region, writer, backup region; none with a
      default) through modules/control-plane-contract, which checks the list
      (at least two, own region and writer in it, equal to the overlays'
      CONTROL_PLANE_REGIONS), and takes its database role from it; the AWS
      reference builds the writer or a replica of the writer; there is
      exactly one example root per region of the overlays' list, each with
      that list, a backend and pinned accounts
  T9  the national data plane root (M16): country, deployment code, data and
      backup regions and the allowed lists are required inputs without
      defaults, passed through deployments/shared_cloud to the deployment
      contract, which validates them; provider regions come from inputs; the
      root has a backend and pinned accounts
  T10 the edge (M16): deployments/edge passes its routing through
      modules/edge-contract (readiness path, 421 passed back, one staff origin
      per control-plane region); the AWS reference health-checks over HTTPS,
      gates staff records on health with one answer per region, and gives
      each customer host one plain record (no routing policy or failover);
      the example root reads routing.yaml and has a backend and pinned accounts
  T11 Contabo (M19, D-37): deployments/control_plane_contabo meets T8's
      contract, placement and one-root-per-region rules;
      deployments/shared_cloud_contabo passes every location kind to the
      deployment contract as shared_cloud and checks its region, backup
      region and evidence store's location; environments/contabo/{dev,
      staging,prod} use it with separate state; in every Contabo directory no
      region variable has a default, no provider sets credentials, every
      server's region is var.contabo_region with no root password and
      ignores the changes that make Contabo reinstall it, and every bucket
      sets public_sharing = false
  T12 a second provider for backups (D-48, Hetzner): in every Hetzner
      directory no location or region variable has a default, the MinIO
      provider sets no credentials, every bucket is private and protected
      from destruction; deployments/shared_cloud_contabo refuses a copy
      target that is not its backup region and needs exactly one copy
"""
import os
import re
import sys

import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
INFRA = os.path.dirname(HERE)
REPO = os.path.dirname(INFRA)
sys.path.insert(0, HERE)
import render_kustomize  # noqa: E402

TF = os.path.join(INFRA, "terraform")
OVERLAYS = os.path.join(INFRA, "k8s", "overlays")
MIGRATION_0004 = os.path.join(REPO, "database", "migrations", "0004_commercial_billing.sql")

STACKS = ["shared_cloud", "dedicated_cloud", "private", "hybrid/plane_b"]
LOCATION_VARS = {
    "data_storage_locations": "allowed_data_locations",
    "processing_locations": "allowed_processing_locations",
    "backup_locations": "allowed_backup_locations",
    "access_locations": "allowed_access_locations",
    "ai_processing_locations": "allowed_ai_processing_locations",
}
DB_GENERATED = {"id", "registered_at"}
ENVIRONMENTS = ["dev", "staging", "prod"]

SECRET_NAME = re.compile(r"(PASSWORD|PASSWD|SECRET|TOKEN|API_KEY|APIKEY|PRIVATE_KEY|CREDENTIAL|DATABASE_URL|PGPASSWORD)", re.I)
# Names that match SECRET_NAME but hold no secret (a selector, or the path of a
# file that the secret store mounts, not a credential).
NON_SECRET_KEYS = {"CREDENTIAL_VAULT", "STAFF_CLIENT_SECRET_FILE"}
SECRET_VALUE = [
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"\b(postgres(ql)?|redis|rediss|mongodb|amqp)://[^/\s:@]+:[^@\s]+@"),
    re.compile(r"\bgh[pousr]_[A-Za-z0-9]{30,}\b"),
    re.compile(r"\bsk-[A-Za-z0-9_-]{20,}\b"),
    re.compile(r"\bxox[abpr]-[A-Za-z0-9-]{10,}\b"),
]
WORKLOAD_KINDS = {"Deployment", "StatefulSet", "DaemonSet", "Job", "CronJob", "Pod", "ReplicaSet"}
CLUSTER_SCOPED = {"Namespace", "ClusterRole", "ClusterRoleBinding", "CustomResourceDefinition", "PriorityClass",
                  "StorageClass", "ClusterSecretStore", "PersistentVolume", "ValidatingWebhookConfiguration",
                  "MutatingWebhookConfiguration", "ClusterPolicy"}


class Report:
    def __init__(self):
        self.errors = []

    def fail(self, rule, where, message):
        self.errors.append(f"{rule} {where}: {message}")


# --------------------------------------------------------------------------
# Kubernetes
# --------------------------------------------------------------------------

def name_of(doc):
    m = doc.get("metadata", {}) or {}
    return f"{doc.get('kind')}/{m.get('namespace', '-')}/{m.get('name')}"


def pod_spec(doc):
    kind = doc.get("kind")
    spec = doc.get("spec", {}) or {}
    if kind == "Pod":
        return spec
    if kind == "CronJob":
        return (((spec.get("jobTemplate") or {}).get("spec") or {}).get("template") or {}).get("spec")
    return ((spec.get("template") or {}).get("spec"))


def walk_strings(node):
    if isinstance(node, str):
        yield node
    elif isinstance(node, dict):
        for k, v in node.items():
            if isinstance(k, str):
                yield k
            yield from walk_strings(v)
    elif isinstance(node, list):
        for v in node:
            yield from walk_strings(v)


def is_default_deny(np):
    spec = np.get("spec", {}) or {}
    return (spec.get("podSelector") in ({}, None) and "podSelector" in spec
            and set(spec.get("policyTypes") or []) >= {"Ingress", "Egress"}
            and not spec.get("ingress") and not spec.get("egress"))


def check_pod(r, where, pod):
    if pod is None:
        r.fail("K3", where, "workload has no pod template")
        return
    for f in ("hostNetwork", "hostPID", "hostIPC"):
        if pod.get(f):
            r.fail("K3", where, f"{f} is set")
    if pod.get("automountServiceAccountToken") is not False:
        r.fail("K3", where, "automountServiceAccountToken must be false")
    for v in pod.get("volumes", []) or []:
        if "hostPath" in v:
            r.fail("K3", where, f"hostPath volume {v.get('name')}")
    psc = pod.get("securityContext", {}) or {}
    containers = (pod.get("initContainers") or []) + (pod.get("containers") or [])
    if not containers:
        r.fail("K3", where, "no containers")
    for c in containers:
        cw = f"{where} container {c.get('name')}"
        sc = c.get("securityContext", {}) or {}
        if sc.get("privileged"):
            r.fail("K3", cw, "privileged")
        if sc.get("allowPrivilegeEscalation") is not False:
            r.fail("K3", cw, "allowPrivilegeEscalation must be false")
        if sc.get("readOnlyRootFilesystem") is not True:
            r.fail("K3", cw, "readOnlyRootFilesystem must be true")
        caps = sc.get("capabilities", {}) or {}
        if "ALL" not in (caps.get("drop") or []):
            r.fail("K3", cw, "capabilities must drop ALL")
        if caps.get("add"):
            r.fail("K3", cw, f"adds capabilities {caps.get('add')}")
        non_root = sc.get("runAsNonRoot", psc.get("runAsNonRoot"))
        if non_root is not True:
            r.fail("K3", cw, "runAsNonRoot must be true")
        uid = sc.get("runAsUser", psc.get("runAsUser"))
        if uid is None or uid == 0:
            r.fail("K3", cw, "runAsUser must be a non-zero numeric user")
        seccomp = (sc.get("seccompProfile") or psc.get("seccompProfile") or {}).get("type")
        if seccomp not in ("RuntimeDefault", "Localhost"):
            r.fail("K3", cw, "seccompProfile must be RuntimeDefault")
        res = c.get("resources", {}) or {}
        for part in ("requests", "limits"):
            for k in ("cpu", "memory"):
                if k not in (res.get(part) or {}):
                    r.fail("K4", cw, f"missing resources.{part}.{k}")
        image = c.get("image", "")
        last = image.rsplit("/", 1)[-1]
        if "@sha256:" not in image and ":" not in last:
            r.fail("K4", cw, f"image {image} has no tag or digest")
        if last.endswith(":latest"):
            r.fail("K4", cw, f"image {image} uses latest")
        for e in c.get("env", []) or []:
            if "value" in e and SECRET_NAME.search(e.get("name", "")) and e.get("name") not in NON_SECRET_KEYS:
                r.fail("K5", cw, f"env {e.get('name')} has a literal value; reference a secret")


def check_reliability(r, where, by_kind):
    """R1 readiness gates on every rolling Deployment; R2 the shape of every CronJob (M22)."""
    for d in by_kind.get("Deployment", []):
        spec = d.get("spec") or {}
        w = f"{where} {name_of(d)}"
        if (spec.get("strategy") or {}).get("type") != "RollingUpdate":
            continue
        if not isinstance(spec.get("minReadySeconds"), int) or spec["minReadySeconds"] < 5:
            r.fail("R1", w, "minReadySeconds must be at least 5: a new pod must stay ready before the rollout counts it")
        pd = spec.get("progressDeadlineSeconds")
        if not isinstance(pd, int) or not 60 <= pd <= 1800:
            r.fail("R1", w, "progressDeadlineSeconds must be 60-1800, so a stuck rollout fails instead of hanging")
    for cj in by_kind.get("CronJob", []):
        spec = cj.get("spec") or {}
        w = f"{where} {name_of(cj)}"
        if not spec.get("timeZone"):
            r.fail("R2", w, "a CronJob names its timeZone (no cluster-local default)")
        if spec.get("concurrencyPolicy") != "Forbid":
            r.fail("R2", w, "concurrencyPolicy must be Forbid")
        job = (spec.get("jobTemplate") or {}).get("spec") or {}
        if not isinstance(job.get("activeDeadlineSeconds"), int):
            r.fail("R2", w, "the Job needs activeDeadlineSeconds")


def check_overlay(r, overlay, docs):
    where = f"overlay {overlay}"
    namespaces = {d["metadata"]["name"]: d for d in docs if d.get("kind") == "Namespace"}
    if not namespaces:
        r.fail("K2", where, "declares no Namespace")
    by_kind = {}
    for d in docs:
        by_kind.setdefault(d.get("kind"), []).append(d)

    # K1, K2
    for ns, d in namespaces.items():
        labels = d.get("metadata", {}).get("labels", {}) or {}
        if labels.get("pod-security.kubernetes.io/enforce") != "restricted":
            r.fail("K2", f"{where} namespace {ns}", "Pod Security enforce label must be restricted")
        nps = [n for n in by_kind.get("NetworkPolicy", []) if n["metadata"].get("namespace") == ns]
        if not any(is_default_deny(n) for n in nps):
            r.fail("K1", f"{where} namespace {ns}", "no default-deny NetworkPolicy for ingress and egress")
    for d in docs:
        if d.get("kind") in CLUSTER_SCOPED:
            continue
        ns = (d.get("metadata") or {}).get("namespace")
        if ns not in namespaces:
            r.fail("K2", f"{where} {name_of(d)}", "namespace missing or not declared in the overlay")

    # K3, K4
    for d in docs:
        if d.get("kind") in WORKLOAD_KINDS:
            check_pod(r, f"{where} {name_of(d)}", pod_spec(d))

    # K5
    for d in by_kind.get("Secret", []):
        r.fail("K5", f"{where} {name_of(d)}", "Secret objects are not allowed; use an ExternalSecret")
    for d in by_kind.get("ConfigMap", []):
        for k in (d.get("data") or {}):
            if SECRET_NAME.search(k) and k not in NON_SECRET_KEYS:
                r.fail("K5", f"{where} {name_of(d)}", f"ConfigMap key {k} looks secret")
    for d in docs:
        for s in walk_strings(d):
            for pat in SECRET_VALUE:
                if pat.search(s):
                    r.fail("K5", f"{where} {name_of(d)}", "contains a credential-looking value")

    # K6
    pdbs = by_kind.get("PodDisruptionBudget", [])
    hpas = by_kind.get("HorizontalPodAutoscaler", [])
    development = overlay.endswith("-dev")
    for d in by_kind.get("Deployment", []):
        n = d["metadata"]["name"]
        w = f"{where} {name_of(d)}"
        strat = (d.get("spec") or {}).get("strategy") or {}
        if strat.get("type") != "RollingUpdate" or (strat.get("rollingUpdate") or {}).get("maxUnavailable") not in (0, "0", "0%"):
            r.fail("K6", w, "must roll with maxUnavailable 0")
        labels = ((d["spec"].get("selector") or {}).get("matchLabels") or {})
        if not any(((p.get("spec") or {}).get("selector") or {}).get("matchLabels") == labels for p in pdbs):
            r.fail("K6", w, "no PodDisruptionBudget selects it")
        hpa = [h for h in hpas if ((h.get("spec") or {}).get("scaleTargetRef") or {}).get("name") == n]
        if not hpa:
            r.fail("K6", w, "no HorizontalPodAutoscaler")
        else:
            lo, hi = hpa[0]["spec"].get("minReplicas"), hpa[0]["spec"].get("maxReplicas")
            bounds = {"core-api": (3, 5), "web": (2, 3)}.get(n)
            if bounds and not development and (lo, hi) != bounds:
                r.fail("K6", w, f"HPA must be {bounds[0]}-{bounds[1]} replicas (spec 10 section 4), found {lo}-{hi}")
            if lo is None or lo < 1 or hi < lo:
                r.fail("K6", w, "HPA bounds invalid")
        if n == "core-api":
            c = pod_spec(d)["containers"][0]
            if ((c.get("readinessProbe") or {}).get("httpGet") or {}).get("path") != "/health/ready":
                r.fail("K6", w, "readiness probe must use /health/ready")
            if ((c.get("livenessProbe") or {}).get("httpGet") or {}).get("path") != "/health/live":
                r.fail("K6", w, "liveness probe must use /health/live")
    if not any(d["metadata"]["name"] == "worker" for d in by_kind.get("Deployment", [])):
        r.fail("K6", where, "no worker Deployment")

    # K7
    jobs = [j for j in by_kind.get("Job", []) if (j["metadata"].get("labels") or {}).get("thyron.io/phase") == "migrate"]
    if not jobs:
        r.fail("K7", where, "no migration Job labelled thyron.io/phase=migrate")
    for d in by_kind.get("Deployment", []):
        if (d["metadata"].get("labels") or {}).get("thyron.io/phase") != "app":
            r.fail("K7", f"{where} {name_of(d)}", "Deployments must carry thyron.io/phase=app so they roll out after migrations")

    # K8
    stores = {(s["metadata"].get("namespace"), s["metadata"]["name"]) for s in by_kind.get("SecretStore", [])}
    cluster_stores = {s["metadata"]["name"] for s in by_kind.get("ClusterSecretStore", [])}
    for e in by_kind.get("ExternalSecret", []):
        ref = (e.get("spec") or {}).get("secretStoreRef") or {}
        ok = (ref.get("name") in cluster_stores) if ref.get("kind") == "ClusterSecretStore" else \
            ((e["metadata"].get("namespace"), ref.get("name")) in stores)
        if not ok:
            r.fail("K8", f"{where} {name_of(e)}", "refers to a secret store the overlay does not define")

    # K10
    check_web(r, where, by_kind)

    # K11, K12, K13
    check_sovereign(r, overlay, where, docs, by_kind)
    # K14
    check_link(r, overlay, docs, by_kind)
    # K15, K16 (the cross-overlay part of K16 is in check_control_planes)
    check_regions(r, overlay, docs, by_kind)
    # K17
    for d in image_policies(docs):
        check_image_policy(r, f"{where} {name_of(d)}", d, overlay)
    # R1, R2 (M22)
    check_reliability(r, where, by_kind)

    # K9
    if overlay == "hybrid-plane-b":
        for n in by_kind.get("NetworkPolicy", []):
            for rule in (n.get("spec") or {}).get("ingress") or []:
                for peer in rule.get("from") or [{}]:
                    if "ipBlock" in peer or peer == {}:
                        r.fail("K9", f"{where} {name_of(n)}", "Plane B admits ingress from an address range or from anywhere")


# Overlays the customer (or its in-country partner) operates; overlays with no cloud service assumed.
CUSTOMER_OPERATED = {"private", "hybrid-plane-b", "on-premises"}
NO_CLOUD = {"on-premises"}
CLOUD_ANNOTATION = re.compile(r"(alb\.ingress\.kubernetes\.io|\bgce\b|appgw|amazonaws\.com|\baws\b|eks\.|azure|\baks\b|cloud\.google\.com|\bgke\b|gcp|oci\.oraclecloud|service\.beta\.kubernetes\.io/(aws|azure|gcp|oci|do-|alibaba))", re.I)
CLOUD_REGISTRY = re.compile(r"(\.amazonaws\.com/|(^|/)([a-z0-9-]+\.)?gcr\.io/|-docker\.pkg\.dev/|\.azurecr\.io/|\.ocir\.io/)")
CLOUD_SECRET_PROVIDERS = {"aws", "gcpsm", "azurekv", "alibaba", "ibm", "oracle", "yandexcertificatemanager", "yandexlockbox"}
VENDOR_ACCESS = re.compile(r"(thyron[-_.]?(support|staff|vendor|operator|admin|access)|vendor)", re.I)
SITE_MODES_FOR_SOVEREIGN = {"dedicated_cloud", "private"}
CUSTOMER_KEY_MANAGEMENT = {"kmip", "vault"}


def annotations_of(doc):
    out = dict(((doc.get("metadata") or {}).get("annotations") or {}))
    pod = pod_spec(doc) if doc.get("kind") in WORKLOAD_KINDS else None
    if pod is not None:
        tmpl = (doc.get("spec") or {}).get("template") or {}
        out.update(((tmpl.get("metadata") or {}).get("annotations") or {}))
    return out


def check_sovereign(r, overlay, where, docs, by_kind):
    if overlay in NO_CLOUD:
        for d in docs:
            w = f"{where} {name_of(d)}"
            for k, v in annotations_of(d).items():
                if CLOUD_ANNOTATION.search(str(k)) or CLOUD_ANNOTATION.search(str(v)):
                    r.fail("K11", w, f"cloud-provider annotation {k}")
            if d.get("kind") == "Service" and (d.get("spec") or {}).get("type") == "LoadBalancer":
                r.fail("K11", w, "Service of type LoadBalancer assumes a cloud load balancer; use the site's ingress controller")
            if d.get("kind") in WORKLOAD_KINDS:
                pod = pod_spec(d) or {}
                for c in (pod.get("initContainers") or []) + (pod.get("containers") or []):
                    if CLOUD_REGISTRY.search(c.get("image", "")):
                        r.fail("K11", w, f"image {c.get('image')} comes from a cloud registry; load images from the bundle into the site's registry")
        for s in by_kind.get("SecretStore", []) + by_kind.get("ClusterSecretStore", []):
            provider = set(((s.get("spec") or {}).get("provider") or {}).keys())
            if provider & CLOUD_SECRET_PROVIDERS:
                r.fail("K11", f"{where} {name_of(s)}", f"secret store uses a cloud service ({', '.join(sorted(provider & CLOUD_SECRET_PROVIDERS))})")
        for i in by_kind.get("Ingress", []):
            if not (i.get("spec") or {}).get("ingressClassName"):
                r.fail("K11", f"{where} {name_of(i)}", "Ingress must name the site's ingress class (spec.ingressClassName)")
    if overlay in CUSTOMER_OPERATED:
        for b in by_kind.get("RoleBinding", []) + by_kind.get("ClusterRoleBinding", []):
            w = f"{where} {name_of(b)}"
            for sub in b.get("subjects") or []:
                if sub.get("kind") in ("User", "Group"):
                    r.fail("K12", w, f"binds {sub.get('kind')} {sub.get('name')}: people's access is granted just in time by the customer, never in the manifests")
                if VENDOR_ACCESS.search(str(sub.get("name", ""))):
                    r.fail("K12", w, f"binds {sub.get('name')}, which looks like vendor access")
            if VENDOR_ACCESS.search(b["metadata"].get("name", "")):
                r.fail("K12", w, "binding for vendor access")
        for sa in by_kind.get("ServiceAccount", []):
            labels = sa["metadata"].get("labels") or {}
            if VENDOR_ACCESS.search(sa["metadata"].get("name", "")) or labels.get("thyron.io/access") == "vendor":
                r.fail("K12", f"{where} {name_of(sa)}", "service account for vendor access: THYRON has no standing access to a customer-operated site")
    site = next((c for c in by_kind.get("ConfigMap", []) if c["metadata"].get("name") == "thyron-site"), None)
    if site is None:
        if overlay in NO_CLOUD:
            r.fail("K13", where, "no site declaration (ConfigMap thyron-site)")
        return
    data = site.get("data") or {}
    sw = f"{where} ConfigMap/thyron-site"
    if overlay in CUSTOMER_OPERATED and str(data.get("VENDOR_STANDING_ACCESS")) != "false":
        r.fail("K12", sw, 'VENDOR_STANDING_ACCESS must be "false" in a customer-operated site')
    if data.get("EDITION") == "sovereign":
        if str(data.get("CUSTOMER_MANAGED_KEYS")) != "true":
            r.fail("K13", sw, 'a sovereign site must declare CUSTOMER_MANAGED_KEYS "true"')
        if data.get("KEY_MANAGEMENT") not in CUSTOMER_KEY_MANAGEMENT:
            r.fail("K13", sw, f"a sovereign site's KEY_MANAGEMENT must be one of {', '.join(sorted(CUSTOMER_KEY_MANAGEMENT))} (the customer's own)")
        if data.get("TECHNICAL_MODE") not in SITE_MODES_FOR_SOVEREIGN:
            r.fail("K13", sw, "a sovereign site is dedicated or private (ADR-0035)")


INGRESS_ROLES = {"ingress", "link-gateway"}
BARE_HTTPS_ORIGIN = re.compile(r"^https://[a-z0-9.-]+(:[0-9]{1,5})?$")
HTTPS_URL = re.compile(r"^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._~/%-]*)?$")


def selects(np, app):
    """Whether a NetworkPolicy's podSelector selects pods labelled app.kubernetes.io/name=app."""
    sel = (np.get("spec") or {}).get("podSelector") or {}
    labels = sel.get("matchLabels") or {}
    exprs = sel.get("matchExpressions") or []
    if not labels and not exprs:
        return True
    if labels and labels != {"app.kubernetes.io/name": app}:
        return False
    for e in exprs:
        if e.get("key") != "app.kubernetes.io/name":
            return False
        values = e.get("values") or []
        if e.get("operator") == "In" and app not in values:
            return False
        if e.get("operator") == "NotIn" and app in values:
            return False
    return True


def is_dns_only(np):
    for rule in (np.get("spec") or {}).get("egress") or []:
        ports = rule.get("ports") or []
        if not ports or any(p.get("port") != 53 for p in ports):
            return False
    return True


def check_web(r, where, by_kind):
    deployments = {d["metadata"]["name"]: d for d in by_kind.get("Deployment", [])}
    web = deployments.get("web")
    if web is None:
        r.fail("K10", where, "no web Deployment")
        return
    w = f"{where} {name_of(web)}"
    c = (pod_spec(web) or {}).get("containers", [{}])[0]
    for probe in ("readinessProbe", "livenessProbe"):
        if ((c.get(probe) or {}).get("httpGet") or {}).get("path") != "/healthz":
            r.fail("K10", w, f"{probe} must use /healthz")
    nps = by_kind.get("NetworkPolicy", [])
    ingress = [n for n in nps if "Ingress" in ((n.get("spec") or {}).get("policyTypes") or []) and selects(n, "web")
               and (n.get("spec") or {}).get("ingress")]
    if not ingress:
        r.fail("K10", w, "no NetworkPolicy admits the ingress controller to the web pods")
    for n in ingress:
        for rule in n["spec"]["ingress"]:
            for peer in rule.get("from") or [{}]:
                role = ((peer.get("namespaceSelector") or {}).get("matchLabels") or {}).get("thyron.io/role")
                if set(peer) != {"namespaceSelector"} or role not in INGRESS_ROLES:
                    r.fail("K10", f"{where} {name_of(n)}", "web admits ingress from something other than the ingress controller namespace")
    for n in nps:
        if "Egress" in ((n.get("spec") or {}).get("policyTypes") or []) and selects(n, "web") and not is_dns_only(n):
            r.fail("K10", f"{where} {name_of(n)}", "web pods must not open connections beyond DNS")
    cms = {d["metadata"]["name"]: d.get("data") or {} for d in by_kind.get("ConfigMap", [])}
    cfg = cms.get("web-config")
    if cfg is None:
        r.fail("K10", where, "no web-config ConfigMap")
    else:
        for k in ("THYRON_API_BASE_URL", "THYRON_OIDC_ISSUER"):
            if not HTTPS_URL.match(str(cfg.get(k, ""))):
                r.fail("K10", f"{where} ConfigMap/web-config", f"{k} must be an https URL")
        if not cfg.get("THYRON_OIDC_CLIENT_ID"):
            r.fail("K10", f"{where} ConfigMap/web-config", "THYRON_OIDC_CLIENT_ID is required")
    origins = [o.strip() for o in str((cms.get("core-api-config") or {}).get("WEB_ALLOWED_ORIGINS", "")).split(",") if o.strip()]
    for o in origins:
        if not BARE_HTTPS_ORIGIN.match(o):
            r.fail("K10", f"{where} ConfigMap/core-api-config", f"WEB_ALLOWED_ORIGINS entry {o} must be a bare https origin")


LINK_GATEWAY_PORT = 8443
LINK_METRICS_PORT = 9464
LINK_SECRETS = {"link-agent-tls": "link-agent", "link-gateway-trust": "link-gateway", "link-gateway-staff": "link-gateway"}


def app_name(d):
    return (((d.get("spec") or {}).get("template") or {}).get("metadata") or {}).get("labels", {}).get("app.kubernetes.io/name")


def policies_selecting(by_kind, app, namespace, kind):
    out = []
    for n in by_kind.get("NetworkPolicy", []):
        if n["metadata"].get("namespace") != namespace or not selects(n, app):
            continue
        if kind in ((n.get("spec") or {}).get("policyTypes") or []):
            out.append(n)
    return out


def check_link(r, overlay, docs, by_kind):
    workloads = [d for d in docs if d.get("kind") in WORKLOAD_KINDS]
    # Secrets of the link are mounted only by their own workload.
    for d in workloads:
        for v in (pod_spec(d) or {}).get("volumes") or []:
            owner = LINK_SECRETS.get((v.get("secret") or {}).get("secretName"))
            if owner and app_name(d) != owner:
                r.fail("K14", f"overlay {overlay} {name_of(d)}", f"mounts {v['secret']['secretName']}, which only {owner} may hold")
    where = f"overlay {overlay}"
    if overlay == "hybrid-plane-a":
        gw = [d for d in by_kind.get("Deployment", []) if d["metadata"]["name"] == "link-gateway"]
        if not gw:
            r.fail("K14", where, "no link-gateway Deployment")
            return
        g = gw[0]
        ns = g["metadata"].get("namespace")
        nsdoc = next((d for d in by_kind.get("Namespace", []) if d["metadata"]["name"] == ns), None)
        if not nsdoc or (nsdoc["metadata"].get("labels") or {}).get("thyron.io/role") != "link-gateway":
            r.fail("K14", f"{where} {name_of(g)}", "the gateway's namespace must be labelled thyron.io/role=link-gateway")
        for c in (pod_spec(g) or {}).get("containers") or []:
            ports = {p.get("containerPort") for p in c.get("ports") or []}
            if ports - {LINK_GATEWAY_PORT, LINK_METRICS_PORT}:
                r.fail("K14", f"{where} {name_of(g)}", f"the gateway exposes ports other than {LINK_GATEWAY_PORT} and {LINK_METRICS_PORT}")
        ingress = policies_selecting(by_kind, "link-gateway", ns, "Ingress")
        if not any((n.get("spec") or {}).get("ingress") for n in ingress):
            r.fail("K14", f"{where} {name_of(g)}", "no NetworkPolicy admits the link to the gateway")
        for n in ingress:
            for rule in (n.get("spec") or {}).get("ingress") or []:
                ports = [p.get("port") for p in rule.get("ports") or []]
                if not ports or any(p not in (LINK_GATEWAY_PORT, LINK_METRICS_PORT) for p in ports):
                    r.fail("K14", f"{where} {name_of(n)}", f"the gateway admits ingress on ports other than {LINK_GATEWAY_PORT} and {LINK_METRICS_PORT}")
                if LINK_METRICS_PORT in ports:
                    for peer in rule.get("from") or [{}]:
                        role = ((peer.get("namespaceSelector") or {}).get("matchLabels") or {}).get("thyron.io/role")
                        if set(peer) != {"namespaceSelector"} or role != "observability":
                            r.fail("K14", f"{where} {name_of(n)}", "the gateway's metrics port admits something other than the observability namespace")
    if overlay == "hybrid-plane-b":
        agents = [d for d in workloads if d["metadata"]["name"] == "link-agent"]
        if not agents:
            r.fail("K14", where, "no link-agent workload")
            return
        a = agents[0]
        ns = a["metadata"].get("namespace")
        aw = f"{where} {name_of(a)}"
        for c in (pod_spec(a) or {}).get("containers") or []:
            if c.get("ports"):
                r.fail("K14", aw, "the agent declares container ports; it listens on nothing")
        for svc in by_kind.get("Service", []):
            if ((svc.get("spec") or {}).get("selector") or {}).get("app.kubernetes.io/name") == "link-agent":
                r.fail("K14", f"{where} {name_of(svc)}", "a Service selects the agent")
        for n in policies_selecting(by_kind, "link-agent", ns, "Ingress"):
            if (n.get("spec") or {}).get("ingress"):
                r.fail("K14", f"{where} {name_of(n)}", "a NetworkPolicy admits ingress to the agent")
        egress = policies_selecting(by_kind, "link-agent", ns, "Egress")
        if not any((n.get("spec") or {}).get("egress") and not is_dns_only(n) for n in egress):
            r.fail("K14", aw, "no NetworkPolicy lets the agent reach the control-plane endpoint")
        for n in egress:
            for rule in (n.get("spec") or {}).get("egress") or []:
                ports = [p.get("port") for p in rule.get("ports") or []]
                if ports and all(p == 53 for p in ports):
                    continue
                peers = rule.get("to") or [{}]
                if ports != [443] or any(set(p) != {"ipBlock"} or p["ipBlock"].get("cidr") == "0.0.0.0/0" for p in peers):
                    r.fail("K14", f"{where} {name_of(n)}", "the agent may reach more than DNS and TCP 443 on the control-plane endpoint's addresses")


# --------------------------------------------------------------------------
# Regions (M15): data residency per region and the multi-region control plane
# --------------------------------------------------------------------------

REGION_CODE = re.compile(r"^[a-z0-9][a-z0-9-]{1,40}$")
DEPLOYMENT_CODE = re.compile(r"^[a-z0-9][a-z0-9-]{1,62}$")
PLANES = {"data", "control"}
WORKER_QUEUES = ("publishing", "ai_tasks", "takedowns", "monitoring", "data_exports")
PLATFORM_URL_KEYS = ("PLATFORM_OIDC_ISSUER", "PLATFORM_OIDC_JWKS_URI")
MIN_SCALE_DOWN_WINDOW = 300


def is_placeholder(v):
    return str(v).endswith(".invalid") or str(v) == "set-by-overlay"


def split_list(v):
    return [x.strip() for x in str(v or "").split(",") if x.strip()]


def plane_of(docs):
    """(plane, region, core-api-config data) of a rendered overlay."""
    cfg = next((d.get("data") or {} for d in docs if d.get("kind") == "ConfigMap" and d["metadata"].get("name") == "core-api-config"), None)
    if cfg is None:
        return None, None, {}
    return cfg.get("THYRON_PLANE"), cfg.get("THYRON_REGION"), cfg


def check_worker_scaling(r, where, by_kind, worker_cfg):
    dep = next((d for d in by_kind.get("Deployment", []) if d["metadata"]["name"] == "worker"), None)
    hpa = next((h for h in by_kind.get("HorizontalPodAutoscaler", []) if ((h.get("spec") or {}).get("scaleTargetRef") or {}).get("name") == "worker"), None)
    if dep is None or hpa is None:
        return  # K6 reports a missing worker or autoscaler
    spec = hpa.get("spec") or {}
    hw = f"{where} {name_of(hpa)}"
    scaled = set()
    for m in spec.get("metrics") or []:
        ext = m.get("external") or {}
        metric = ext.get("metric") or {}
        if m.get("type") == "External" and metric.get("name") == "thyron_queue_depth":
            q = ((metric.get("selector") or {}).get("matchLabels") or {}).get("queue")
            target = ext.get("target") or {}
            if target.get("type") != "AverageValue" or not target.get("averageValue"):
                r.fail("K15", hw, f"queue {q}: the target must be an AverageValue per worker (spec 23 section 8)")
            scaled.add(q)
    missing = [q for q in WORKER_QUEUES if q not in scaled]
    if missing:
        r.fail("K15", hw, f"the workers do not scale on the depth of {', '.join(missing)} (External metric thyron_queue_depth)")
    down = ((spec.get("behavior") or {}).get("scaleDown") or {})
    if int(down.get("stabilizationWindowSeconds") or 0) < MIN_SCALE_DOWN_WINDOW:
        r.fail("K15", hw, f"scale-down must wait at least {MIN_SCALE_DOWN_WINDOW} s (behavior.scaleDown.stabilizationWindowSeconds) so work in hand is not cut short")
    grace_ms = worker_cfg.get("WORKER_SHUTDOWN_GRACE_MS")
    period = (pod_spec(dep) or {}).get("terminationGracePeriodSeconds", 30)
    if grace_ms is None:
        r.fail("K15", f"{where} ConfigMap/worker-config", "WORKER_SHUTDOWN_GRACE_MS is not set: a worker leaving on scale-down would cut its job short")
    elif int(period) * 1000 < int(grace_ms) + 10000:
        r.fail("K15", f"{where} {name_of(dep)}", f"terminationGracePeriodSeconds {period} does not cover WORKER_SHUTDOWN_GRACE_MS {grace_ms} and 10 s to record the outcome")


def check_regions(r, overlay, docs, by_kind):
    where = f"overlay {overlay}"
    plane, region, cfg = plane_of(docs)
    cw = f"{where} ConfigMap/core-api-config"
    if plane not in PLANES:
        r.fail("K15", cw, "THYRON_PLANE must be data or control")
        return
    if not REGION_CODE.match(str(region or "")):
        r.fail("K15", cw, "THYRON_REGION must be one region code (lower-case letters, digits and hyphens), not a placeholder")
        return
    cms = {d["metadata"]["name"]: d.get("data") or {} for d in by_kind.get("ConfigMap", [])}
    worker_cfg = cms.get("worker-config") or {}
    deployments = {d["metadata"]["name"] for d in by_kind.get("Deployment", [])}
    for s in by_kind.get("SecretStore", []) + by_kind.get("ClusterSecretStore", []):
        aws = ((s.get("spec") or {}).get("provider") or {}).get("aws")
        if aws and aws.get("region") != region:
            r.fail("K15" if plane == "data" else "K16", f"{where} {name_of(s)}", f"the secret store is in {aws.get('region')}, not in this plane's region {region}")
    if plane == "data":
        if split_list(cfg.get("CONTROL_PLANE_REGIONS")):
            r.fail("K15", cw, "a data plane stays in its own region: it lists no control-plane or failover regions")
        for k in cfg:
            if k.startswith("PLATFORM_"):
                r.fail("K15", cw, f"{k}: staff settings belong to the global control plane, not a data plane")
        if "global-admin" in deployments:
            r.fail("K15", where, "the staff console runs on the global control plane only")
        code = cfg.get("THYRON_DEPLOYMENT_CODE")
        if code is not None and not DEPLOYMENT_CODE.match(str(code)):
            r.fail("K15", cw, "THYRON_DEPLOYMENT_CODE must be a deployment code")
        if code is None and overlay not in CUSTOMER_OPERATED:
            r.fail("K15", cw, "a data plane THYRON operates names its deployment (THYRON_DEPLOYMENT_CODE, global.deployments.code)")
        ev = cfg.get("EVIDENCE_S3_REGION")
        if ev is not None and not is_placeholder(ev) and ev != region:
            r.fail("K15", cw, f"evidence is kept in {ev}, outside this data plane's region {region}")
        for e in by_kind.get("ExternalSecret", []):
            if "PARTNER_EXPIRY_DATABASE_URL" in {(x.get("secretKey") or "") for x in (e.get("spec") or {}).get("data") or []}:
                r.fail("K15", f"{where} {name_of(e)}", "the partner-expiry check runs on the global control plane: a data plane holds no PARTNER_EXPIRY_DATABASE_URL")
            if "COMMERCIAL_LIFECYCLE_DATABASE_URL" in {(x.get("secretKey") or "") for x in (e.get("spec") or {}).get("data") or []}:
                r.fail("K15", f"{where} {name_of(e)}", "the contract-lifecycle check runs on the global control plane: a data plane holds no COMMERCIAL_LIFECYCLE_DATABASE_URL")
        check_worker_scaling(r, where, by_kind, worker_cfg)
        return
    # The global control plane.
    regions = split_list(cfg.get("CONTROL_PLANE_REGIONS"))
    if len(set(regions)) < 2 or len(set(regions)) != len(regions):
        r.fail("K16", cw, "CONTROL_PLANE_REGIONS must list at least two distinct regions: the control plane runs active in several")
    if region not in regions:
        r.fail("K16", cw, "CONTROL_PLANE_REGIONS must list this overlay's own THYRON_REGION")
    for x in regions:
        if not REGION_CODE.match(x):
            r.fail("K16", cw, f"{x} is not a region code")
    for k in PLATFORM_URL_KEYS:
        if not HTTPS_URL.match(str(cfg.get(k, ""))):
            r.fail("K16", cw, f"{k} must be the https address of THYRON's staff identity provider")
    if not cfg.get("PLATFORM_OIDC_AUDIENCE"):
        r.fail("K16", cw, "PLATFORM_OIDC_AUDIENCE is required")
    if "global-admin" not in deployments:
        r.fail("K16", where, "the control plane runs the staff console (components/global-admin)")
    if cfg.get("THYRON_DEPLOYMENT_CODE") is not None:
        r.fail("K16", cw, "THYRON_DEPLOYMENT_CODE names a data plane; the control plane serves no tenant")
    if str(worker_cfg.get("AI_PROVIDER", "none")) != "none" or str(cfg.get("AI_PROVIDER", "none")) != "none":
        r.fail("K16", where, "the control plane runs no tenant work: AI_PROVIDER must be none")
    if cfg.get("EVIDENCE_STORE") == "s3" or any(k.startswith("EVIDENCE_S3_") for k in cfg):
        r.fail("K16", cw, "the control plane holds no evidence: no evidence bucket is configured there")
    for e in by_kind.get("ExternalSecret", []):
        spec = e.get("spec") or {}
        keys = {(x.get("secretKey") or "") for x in spec.get("data") or []}
        if "WORKER_DATABASE_URL" in keys:
            r.fail("K16", f"{where} {name_of(e)}", "the control plane holds no workers' login: it runs no tenant workers")
        if spec.get("dataFrom"):
            r.fail("K16", f"{where} {name_of(e)}", "the control plane holds no AI provider key or connector settings (dataFrom)")
    worker_secret = next((e for e in by_kind.get("ExternalSecret", []) if e["metadata"]["name"] == "worker"), None)
    worker_keys = {(x.get("secretKey") or "") for x in ((worker_secret or {}).get("spec") or {}).get("data") or []}
    if "PARTNER_EXPIRY_DATABASE_URL" not in worker_keys:
        r.fail("K16", f"{where} ExternalSecret/worker", "the control plane runs the partner-expiry check: its worker needs PARTNER_EXPIRY_DATABASE_URL, the check's own login")
    if "COMMERCIAL_LIFECYCLE_DATABASE_URL" not in worker_keys:
        r.fail("K16", f"{where} ExternalSecret/worker", "the control plane runs the contract-lifecycle check: its worker needs COMMERCIAL_LIFECYCLE_DATABASE_URL, the check's own login")


def check_control_planes(r, planes):
    """K16 across overlays: one control-plane overlay per region it names, all naming the same regions."""
    control = {o: (region, tuple(sorted(set(split_list(cfg.get("CONTROL_PLANE_REGIONS"))))))
               for o, (plane, region, cfg) in planes.items() if plane == "control"}
    if not control:
        return
    sets = {regions for _, regions in control.values()}
    if len(sets) > 1:
        r.fail("K16", "control-plane overlays", f"list different CONTROL_PLANE_REGIONS: {', '.join('/'.join(s) for s in sorted(sets))}")
        return
    regions = next(iter(sets))
    by_region = {}
    for o, (region, _) in control.items():
        by_region.setdefault(region, []).append(o)
    for region in regions:
        found = by_region.get(region, [])
        if len(found) != 1:
            r.fail("K16", "control-plane overlays", f"region {region} needs exactly one control-plane overlay, found {len(found)}")
    for region, found in by_region.items():
        if region not in regions:
            r.fail("K16", f"overlay {found[0]}", f"runs the control plane in {region}, which CONTROL_PLANE_REGIONS does not list")
# Supply chain (M15): K17 image signatures, K18 release image builds
# --------------------------------------------------------------------------

COMPONENTS = os.path.join(INFRA, "k8s", "components")
IMAGE_SIGNATURES_COMPONENT = "image-signatures"
IMAGE_KEY_PLACEHOLDER = "THYRON-IMAGE-SIGNING-PUBLIC-KEY-PLACEHOLDER"
THYRON_IMAGE_REFERENCE = "*/thyron/*"
SLSA_PROVENANCE = "https://slsa.dev/provenance/v1"
SPDX_SBOM = "https://spdx.dev/Document"
KEYLESS_ISSUER = "https://token.actions.githubusercontent.com"
RELEASE_WORKFLOW = os.path.join(REPO, ".github", "workflows", "release-images.yml")
# The images a release delivers and the Dockerfile each is built from.
RELEASE_DOCKERFILES = {
    "core-api": "services/core-api/Dockerfile",
    "migrate": "infra/docker/migrate.Dockerfile",
    "web": "infra/web/Dockerfile",
    "hybrid-link": "services/hybrid-link/Dockerfile",
}
PINNED_IMAGE = re.compile(r"^[a-z0-9][a-z0-9._/-]*(:[0-9]{1,5}/[a-z0-9._/-]+)?:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}$")
USES = re.compile(r"^\s*(?:-\s+)?uses:\s*['\"]?([^\s'\"#]+)")
PINNED_ACTION = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_./-]+@[0-9a-f]{40}$")
RELEASE_WORKFLOW_NEEDS = {
    "SOURCE_DATE_EPOCH": "reproducible builds (SOURCE_DATE_EPOCH)",
    "rewrite-timestamp=true": "file timestamps rewritten to SOURCE_DATE_EPOCH",
    "spdx-json": "an SPDX SBOM per image",
    "slsaprovenance1": "a SLSA v1 provenance attestation per image",
    "cosign sign": "a cosign signature per image",
    "cosign attest": "signed SBOM and provenance attestations",
}


def image_policies(docs):
    """Kyverno policies that verify images."""
    return [d for d in docs if d.get("kind") in ("ClusterPolicy", "Policy") and str(d.get("apiVersion", "")).startswith("kyverno.io/")
            and any((rule or {}).get("verifyImages") for rule in ((d.get("spec") or {}).get("rules") or []))]


def _entries(attestors):
    for a in attestors or []:
        for e in (a or {}).get("entries") or []:
            yield e or {}


def check_image_policy(r, where, doc, overlay=None, component=None):
    spec = doc.get("spec") or {}
    if spec.get("failurePolicy") != "Fail":
        r.fail("K17", where, "failurePolicy must be Fail, so an unreachable admission controller admits nothing")
    if spec.get("background") is not False:
        r.fail("K17", where, "background must be false (images are verified at admission)")
    keyless_allowed = component is not None and component.endswith("-keyless")
    for rule in spec.get("rules") or []:
        rw = f"{where} rule {rule.get('name')}"
        for vi in rule.get("verifyImages") or []:
            action = vi.get("failureAction") or spec.get("validationFailureAction")
            if action != "Enforce":
                r.fail("K17", rw, "image verification must be enforced (failureAction Enforce), not audited")
            for k in ("required", "verifyDigest", "mutateDigest"):
                if vi.get(k) is not True:
                    r.fail("K17", rw, f"{k} must be true (signed images, referenced by digest)")
            if THYRON_IMAGE_REFERENCE not in (vi.get("imageReferences") or []):
                r.fail("K17", rw, f"imageReferences must cover every THYRON image ({THYRON_IMAGE_REFERENCE})")
            entries = list(_entries(vi.get("attestors")))
            if not entries:
                r.fail("K17", rw, "no attestor: a signature must be required")
            keyed = False
            for e in entries:
                if "keys" in e:
                    keyed = True
                    keys = e["keys"] or {}
                    if not (isinstance(keys.get("publicKeys"), str) and keys["publicKeys"].strip()) and not keys.get("kms"):
                        r.fail("K17", rw, "a key attestor names no public key")
                    if (keys.get("rekor") or {}).get("ignoreTlog") is not True or (keys.get("ctlog") or {}).get("ignoreSCT") is not True:
                        r.fail("K17", rw, "key attestors are checked offline: set rekor.ignoreTlog and ctlog.ignoreSCT (sovereign sites reach no public log)")
                elif "keyless" in e:
                    kl = e["keyless"] or {}
                    if not keyless_allowed:
                        r.fail("K17", rw, "keyless verification needs the public Sigstore services; only a *-keyless component may use it")
                    if overlay in CUSTOMER_OPERATED | NO_CLOUD:
                        r.fail("K17", rw, f"keyless verification is for the shared cloud; {overlay} is customer-operated")
                    if kl.get("issuer") != KEYLESS_ISSUER:
                        r.fail("K17", rw, f"keyless issuer must be {KEYLESS_ISSUER} (the release workflow)")
                    subj = kl.get("subjectRegExp") or ""
                    if kl.get("subject") or not (subj.startswith("^") and subj.endswith("$")) or "release-images" not in subj or ".*" in subj:
                        r.fail("K17", rw, "keyless subject must be an anchored expression naming the release workflow on a version tag")
                else:
                    r.fail("K17", rw, "an attestor must name keys or keyless")
            if keyed:
                types = {a.get("type") or a.get("predicateType") for a in vi.get("attestations") or []}
                for t, what in ((SLSA_PROVENANCE, "SLSA v1 build provenance"), (SPDX_SBOM, "SPDX SBOM")):
                    if t not in types:
                        r.fail("K17", rw, f"no signed {what} attestation required ({t})")
                for a in vi.get("attestations") or []:
                    if not list(_entries(a.get("attestors"))):
                        r.fail("K17", rw, f"attestation {a.get('type')} names no attestor")
    if overlay is not None and any(IMAGE_KEY_PLACEHOLDER in s for s in walk_strings(doc)):
        r.fail("K17", where, "still holds the placeholder key: patch in THYRON's cosign public key delivered with the trusted-keys file")


def check_components(r):
    """K17 on every component that verifies images; the offline component must exist. Returns the components checked."""
    found, checked = False, 0
    if not os.path.isdir(COMPONENTS):
        r.fail("K17", COMPONENTS, "no components directory")
        return 0
    for c in sorted(os.listdir(COMPONENTS)):
        d = os.path.join(COMPONENTS, c)
        if not os.path.isdir(d):
            continue
        try:
            docs = render_kustomize.render(d)
        except render_kustomize.RenderError as e:
            r.fail("K0", f"component {c}", f"render failed: {e}")
            continue
        checked += 1
        for p in image_policies(docs):
            check_image_policy(r, f"component {c} {name_of(p)}", p, component=c)
            if c == IMAGE_SIGNATURES_COMPONENT and not any("keys" in e for rule in (p.get("spec") or {}).get("rules") or []
                                                           for vi in rule.get("verifyImages") or [] for e in _entries(vi.get("attestors"))):
                r.fail("K17", f"component {c}", "the offline component must verify THYRON's signing key")
            found = found or c == IMAGE_SIGNATURES_COMPONENT
    if not found:
        r.fail("K17", COMPONENTS, f"no image-signature policy in components/{IMAGE_SIGNATURES_COMPONENT}")
    return checked


def dockerfile_bases(text):
    """(line number, image) for every FROM that names an image rather than an earlier stage."""
    stages, out = set(), []
    lines = text.splitlines()
    for i, line in enumerate(lines, 1):
        m = re.match(r"^\s*FROM\s+(.*)$", line, re.I)
        if not m:
            continue
        parts = [x for x in m.group(1).split() if not x.startswith("--")]
        if not parts:
            continue
        image = parts[0]
        if len(parts) >= 3 and parts[1].lower() == "as":
            stages.add(parts[2].lower())
        if image.lower() in stages or image == "scratch":
            continue
        out.append((i, image))
    return out


def check_release_builds(r, repo=None, workflow=None):
    """K18: base images pinned by digest; the release workflow builds every release image reproducibly and signs it."""
    repo = repo or REPO
    workflow = workflow or RELEASE_WORKFLOW
    for name, rel in RELEASE_DOCKERFILES.items():
        path = os.path.join(repo, rel)
        if not os.path.isfile(path):
            r.fail("K18", rel, f"release Dockerfile for {name} is missing")
            continue
        text = read(path)
        bases = dockerfile_bases(text)
        syntax = re.match(r"^#\s*syntax\s*=\s*(\S+)", text)
        if syntax and not PINNED_IMAGE.match(syntax.group(1)):
            r.fail("K18", f"{rel}:1", f"the Dockerfile frontend {syntax.group(1)} must be pinned by tag and digest")
        if not bases:
            r.fail("K18", rel, "no base image")
        for line, image in bases:
            if "$" in image:
                r.fail("K18", f"{rel}:{line}", f"base image {image} is set by a build argument; pin it in the Dockerfile")
            elif not PINNED_IMAGE.match(image):
                r.fail("K18", f"{rel}:{line}", f"base image {image} must be pinned by tag and digest (name:tag@sha256:...)")
    if not os.path.isfile(workflow):
        r.fail("K18", os.path.relpath(workflow, repo), "the release image workflow is missing")
        return
    text = read(workflow)
    for name, rel in RELEASE_DOCKERFILES.items():
        if rel not in text:
            r.fail("K18", os.path.relpath(workflow, repo), f"does not build {name} from {rel}")
    for needle, what in RELEASE_WORKFLOW_NEEDS.items():
        if needle not in text:
            r.fail("K18", os.path.relpath(workflow, repo), f"does not produce {what}")
    for i, line in enumerate(text.splitlines(), 1):
        m = USES.match(line)
        if m and not m.group(1).startswith("./") and not PINNED_ACTION.match(m.group(1)):
            r.fail("K18", f"{os.path.relpath(workflow, repo)}:{i}",
                   f"action {m.group(1)} must be pinned by full commit SHA (owner/repo@<40 hex>), with its version in a comment")


# --------------------------------------------------------------------------
# Production infrastructure (M16): K19 the Prometheus adapter, K20 the edge
# --------------------------------------------------------------------------

PLATFORM = os.path.join(INFRA, "k8s", "platform")
ADAPTER_DIR = os.path.join(PLATFORM, "prometheus-adapter")
ADAPTER_CONFIGMAP = "prometheus-adapter-thyron"
EXTERNAL_METRICS_API = "v1beta1.external.metrics.k8s.io"
DIGEST_PENDING = "thyron.io/digest-pending"
EDGE_ROUTING = os.path.join(TF, "deployments", "edge", "example", "routing.yaml")
HEALTH_READY = "/health/ready"
HOSTNAME = re.compile(r"^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$")


def external_metrics_used(docs):
    """Names of the External metrics the HorizontalPodAutoscalers of a render scale on."""
    names = set()
    for h in docs:
        if h.get("kind") != "HorizontalPodAutoscaler":
            continue
        for m in (h.get("spec") or {}).get("metrics") or []:
            if m.get("type") == "External":
                names.add((((m.get("external") or {}).get("metric") or {}).get("name")))
    return names - {None}


def check_adapter(r, docs=None, hpa_docs=None, pending=None):
    """K19: the Prometheus adapter install serves the worker autoscaler's External metrics. Returns pending images."""
    pending = [] if pending is None else pending
    where = "platform prometheus-adapter"
    if docs is None:
        try:
            docs = render_kustomize.render(ADAPTER_DIR)
        except (render_kustomize.RenderError, OSError) as e:
            r.fail("K19", where, f"the adapter install does not render: {e}")
            return pending
    if hpa_docs is None:
        hpa_docs = render_kustomize.render(os.path.join(OVERLAYS, "shared-cloud-prod"))
    by = {}
    for d in docs:
        by.setdefault(d.get("kind"), []).append(d)
    dep = next((d for d in by.get("Deployment", []) if d["metadata"]["name"] == "prometheus-adapter"), None)
    if dep is None:
        r.fail("K19", where, "no Deployment prometheus-adapter: the External metrics are not served")
        return pending
    ns = dep["metadata"].get("namespace")
    dw = f"{where} {name_of(dep)}"
    pod = pod_spec(dep) or {}
    # The pod hardening of K3/K4, except that the adapter needs its service account token.
    sub = Report()
    check_pod(sub, dw, pod)
    for e in sub.errors:
        if "automountServiceAccountToken" not in e:
            r.fail("K19", dw, e.split(": ", 1)[-1])
    if int((dep.get("spec") or {}).get("replicas") or 1) < 2:
        r.fail("K19", dw, "run at least 2 replicas: without the adapter the workers scale on CPU only")
    if not any(p for p in by.get("PodDisruptionBudget", []) if p["metadata"].get("namespace") == ns):
        r.fail("K19", where, "no PodDisruptionBudget for the adapter")
    # Image pinned by digest, or declared pending (listed; fails with --release).
    declared = ((dep["metadata"].get("annotations") or {}).get(DIGEST_PENDING) or "").split(",")
    for c in pod.get("containers") or []:
        image = c.get("image", "")
        if "@sha256:" in image:
            if not re.search(r"@sha256:[0-9a-f]{64}$", image):
                r.fail("K19", dw, f"image {image} has a malformed digest")
        elif image in [x.strip() for x in declared]:
            pending.append(f"K19 {dw}: image {image} is not pinned by digest yet (annotation {DIGEST_PENDING})")
        else:
            r.fail("K19", dw, f"image {image} must be pinned by digest (name:tag@sha256:...), or declared in annotation {DIGEST_PENDING}")
    # The rule file is mounted where --config points.
    container = (pod.get("containers") or [{}])[0]
    args = container.get("args") or []
    config = next((a.split("=", 1)[1] for a in args if a.startswith("--config=")), None)
    port = next((a.split("=", 1)[1] for a in args if a.startswith("--secure-port=")), None)
    mounts = {m.get("name"): m.get("mountPath") for m in container.get("volumeMounts") or []}
    vols = {v.get("name"): v for v in pod.get("volumes") or []}
    config_vol = next((n for n, v in vols.items() if (v.get("configMap") or {}).get("name") == ADAPTER_CONFIGMAP), None)
    if not config or not config_vol or mounts.get(config_vol) != os.path.dirname(config):
        r.fail("K19", dw, f"--config must name a file in the mounted ConfigMap {ADAPTER_CONFIGMAP}")
    if not any(a.startswith("--prometheus-url=") for a in args):
        r.fail("K19", dw, "--prometheus-url is not set")
    cm = next((d for d in by.get("ConfigMap", []) if d["metadata"]["name"] == ADAPTER_CONFIGMAP and d["metadata"].get("namespace") == ns), None)
    served = {}
    if cm is None:
        r.fail("K19", where, f"the rule file ConfigMap {ADAPTER_CONFIGMAP} is not in the adapter's namespace")
    else:
        key = os.path.basename(config or "config.yaml")
        try:
            rules = (yaml.safe_load((cm.get("data") or {}).get(key) or "") or {}).get("externalRules") or []
        except yaml.YAMLError as e:
            r.fail("K19", where, f"the rule file does not parse: {e}")
            rules = []
        for rule in rules:
            name = ((rule.get("name") or {}).get("as")) or (re.match(r"'?([a-zA-Z_:][a-zA-Z0-9_:]*)", rule.get("seriesQuery") or "") or [None, None])[1]
            served[name] = rule
    for metric in sorted(external_metrics_used(hpa_docs)):
        rule = served.get(metric)
        if rule is None:
            r.fail("K19", where, f"the worker autoscaler scales on External metric {metric}, which no externalRules entry serves")
            continue
        over = ((rule.get("resources") or {}).get("overrides") or {}).get("namespace") or {}
        if over.get("resource") != "namespace":
            r.fail("K19", where, f"{metric}: the rule must map the namespace label to the namespace resource, so each namespace reads its own queues")
        q = rule.get("metricsQuery") or ""
        if not re.search(r"\bmax\s+by\s*\(\s*queue\s*\)", q) or re.search(r"\bsum\b", q):
            r.fail("K19", where, f"{metric}: every worker reports the whole queue, so the rule takes max by (queue), never a sum")
    # The External metrics API points at the adapter's Service, with TLS verified.
    api = next((a for a in by.get("APIService", []) if a["metadata"]["name"] == EXTERNAL_METRICS_API), None)
    if api is None:
        r.fail("K19", where, f"no APIService {EXTERNAL_METRICS_API}")
    else:
        spec = api.get("spec") or {}
        svc_ref = spec.get("service") or {}
        svc = next((s for s in by.get("Service", []) if s["metadata"]["name"] == svc_ref.get("name") and s["metadata"].get("namespace") == svc_ref.get("namespace")), None)
        if svc is None or svc_ref.get("namespace") != ns:
            r.fail("K19", where, f"APIService {EXTERNAL_METRICS_API} does not point at the adapter's Service")
        else:
            sp = next((p for p in (svc.get("spec") or {}).get("ports") or [] if p.get("port") == svc_ref.get("port", 443)), None)
            cports = {p.get("name"): p.get("containerPort") for p in container.get("ports") or []}
            target = sp and (cports.get(sp.get("targetPort")) if isinstance(sp.get("targetPort"), str) else sp.get("targetPort"))
            if not sp or str(target) != str(port):
                r.fail("K19", where, "the adapter's Service does not reach its --secure-port")
        if spec.get("insecureSkipTLSVerify"):
            r.fail("K19", where, f"APIService {EXTERNAL_METRICS_API} must not skip TLS verification")
        if not spec.get("caBundle") and "cert-manager.io/inject-ca-from" not in (api["metadata"].get("annotations") or {}):
            r.fail("K19", where, f"APIService {EXTERNAL_METRICS_API} has no CA bundle (caBundle or cert-manager.io/inject-ca-from)")
    # The autoscaler controller may read External metrics.
    readers = {c["metadata"]["name"] for c in by.get("ClusterRole", [])
               if any("external.metrics.k8s.io" in (rule.get("apiGroups") or []) for rule in c.get("rules") or [])}
    if not any((b.get("roleRef") or {}).get("name") in readers and any(s.get("name") == "horizontal-pod-autoscaler" and s.get("namespace") == "kube-system"
                                                                           for s in b.get("subjects") or [])
               for b in by.get("ClusterRoleBinding", [])):
        r.fail("K19", where, "the autoscaler controller (kube-system/horizontal-pod-autoscaler) is not allowed to read External metrics")
    return pending


def control_plane_region_lists(rendered_planes=None):
    """{overlay: (region, [CONTROL_PLANE_REGIONS])} for the control-plane overlays."""
    planes = rendered_planes
    if planes is None:
        planes = {}
        for o in sorted(os.listdir(OVERLAYS)):
            if os.path.isdir(os.path.join(OVERLAYS, o)):
                try:
                    planes[o] = plane_of(render_kustomize.render(os.path.join(OVERLAYS, o)))
                except render_kustomize.RenderError:
                    continue
    return {o: (region, split_list(cfg.get("CONTROL_PLANE_REGIONS"))) for o, (plane, region, cfg) in planes.items() if plane == "control"}, planes


def check_edge(r, routing_path=None, planes=None):
    """K20: edge routing sends staff to every healthy control-plane region and customers to their home data plane only."""
    routing_path = routing_path or EDGE_ROUTING
    rel = os.path.relpath(routing_path, REPO)
    if not os.path.isfile(routing_path):
        r.fail("K20", rel, "the edge routing file is missing")
        return
    try:
        routing = yaml.safe_load(read(routing_path)) or {}
    except yaml.YAMLError as e:
        r.fail("K20", rel, f"does not parse: {e}")
        return
    control, planes = control_plane_region_lists(planes)
    regions = [str(x) for x in routing.get("control_plane_regions") or []]
    listed = {tuple(sorted(set(v))) for _, v in control.values()}
    if len(listed) == 1 and set(regions) != set(next(iter(listed))):
        r.fail("K20", rel, f"control_plane_regions {','.join(regions)} differ from the overlays' CONTROL_PLANE_REGIONS {','.join(next(iter(listed)))}")
    staff = routing.get("staff") or {}
    origins = staff.get("origins") or {}
    if set(origins) != set(regions):
        r.fail("K20", rel, "staff.origins must have exactly one origin per control-plane region")
    for region, o in origins.items():
        if not HOSTNAME.match(str((o or {}).get("host", ""))) or not HOSTNAME.match(str((o or {}).get("health_check_host", ""))):
            r.fail("K20", rel, f"staff origin {region} needs a host and a health_check_host")
    hc = routing.get("health_check") or {}
    if hc.get("path") != HEALTH_READY:
        r.fail("K20", rel, f"health checks must use {HEALTH_READY} (readiness: the API answers only with its database)")
    if routing.get("misdirected_requests") != "pass_through":
        r.fail("K20", rel, "misdirected_requests must be pass_through: a 421 goes back to the caller, never to another origin")
    data_overlays = {(cfg.get("THYRON_DEPLOYMENT_CODE"), region) for o, (plane, region, cfg) in planes.items() if plane == "data"}
    staff_hosts = set(staff.get("hostnames") or [])
    if not staff_hosts:
        r.fail("K20", rel, "staff.hostnames is empty")
    seen = {}
    for code, p in (routing.get("data_planes") or {}).items():
        p = p or {}
        pw = f"{rel} data_planes.{code}"
        for k in ("failover", "fallback", "secondary", "origins"):
            if k in p:
                r.fail("K20", pw, f"{k}: a data plane has one origin and no failover (its tenants are served only in their home region)")
        if not isinstance(p.get("origin"), dict) or not HOSTNAME.match(str(p["origin"].get("host", ""))):
            r.fail("K20", pw, "needs exactly one origin with a host")
        if (code, p.get("region")) not in data_overlays:
            r.fail("K20", pw, f"no data-plane overlay has THYRON_DEPLOYMENT_CODE {code} in THYRON_REGION {p.get('region')}")
        for h in p.get("hostnames") or []:
            if h in staff_hosts:
                r.fail("K20", pw, f"{h} is also a staff host name")
            if h in seen:
                r.fail("K20", pw, f"{h} is routed to {seen[h]} too")
            seen[h] = code
    # Each control-plane overlay accepts browser calls from the staff host names the edge serves.
    for o, (region, _) in control.items():
        cfg = planes[o][2]
        origins_ok = set(split_list(cfg.get("WEB_ALLOWED_ORIGINS")))
        for h in sorted(staff_hosts):
            if f"https://{h}" not in origins_ok:
                r.fail("K20", f"overlay {o} ConfigMap/core-api-config", f"WEB_ALLOWED_ORIGINS does not list https://{h}, the staff host name the edge sends there")


# --------------------------------------------------------------------------
# Terraform for the control plane, the national data plane and the edge (M16)
# --------------------------------------------------------------------------

CONTROL_PLANE_STACK = os.path.join("deployments", "control_plane")
NATIONAL_ROOT = "national_data_plane"
EDGE_STACK = os.path.join("deployments", "edge")
PLACEMENT_VARS = {
    CONTROL_PLANE_STACK: ("control_plane_regions", "control_plane_regions_setting", "region", "writer_region", "backup_region"),
    NATIONAL_ROOT: ("country_code", "deployment_code", "data_region", "backup_region", "allowed_data_locations",
                    "allowed_processing_locations", "allowed_backup_locations"),
}


def variable_default(text, name):
    body = next((b for m, b in blocks(text, rf'variable\s+"{name}"\s*\{{')), None)
    if body is None:
        return None, False
    return body, bool(re.search(r"^\s*default\s*=", body, re.M))


def hcl_string_list(body, key):
    m = re.search(rf"^\s*{key}\s*=\s*\[([^\]]*)\]", body, re.M)
    return re.findall(r'"([^"]+)"', m.group(1)) if m else None


def check_terraform_m16(r, planes=None):
    # T8: the control plane, one stack per region of CONTROL_PLANE_REGIONS.
    d = os.path.join(TF, CONTROL_PLANE_STACK)
    rel = os.path.relpath(d, TF)
    if not os.path.isdir(d):
        r.fail("T8", rel, "control-plane stack missing")
    else:
        text = tf_text(d)
        call = next((b for m, b in blocks(text, r'module\s+"contract"\s*\{')), "")
        if "modules/control-plane-contract" not in call:
            r.fail("T8", rel, "does not pass its placement through modules/control-plane-contract")
        for v in PLACEMENT_VARS[CONTROL_PLANE_STACK]:
            body, has_default = variable_default(text, v)
            if body is None:
                r.fail("T8", rel, f"variable {v} missing")
            elif has_default:
                r.fail("T8", rel, f"variable {v} has a default: every control-plane region is a required input")
            if not re.search(rf"^\s*{v}\s*=\s*var\.{v}\s*$", call, re.M):
                r.fail("T8", rel, f"{v} is not passed to the contract")
        if "module.contract.role" not in text:
            r.fail("T8", rel, "the database role must come from the contract (module.contract.role)")
        cc = tf_text(os.path.join(TF, "modules", "control-plane-contract"))
        for needle, what in (("length(var.control_plane_regions) >= 2", "at least two regions"),
                             ("contains(var.control_plane_regions, var.region)", "the stack's region in the list"),
                             ("contains(var.control_plane_regions, var.writer_region)", "the writer in the list"),
                             ("toset(var.control_plane_regions)", "the overlays' CONTROL_PLANE_REGIONS")):
            if needle not in cc:
                r.fail("T8", "modules/control-plane-contract", f"does not check {what}")
        impl = tf_text(os.path.join(TF, "modules", "aws", "control-plane-region"))
        db = next((b for m, b in blocks(impl, r'resource\s+"aws_db_instance"\s+"control_plane"\s*\{')), "")
        if not re.search(r"replicate_source_db\s*=\s*local\.writer\s*\?\s*null\s*:\s*var\.writer_database_reference", db):
            r.fail("T8", "modules/aws/control-plane-region", "the database must be the writer, or a replica of writer_database_reference")
        # One example root per region of the overlays' CONTROL_PLANE_REGIONS, all with the same list.
        control, _ = control_plane_region_lists(planes)
        overlay_sets = {tuple(sorted(set(v))) for _, v in control.values()}
        ex = os.path.join(d, "example")
        roots = sorted(x for x in os.listdir(ex) if os.path.isdir(os.path.join(ex, x))) if os.path.isdir(ex) else []
        seen_regions = []
        for root in roots:
            rt = tf_text(os.path.join(ex, root))
            region = re.search(r'^\s*region\s*=\s*"([^"]+)"', next((b for m, b in blocks(rt, r'module\s+"control_plane"\s*\{')), ""), re.M)
            regions = hcl_string_list(rt, "regions")
            setting = re.search(r'control_plane_regions_setting\s*=\s*"([^"]*)"', rt)
            if not region or regions is None or not setting:
                r.fail("T8", f"{rel}/example/{root}", "must set region, local.regions and control_plane_regions_setting literally")
                continue
            seen_regions.append(region.group(1))
            if set(split_list(setting.group(1))) != set(regions):
                r.fail("T8", f"{rel}/example/{root}", "control_plane_regions_setting differs from control_plane_regions")
            if len(overlay_sets) == 1 and set(regions) != set(next(iter(overlay_sets))):
                r.fail("T8", f"{rel}/example/{root}", f"lists {','.join(regions)}, not the overlays' CONTROL_PLANE_REGIONS")
            if not re.search(r'backend\s+"s3"\s*\{', rt):
                r.fail("T8", f"{rel}/example/{root}", "root module has no backend")
            for m, b in blocks(rt, r'provider\s+"aws"\s*\{'):
                if "allowed_account_ids" not in b:
                    r.fail("T8", f"{rel}/example/{root}", "aws provider does not pin allowed_account_ids")
        if len(overlay_sets) == 1:
            want = set(next(iter(overlay_sets)))
            if sorted(seen_regions) != sorted(want):
                r.fail("T8", f"{rel}/example", f"needs exactly one root per control-plane region ({','.join(sorted(want))}), found {','.join(sorted(seen_regions)) or 'none'}")

    # T9: the national data plane root takes every placement as a required input and names no region.
    d = os.path.join(TF, NATIONAL_ROOT)
    if not os.path.isdir(d):
        r.fail("T9", NATIONAL_ROOT, "national data plane root missing")
    else:
        text = tf_text(d)
        for v in PLACEMENT_VARS[NATIONAL_ROOT]:
            body, has_default = variable_default(text, v)
            if body is None:
                r.fail("T9", NATIONAL_ROOT, f"variable {v} missing")
            elif has_default:
                r.fail("T9", NATIONAL_ROOT, f"variable {v} has a default: no country, region or deployment is chosen in code")
        for m, b in blocks(text, r'provider\s+"aws"\s*\{'):
            if not re.search(r"^\s*region\s*=\s*var\.", b, re.M):
                r.fail("T9", NATIONAL_ROOT, "a provider's region must come from an input, never a literal")
            if "allowed_account_ids" not in b:
                r.fail("T9", NATIONAL_ROOT, "aws provider does not pin allowed_account_ids")
        if not re.search(r'backend\s+"s3"\s*\{', text):
            r.fail("T9", NATIONAL_ROOT, "root module has no backend")
        call = next((b for m, b in blocks(text, r'module\s+"shared_cloud"\s*\{')), "")
        for v in ("country_code", "deployment_code", "data_region"):
            if not re.search(rf"^\s*{v}\s*=\s*var\.{v}\s*$", call, re.M):
                r.fail("T9", NATIONAL_ROOT, f"{v} is not passed on to the deployment contract")
        contract = tf_text(os.path.join(TF, "modules", "deployment-contract"))
        for v, needle in (("country_code", "^[A-Z]{2}$"), ("deployment_code", "^[a-z0-9][a-z0-9-]{1,62}$"),
                          ("data_region", "contains(var.data_storage_locations")):
            body = next((b for m, b in blocks(contract, rf'variable\s+"{v}"\s*\{{')), "")
            if needle not in body:
                r.fail("T9", "modules/deployment-contract", f"{v} is not validated")
        sc = tf_text(os.path.join(TF, "deployments", "shared_cloud"))
        sc_call = next((b for m, b in blocks(sc, r'module\s+"contract"\s*\{')), "")
        for v in ("country_code", "deployment_code", "data_region"):
            if not re.search(rf"^\s*{v}\s*=\s*var\.{v}\s*$", sc_call, re.M):
                r.fail("T9", "deployments/shared_cloud", f"{v} is not passed to the contract")

    # T10: the edge checks /health/ready, gates staff on health, and gives customers one origin.
    d = os.path.join(TF, EDGE_STACK)
    if not os.path.isdir(d):
        r.fail("T10", EDGE_STACK, "edge stack missing")
        return
    text = tf_text(d)
    if "modules/edge-contract" not in next((b for m, b in blocks(text, r'module\s+"contract"\s*\{')), ""):
        r.fail("T10", EDGE_STACK, "does not pass its routing through modules/edge-contract")
    ec = tf_text(os.path.join(TF, "modules", "edge-contract"))
    for needle, what in (('var.health_check.path == "/health/ready"', "the readiness path"),
                         ('var.misdirected_requests == "pass_through"', "that a 421 is passed back"),
                         ("toset(keys(var.staff.origins)) == toset(var.control_plane_regions)", "one staff origin per control-plane region")):
        if needle not in ec:
            r.fail("T10", "modules/edge-contract", f"does not check {what}")
    ex = os.path.join(d, "example")
    if not os.path.isdir(ex):
        r.fail("T10", f"{EDGE_STACK}/example", "example root missing")
    else:
        et = tf_text(ex)
        if not re.search(r'backend\s+"s3"\s*\{', et):
            r.fail("T10", f"{EDGE_STACK}/example", "root module has no backend")
        for m, b in blocks(et, r'provider\s+"aws"\s*\{'):
            if "allowed_account_ids" not in b:
                r.fail("T10", f"{EDGE_STACK}/example", "aws provider does not pin allowed_account_ids")
        if "routing.yaml" not in et:
            r.fail("T10", f"{EDGE_STACK}/example", "must read its routing from routing.yaml (the file rule K20 checks)")
    dns = tf_text(os.path.join(TF, "modules", "aws", "edge-dns"))
    for m, b in blocks(dns, r'resource\s+"aws_route53_health_check"\s+"[^"]+"\s*\{'):
        if not re.search(r'type\s*=\s*"HTTPS"', b) or "resource_path" not in b:
            r.fail("T10", "modules/aws/edge-dns", "health checks are HTTPS checks of the contract's path")
    staff = [b for m, b in blocks(dns, r'resource\s+"aws_route53_record"\s+"staff"\s*\{')]
    if not staff or "health_check_id" not in staff[0] or "set_identifier" not in staff[0]:
        r.fail("T10", "modules/aws/edge-dns", "staff records must carry a health check and one answer per region")
    for b in [b for m, b in blocks(dns, r'resource\s+"aws_route53_record"\s+"customer"\s*\{')] or [None]:
        if b is None:
            r.fail("T10", "modules/aws/edge-dns", "no customer records")
        elif re.search(r"(failover|latency|geolocation|geoproximity|weighted|multivalue)_routing_policy|health_check_id|set_identifier", b):
            r.fail("T10", "modules/aws/edge-dns", "customer records have one origin: no routing policy, health-check failover or second answer")


# --------------------------------------------------------------------------
# Terraform on Contabo (M19, D-37): the same contracts, no default region
# --------------------------------------------------------------------------

CONTABO_CONTROL_PLANE_STACK = os.path.join("deployments", "control_plane_contabo")
CONTABO_SHARED_CLOUD_STACK = os.path.join("deployments", "shared_cloud_contabo")
CONTABO_ENVIRONMENTS = os.path.join("environments", "contabo")
CONTABO_CREDENTIAL_ATTRS = ("oauth2_client_id", "oauth2_client_secret", "oauth2_user", "oauth2_pass")


def contabo_dirs():
    """Every directory of Terraform for Contabo (modules, stacks, roots, environments)."""
    out = []
    for dirpath, dirs, files in os.walk(TF):
        dirs[:] = [x for x in dirs if x != ".terraform"]
        parts = os.path.relpath(dirpath, TF).split(os.sep)
        if any("contabo" in part for part in parts) and any(f.endswith(".tf") for f in files):
            out.append(dirpath)
    return sorted(out)


def check_terraform_contabo(r, planes=None):
    """T11: Contabo stacks meet the M16 contracts; no Contabo region, location or credential is chosen in code."""
    # The control plane on Contabo: the contract, its placement, the role, one root per region.
    d = os.path.join(TF, CONTABO_CONTROL_PLANE_STACK)
    rel = os.path.relpath(d, TF)
    if not os.path.isdir(d):
        r.fail("T11", rel, "Contabo control-plane stack missing")
    else:
        text = tf_text(d)
        call = next((b for m, b in blocks(text, r'module\s+"contract"\s*\{')), "")
        if "modules/control-plane-contract" not in call:
            r.fail("T11", rel, "does not pass its placement through modules/control-plane-contract")
        for v in PLACEMENT_VARS[CONTROL_PLANE_STACK]:
            body, has_default = variable_default(text, v)
            if body is None or has_default:
                r.fail("T11", rel, f"variable {v} missing or with a default")
            if not re.search(rf"^\s*{v}\s*=\s*var\.{v}\s*$", call, re.M):
                r.fail("T11", rel, f"{v} is not passed to the contract")
        if not re.search(r"^\s*role\s*=\s*module\.contract\.role\s*$", text, re.M):
            r.fail("T11", rel, "the database role must come from the contract (module.contract.role)")
        control, _ = control_plane_region_lists(planes)
        overlay_sets = {tuple(sorted(set(v))) for _, v in control.values()}
        ex = os.path.join(d, "example")
        roots = sorted(x for x in os.listdir(ex) if os.path.isdir(os.path.join(ex, x))) if os.path.isdir(ex) else []
        seen = []
        for root in roots:
            rt = tf_text(os.path.join(ex, root))
            region = re.search(r'^\s*region\s*=\s*"([^"]+)"', next((b for m, b in blocks(rt, r'module\s+"control_plane"\s*\{')), ""), re.M)
            regions = hcl_string_list(rt, "regions")
            if not region or regions is None:
                r.fail("T11", f"{rel}/example/{root}", "must set region and local.regions literally")
                continue
            seen.append(region.group(1))
            if len(overlay_sets) == 1 and set(regions) != set(next(iter(overlay_sets))):
                r.fail("T11", f"{rel}/example/{root}", "lists other regions than the overlays' CONTROL_PLANE_REGIONS")
            if not re.search(r'backend\s+"s3"\s*\{', rt):
                r.fail("T11", f"{rel}/example/{root}", "root module has no backend")
        if len(overlay_sets) == 1 and sorted(seen) != sorted(next(iter(overlay_sets))):
            r.fail("T11", f"{rel}/example", "needs exactly one root per control-plane region")

    # The shared cloud on Contabo: the deployment contract with every location kind.
    d = os.path.join(TF, CONTABO_SHARED_CLOUD_STACK)
    rel = os.path.relpath(d, TF)
    if not os.path.isdir(d):
        r.fail("T11", rel, "Contabo shared-cloud stack missing")
    else:
        text = tf_text(d)
        outs = [b for m, b in blocks(text, r'output\s+"deployment_registration"\s*\{')]
        if not outs or "module.contract.deployment_registration" not in outs[0]:
            r.fail("T11", rel, "must output deployment_registration = module.contract.deployment_registration")
        call = next((b for m, b in blocks(text, r'module\s+"contract"\s*\{')), "")
        if "modules/deployment-contract" not in call or not re.search(r'technical_mode\s*=\s*"shared_cloud"', call):
            r.fail("T11", rel, "does not call the deployment-contract module as shared_cloud")
        for v, allowed in LOCATION_VARS.items():
            for name in (v, allowed):
                if not re.search(rf"^\s*{name}\s*=\s*var\.{name}\s*$", call, re.M):
                    r.fail("T11", rel, f"{name} is not passed to the contract")
        for v in ("region", "backup_region", "evidence_store"):
            body, has_default = variable_default(text, v)
            if body is None or has_default:
                r.fail("T11", rel, f"variable {v} missing or with a default")
        for c in ("contains(var.data_storage_locations, var.region)", "contains(var.backup_locations, var.backup_region)",
                  "contains(var.data_storage_locations, var.evidence_store.location)"):
            if c not in text:
                r.fail("T11", rel, f"does not check {c}")

    # Environments on Contabo: separate state per environment.
    keys = {}
    for env in ENVIRONMENTS:
        d = os.path.join(TF, CONTABO_ENVIRONMENTS, env)
        rel = os.path.relpath(d, TF)
        if not os.path.isdir(d):
            r.fail("T11", rel, "Contabo environment missing")
            continue
        text = tf_text(d)
        if "deployments/shared_cloud_contabo" not in text:
            r.fail("T11", rel, "does not use deployments/shared_cloud_contabo")
        if not re.search(r'backend\s+"s3"\s*\{', text):
            r.fail("T11", rel, "root module has no backend")
        hcl = os.path.join(d, "backend.hcl")
        if os.path.isfile(hcl):
            b = re.search(r'^\s*bucket\s*=\s*"([^"]+)"', read(hcl), re.M)
            k = re.search(r'^\s*key\s*=\s*"([^"]+)"', read(hcl), re.M)
            keys[env] = (b and b.group(1), k and k.group(1))
        else:
            r.fail("T11", rel, "backend.hcl missing")
    if len(set(keys.values())) != len(keys):
        r.fail("T11", CONTABO_ENVIRONMENTS, "environments share a state bucket and key")

    # Everywhere on Contabo: no default region, no credential, no in-place reinstall, no public bucket.
    for d in contabo_dirs():
        rel = os.path.relpath(d, TF)
        text = tf_text(d)
        for v in ("contabo_region", "region", "backup_region"):
            body, has_default = variable_default(text, v)
            if body is not None and has_default:
                r.fail("T11", rel, f"variable {v} has a default: Contabo regions are the owner's choice")
        for m, b in blocks(text, r'provider\s+"contabo"\s*\{'):
            for a in CONTABO_CREDENTIAL_ATTRS:
                if re.search(rf"^\s*{a}\s*=", b, re.M):
                    r.fail("T11", rel, f"provider sets {a}: Contabo credentials come from the environment")
        for m, b in blocks(text, r'resource\s+"contabo_instance"\s+"[^"]+"\s*\{'):
            if not re.search(r"^\s*region\s*=\s*var\.contabo_region\s*$", b, re.M):
                r.fail("T11", rel, "a server's region must be var.contabo_region (Contabo's default region is never used)")
            if re.search(r"^\s*root_password\s*=", b, re.M):
                r.fail("T11", rel, "a server has a root password: SSH keys only")
            ign = re.search(r"ignore_changes\s*=\s*\[([^\]]*)\]", b)
            if not ign or not all(x in ign.group(1) for x in ("user_data", "image_id", "ssh_keys")):
                r.fail("T11", rel, "a server must ignore changes to user_data, image_id and ssh_keys (Contabo reinstalls on them)")
        for m, b in blocks(text, r'resource\s+"contabo_object_storage_bucket"\s+"[^"]+"\s*\{'):
            if not re.search(r"^\s*public_sharing\s*=\s*false\s*$", b, re.M):
                r.fail("T11", rel, "a bucket must set public_sharing = false")


HETZNER_CREDENTIAL_ATTRS = ("minio_user", "minio_password", "minio_access_key", "minio_secret_key", "minio_session_token")


def hetzner_dirs():
    """Every directory of Terraform for Hetzner (modules, stacks, roots)."""
    out = []
    for dirpath, dirs, files in os.walk(TF):
        dirs[:] = [x for x in dirs if x != ".terraform"]
        parts = os.path.relpath(dirpath, TF).split(os.sep)
        if any("hetzner" in part for part in parts) and any(f.endswith(".tf") for f in files):
            out.append(dirpath)
    return sorted(out)


def check_terraform_hetzner(r):
    """T12: the backup copies at a second provider choose no location and hold no credential in code."""
    dirs = hetzner_dirs()
    if not any(os.path.relpath(d, TF) == os.path.join("modules", "hetzner", "backup-target") for d in dirs):
        r.fail("T12", "modules/hetzner/backup-target", "Hetzner backup module missing")
    for d in dirs:
        rel = os.path.relpath(d, TF)
        text = tf_text(d)
        for v in ("hetzner_location", "region"):
            body, has_default = variable_default(text, v)
            if body is not None and has_default:
                r.fail("T12", rel, f"variable {v} has a default: backup locations are the owner's choice")
        for m, b in blocks(text, r'provider\s+"minio"\s*\{'):
            for a in HETZNER_CREDENTIAL_ATTRS:
                if re.search(rf"^\s*{a}\s*=", b, re.M):
                    r.fail("T12", rel, f"provider sets {a}: the S3 keys come from MINIO_USER and MINIO_PASSWORD in the environment")
        for m, b in blocks(text, r'resource\s+"minio_s3_bucket"\s+"[^"]+"\s*\{'):
            if not re.search(r'^\s*acl\s*=\s*"private"\s*$', b, re.M):
                r.fail("T12", rel, 'a bucket must set acl = "private"')
            if not re.search(r"prevent_destroy\s*=\s*true", b):
                r.fail("T12", rel, "a backup bucket must be protected from destruction (prevent_destroy)")
    d = os.path.join(TF, CONTABO_SHARED_CLOUD_STACK)
    if os.path.isdir(d):
        text = tf_text(d)
        rel = os.path.relpath(d, TF)
        for c in ("var.backup_copy_target.region == var.backup_region",
                  "(var.backup_object_storage_id == null) != (var.backup_copy_target == null)"):
            if c not in text:
                r.fail("T12", rel, f"does not check {c}")


def check_kubernetes(r, rendered=None):
    overlays = sorted(d for d in os.listdir(OVERLAYS) if os.path.isdir(os.path.join(OVERLAYS, d)))
    if not overlays:
        r.fail("K0", OVERLAYS, "no overlays")
    planes = {}
    for o in overlays:
        if rendered:
            path = os.path.join(rendered, f"{o}.yaml")
            if not os.path.isfile(path):
                r.fail("K0", o, f"rendered file {path} missing")
                continue
            docs = render_kustomize.load_yaml_docs(path)
        else:
            try:
                docs = render_kustomize.render(os.path.join(OVERLAYS, o))
            except render_kustomize.RenderError as e:
                r.fail("K0", o, f"render failed: {e}")
                continue
        check_overlay(r, o, docs)
        planes[o] = plane_of(docs)
    check_control_planes(r, planes)
    return overlays


# --------------------------------------------------------------------------
# Terraform (text level: no HCL parser is assumed to be installed)
# --------------------------------------------------------------------------

def read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def strip_comments(text):
    out = []
    for line in text.splitlines():
        s = re.sub(r"(^|\s)(#|//).*$", "", line)
        out.append(s)
    return "\n".join(out)


def blocks(text, header_regex):
    """Yield (header match, body) for blocks whose header matches; braces counted outside strings."""
    for m in re.finditer(header_regex, text):
        i = text.index("{", m.end() - 1)
        depth, j, in_str = 0, i, False
        while j < len(text):
            ch = text[j]
            if in_str:
                if ch == "\\":
                    j += 1
                elif ch == '"':
                    in_str = False
            elif ch == '"':
                in_str = True
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    yield m, text[i + 1:j]
                    break
            j += 1


def tf_files(directory):
    return [os.path.join(directory, f) for f in sorted(os.listdir(directory)) if f.endswith(".tf")]


def tf_text(directory):
    return "\n".join(strip_comments(read(p)) for p in tf_files(directory))


def registration_columns():
    sql = read(MIGRATION_0004)
    m = re.search(r"CREATE TABLE commercial\.deployment_registrations \((.*?)\n\);", sql, re.S)
    if not m:
        return None
    cols = []
    for line in m.group(1).splitlines():
        t = line.strip()
        if not t or t.startswith("--") or t.upper().startswith(("FOREIGN KEY", "CHECK", "UNIQUE", "PRIMARY KEY", "CONSTRAINT", "(", ")")):
            continue
        cols.append(t.split()[0])
    return set(cols) - DB_GENERATED


def check_terraform(r):
    contract_dir = os.path.join(TF, "modules", "deployment-contract")
    contract = tf_text(contract_dir)

    # T1: registration keys equal the table's columns.
    cols = registration_columns()
    if not cols:
        r.fail("T1", MIGRATION_0004, "commercial.deployment_registrations not found")
    reg = list(blocks(contract, r"registration\s*=\s*\{"))
    if not reg:
        r.fail("T1", contract_dir, "registration object not found")
    else:
        keys = set(re.findall(r"^\s*([a-z_]+)\s*=", reg[0][1], re.M))
        if cols and keys != cols:
            r.fail("T1", contract_dir, f"registration keys differ from the table: missing {sorted(cols - keys)}, extra {sorted(keys - cols)}")
    if 'output "deployment_registration"' not in contract:
        r.fail("T1", contract_dir, "does not output deployment_registration")

    for stack in STACKS:
        d = os.path.join(TF, "deployments", stack)
        if not os.path.isdir(d):
            r.fail("T1", d, "stack missing")
            continue
        text = tf_text(d)
        outs = [b for m, b in blocks(text, r'output\s+"deployment_registration"\s*\{')]
        if not outs or "module.contract.deployment_registration" not in outs[0]:
            r.fail("T1", d, "must output deployment_registration = module.contract.deployment_registration")
        contract_calls = [b for m, b in blocks(text, r'module\s+"contract"\s*\{')]
        if not contract_calls or "modules/deployment-contract" not in contract_calls[0]:
            r.fail("T1", d, "does not call the deployment-contract module")
            continue
        call = contract_calls[0]
        # T2
        for v, allowed in LOCATION_VARS.items():
            if not re.search(rf'variable\s+"{v}"\s*\{{', text):
                r.fail("T2", d, f"variable {v} is not declared separately")
            if not re.search(rf"^\s*{v}\s*=\s*var\.{v}\s*$", call, re.M):
                r.fail("T2", d, f"{v} is not passed to the contract as var.{v}")
            if not re.search(rf"^\s*{allowed}\s*=\s*var\.{allowed}\s*$", call, re.M):
                r.fail("T2", d, f"{allowed} is not passed to the contract")
        if "technical_mode" not in call:
            r.fail("T1", d, "technical_mode not passed to the contract")

    for v, allowed in LOCATION_VARS.items():
        if not re.search(rf'variable\s+"{v}"\s*\{{', contract):
            r.fail("T2", contract_dir, f"variable {v} missing")
        body = next((b for m, b in blocks(contract, rf'variable\s+"{v}"\s*\{{')), "")
        if f"setsubtract(var.{v}, var.{allowed})" not in body:
            r.fail("T2", contract_dir, f"{v} is not validated against {allowed}")

    # T3
    body = next((b for m, b in blocks(contract, r'variable\s+"customer_key_references"\s*\{')), "")
    if "var.customer_managed_keys_required" not in body:
        r.fail("T3", contract_dir, "customer_key_references is not validated against customer_managed_keys_required")

    # T4
    net = tf_text(os.path.join(TF, "modules", "aws", "network"))
    for m, b in blocks(net, r'resource\s+"aws_route"\s+"[^"]+"\s*\{'):
        if "aws_route_table.data" in b:
            r.fail("T4", "modules/aws/network", "a route targets the data-tier route table")
    if re.search(r"map_public_ip_on_launch\s*=\s*true", net):
        r.fail("T4", "modules/aws/network", "a subnet assigns public addresses")

    # T5
    plane_a = tf_text(os.path.join(TF, "deployments", "hybrid", "plane_a"))
    for forbidden in ("modules/aws/postgres", "modules/aws/object-storage", "modules/aws/redis", "modules/aws/data-plane",
                      "aws_db_instance", "aws_s3_bucket", "aws_elasticache"):
        if forbidden in plane_a:
            r.fail("T5", "deployments/hybrid/plane_a", f"holds a customer data store ({forbidden})")

    # T6
    buckets, keys, accounts = {}, {}, {}
    for env in ENVIRONMENTS:
        d = os.path.join(TF, "environments", env)
        if not os.path.isdir(d):
            r.fail("T6", d, "environment missing")
            continue
        hcl = os.path.join(d, "backend.hcl")
        if os.path.isfile(hcl):
            b = re.search(r'^\s*bucket\s*=\s*"([^"]+)"', read(hcl), re.M)
            k = re.search(r'^\s*key\s*=\s*"([^"]+)"', read(hcl), re.M)
            buckets[env] = b and b.group(1)
            keys[env] = k and k.group(1)
        else:
            r.fail("T6", d, "backend.hcl missing")
        tfvars = os.path.join(d, "terraform.tfvars")
        a = re.search(r'^\s*account_id\s*=\s*"([0-9]{12})"', read(tfvars), re.M) if os.path.isfile(tfvars) else None
        accounts[env] = a and a.group(1)
        if not a:
            r.fail("T6", d, "terraform.tfvars has no account_id")
    for name, values in (("state bucket", buckets), ("state key", keys), ("account", accounts)):
        seen = [v for v in values.values() if v]
        if len(set(seen)) != len(seen):
            r.fail("T6", "environments", f"dev, staging and prod share a {name}")

    roots = [os.path.join(TF, "environments", e) for e in ENVIRONMENTS]
    # The shared cloud's roots are the environments; the other stacks ship an example root.
    for stack in [s for s in STACKS if s != "shared_cloud"] + ["hybrid/plane_a"]:
        ex = os.path.join(TF, "deployments", stack, "example")
        if os.path.isdir(ex):
            roots.append(ex)
        else:
            r.fail("T6", ex, "example root missing")
    for root in roots:
        if not os.path.isdir(root):
            continue
        text = tf_text(root)
        if not re.search(r'backend\s+"s3"\s*\{', text):
            r.fail("T6", root, "root module has no backend")
        for m, b in blocks(text, r'provider\s+"aws"\s*\{'):
            if "allowed_account_ids" not in b:
                r.fail("T6", root, "aws provider does not pin allowed_account_ids")

    # T7
    for dirpath, dirs, files in os.walk(TF):
        dirs[:] = [x for x in dirs if x != ".terraform"]
        for f in files:
            if not f.endswith((".tf", ".tfvars", ".hcl")):
                continue
            p = os.path.join(dirpath, f)
            text = strip_comments(read(p))
            if re.search(r'^\s*(password|master_password|auth_token|secret_key|access_key|token)\s*=\s*"[^"]+"', text, re.M | re.I):
                r.fail("T7", p, "literal credential")
            for pat in SECRET_VALUE:
                if pat.search(text):
                    r.fail("T7", p, "credential-looking value")


def main(argv):
    rendered = None
    args = list(argv[1:])
    # --release: what is only pending in development (an image not yet pinned by digest) fails.
    release = "--release" in args
    args = [a for a in args if a != "--release"]
    if len(args) == 2 and args[0] == "--rendered":
        rendered = args[1]
    elif args:
        print("usage: check_policies.py [--rendered DIR] [--release]", file=sys.stderr)
        return 2
    r = Report()
    overlays = check_kubernetes(r, rendered)
    components = check_components(r)
    check_release_builds(r)
    pending = check_adapter(r)
    check_edge(r)
    check_terraform(r)
    check_terraform_m16(r)
    check_terraform_contabo(r)
    check_terraform_hetzner(r)
    for p in pending:
        if release:
            r.errors.append(p)
        else:
            print(f"pending: {p}")
    if r.errors:
        for e in r.errors:
            print(e)
        print(f"{len(r.errors)} policy violation(s)")
        return 1
    print(f"policy checks passed: {len(overlays)} Kubernetes overlays, {len(STACKS)} deployment stacks, {len(ENVIRONMENTS)} environments, "
          f"{components} components, {len(RELEASE_DOCKERFILES)} release images, the Prometheus adapter, the edge routing"
          + (f" ({len(pending)} pending, failing with --release)" if pending else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
