#!/usr/bin/env python3
"""THYRON sovereign installation kit (spec 10 §6.3-§6.4; ADR-0035 §8; M14).

Installs THYRON on a private or sovereign site, offline, from a signed
release bundle:

    python3 -I tools/sovereign-install/sovereign_install.py \\
        --site site.json --bundle BUNDLE_DIR --licence licence.signed.json \\
        --trusted-keys trusted-keys.json --state STATE_DIR --out OUT_DIR \\
        [--dry-run] [--thyron-release '["thyron-release"]'] [--model-pack FILE] \\
        [--weights DIR] [--secrets-out FILE] [--at ISO-TIME] [--json]

In order:

  1. verify, with thyron-release, the bundle (signature, every file), its
     signed image attestation (every image by digest, with its SBOM, build
     provenance and signatures; M15), the cancellation list it carries (refusing one older than the site has
     recorded), the licence (offline, against the bundle's version and the
     list) and, when AI is configured, the signed model pack;
  2. check the site description (thyron.site-description/1 with an
     "installation" block) and refuse on any item of the refusal list;
  3. render the Kubernetes manifests for the site from the bundle's
     on-premises overlay, pinned to the bundle's image digests in the site's
     registry, and hold them to the bundle's policy checks;
  4. load the images from the bundle into the site's registry (skopeo), with
     their cosign signatures and attestations for the admission controller;
  5. check the cluster's prerequisites (labelled namespaces, Secrets the
     customer created), apply the foundations and the migration Job, wait for
     it, then apply the application and wait for its rollout;
  6. create the first administrator invitation, for the customer's own
     administrator through the site's own API and the site's own staff sign-in
     (no THYRON account is involved);
  7. run `thyron-release verify-site` and write the installation record.

Refusals (nothing is changed when any applies): see REFUSALS below.

--dry-run verifies, checks and renders (into --out) and prints the plan; it
runs no cluster, registry or API command and writes nothing to --state.
Every step checks first and does only what is not done yet, so a second run
of the same installation changes nothing.

The thyron-release program must come from the verification kit delivered
with the trusted-keys file, never from the bundle it verifies. The renderer
and the policy checks are taken from the bundle only after it has verified.

Exit status: 0 installed and verified (or the dry run found no refusal);
1 refused, a step failed, or verify-site failed; 2 usage error; 3 installed,
and verify-site reports items for people to review. Python 3 and PyYAML only.
"""
import argparse
import datetime as dt
import hashlib
import importlib.util
import ipaddress
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request

import yaml

RECORD_FORMAT = "thyron.installation-record/1"
INSTALLATION_FORMAT = "thyron.installation/1"
SITE_FORMAT = "thyron.site-description/1"
NAMESPACE = "thyron"
REVOCATION_FILE = "thyron-revocations.json"
IMAGE_ATTESTATION_FILE = "thyron-images.json"
OVERLAY_IN_BUNDLE = os.path.join("k8s", "overlays", "on-premises")
RENDERER_IN_BUNDLE = os.path.join("tools", "render_kustomize.py")
POLICIES_IN_BUNDLE = os.path.join("tools", "check_policies.py")
# A region code in the national configuration's vocabulary (the site's THYRON_REGION, M15).
REGION_CODE = re.compile(r"^[a-z0-9][a-z0-9-]{1,40}$")
KEY_PURPOSES = ("database", "object_storage", "vault", "backups")
KEY_MANAGEMENT = ("kmip", "vault")
SECRET_MODES = ("external_secrets", "customer_created")
# The Secrets the workloads read, and the keys each must hold (infra/k8s/overlays/on-premises/README.md).
REQUIRED_SECRETS = {
    "core-api-secrets": ["DATABASE_URL", "VAULT_TOKEN"],
    "worker-secrets": ["DATABASE_URL", "WORKER_DATABASE_URL", "VAULT_TOKEN"],
    "migrate-secrets": ["PGHOST", "PGDATABASE", "PGUSER", "PGPASSWORD"],
    "database-ca": ["ca.pem"],
}
ROLE_NAMESPACES = {"ingress": "the ingress controller", "observability": "the OpenTelemetry collector"}
MODEL_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$")
LOCATION = re.compile(r"^[a-z0-9][a-z0-9-]{1,40}$")
HOST = re.compile(r"^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$")
K8S_NAME = re.compile(r"^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$")
REGISTRY = re.compile(r"^[a-z0-9.-]+(:[0-9]{1,5})?(/[a-z0-9._-]+)*$")
EMAIL = re.compile(r"^[^@\s]+@([^@\s]+\.[^@\s]+)$")
UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
DIGEST = re.compile(r"^sha256:[0-9a-f]{64}$")

# The refusal list: every code the installer refuses on, with what it means.
REFUSALS = {
    "usage.site_invalid": "the site description or its installation block is incomplete or malformed",
    "bundle.invalid": "the release bundle does not verify (signature, or a file added, missing or altered)",
    "bundle.incomplete": "the bundle lacks the on-premises overlay, the renderer, the cancellation list or an image",
    "revocations.invalid": "the cancellation list does not verify",
    "revocations.older_than_recorded": "the cancellation list is older than the one this site has already accepted",
    "licence.invalid": "the licence does not verify offline",
    "licence.cancelled": "the licence is suspended or terminated by the cancellation list",
    "licence.version_not_covered": "the licence does not cover the bundle's version",
    "licence.in_grace": "the licence is in its grace period: no deployment goes live under a licence in grace (ADR-0035)",
    "licence.site_mismatch": "the licence's deployment model or jurisdictions do not cover this site",
    "site.not_customer_operated": "the site is not a private, customer-operated deployment",
    "site.declared_failure": "the site description already fails a sovereignty check on its own declarations",
    "site.no_region": "the registration names no processing location, so the site has no region (THYRON_REGION)",
    "keys.customer_keys_missing": "a sovereign site lacks customer-managed keys in the customer's own key management",
    "access.standing_vendor_access": "standing vendor access is requested or recorded",
    "ai.location_not_registered": "the inference server's location is not a registered AI processing location",
    "ai.model_pack_missing": "AI is configured without a signed model pack",
    "ai.model_pack_invalid": "the model pack does not verify, or is for another model",
    "admin.vendor_address": "the first administrator's address is not the customer's",
    "images.unsigned": "the bundle carries no signed image attestation: its images are unsigned (M15)",
    "images.mismatch": "the image attestation does not verify, or an image, its digest, SBOM, provenance or signature differs from it",
    "install.downgrade": "the bundle is older than the version this site runs",
    "render.policy": "the rendered manifests fail the bundle's policy checks or pin an image outside the bundle",
}


class UsageError(Exception):
    pass


class StepFailed(Exception):
    pass


def now_utc():
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0)


def iso(t):
    return t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def read_json(path, what):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except OSError:
        raise UsageError(f"cannot read {what} {path}")
    except ValueError:
        raise UsageError(f"{what} {path} is not valid JSON")


def version_key(v):
    m = re.match(r"^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?", v or "")
    if not m:
        return None
    pre = m.group(4)
    # A release sorts after its pre-releases.
    return (int(m.group(1)), int(m.group(2)), int(m.group(3)), 1 if pre is None else 0, pre or "")


# --------------------------------------------------------------------------
# External programs
# --------------------------------------------------------------------------

class ReleaseTool:
    """Runs thyron-release (packages/release-tools) with --json."""

    def __init__(self, command):
        self.command = list(command)

    def run(self, args):
        try:
            p = subprocess.run(self.command + list(args) + ["--json"], capture_output=True, text=True, timeout=600)
        except (OSError, subprocess.TimeoutExpired) as e:
            raise UsageError(f"cannot run thyron-release ({' '.join(self.command)}): {e}")
        data = None
        try:
            data = json.loads(p.stdout) if p.stdout.strip() else None
        except ValueError:
            data = None
        return p.returncode, data, p.stderr


class Executor:
    """Runs cluster and registry commands without a shell. In a dry run it only records them."""

    def __init__(self, dry_run):
        self.dry_run = dry_run
        self.log = []

    def check(self, cmd):
        """A read-only probe: (exit code, output). In a dry run nothing is probed and the step is planned."""
        self.log.append({"probe": cmd})
        if self.dry_run:
            return None, ""
        try:
            p = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
        except OSError as e:
            raise StepFailed(f"cannot run {cmd[0]}: {e}")
        return p.returncode, p.stdout

    def run(self, cmd, timeout=3600):
        if self.dry_run:
            self.log.append({"planned": cmd})
            return ""
        self.log.append({"run": cmd})
        try:
            p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        except (OSError, subprocess.TimeoutExpired) as e:
            raise StepFailed(f"{cmd[0]} could not be run: {e}")
        if p.returncode != 0:
            # The command's own error output, shortened; commands here never carry secrets in arguments.
            raise StepFailed(f"{' '.join(cmd[:3])} failed (exit {p.returncode}): {p.stderr.strip()[-400:]}")
        return p.stdout


def http_json(method, url, token, body=None, ca_file=None, timeout=60):
    """The site API, with the site's own staff token. The token is sent, never logged or recorded."""
    import ssl
    ctx = ssl.create_default_context(cafile=ca_file) if url.startswith("https://") else None
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={
        "Authorization": f"Bearer {token}", "Content-Type": "application/json", "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as r:
            return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        try:
            problem = json.loads(e.read() or b"null")
        except ValueError:
            problem = None
        return e.code, problem
    except (urllib.error.URLError, OSError) as e:
        raise StepFailed(f"the site API at {url.split('/api/')[0]} could not be reached: {getattr(e, 'reason', e)}")


# --------------------------------------------------------------------------
# The site description
# --------------------------------------------------------------------------

def _cidrs(v, path, errors):
    if not isinstance(v, list) or not v:
        errors.append(f"{path} must list at least one address range")
        return
    for c in v:
        try:
            ipaddress.ip_network(c, strict=True)
        except (ValueError, TypeError):
            errors.append(f"{path}: {c!r} is not an address range such as 10.0.0.0/24")


def _https(v, path, errors):
    if not isinstance(v, str) or not re.match(r"^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._~/%:-]*)?$", v):
        errors.append(f"{path} must be an https URL")


def check_installation(site):
    """Shape of the installation block. Returns error messages (usage.site_invalid)."""
    e = []
    if not isinstance(site, dict) or site.get("format") != SITE_FORMAT:
        return [f"the site description must be a {SITE_FORMAT} document"]
    inst = site.get("installation")
    if not isinstance(inst, dict):
        return ["the site description has no installation block"]
    if inst.get("format") != INSTALLATION_FORMAT:
        e.append(f"installation.format must be {INSTALLATION_FORMAT}")
    if not isinstance(inst.get("hostname"), str) or not HOST.match(inst["hostname"]):
        e.append("installation.hostname must be a DNS name")
    if not isinstance(inst.get("ingress_class"), str) or not K8S_NAME.match(inst["ingress_class"]):
        e.append("installation.ingress_class must name the site's ingress class")
    if inst.get("tls_secret") is not None and (not isinstance(inst["tls_secret"], str) or not K8S_NAME.match(inst["tls_secret"])):
        e.append("installation.tls_secret must be a Secret name")
    if not isinstance(inst.get("registry"), str) or not REGISTRY.match(inst["registry"]):
        e.append("installation.registry must be the site registry and path, e.g. registry.site.example/thyron")
    idp = inst.get("identity")
    if not isinstance(idp, dict):
        e.append("installation.identity is required")
    else:
        _https(idp.get("issuer"), "installation.identity.issuer", e)
        _https(idp.get("jwks_uri"), "installation.identity.jwks_uri", e)
        if not isinstance(idp.get("web_client_id"), str) or not idp["web_client_id"].strip():
            e.append("installation.identity.web_client_id is required")
    _https(inst.get("credential_vault"), "installation.credential_vault", e)
    db = inst.get("database")
    if not isinstance(db, dict) or db.get("mode") not in ("external", "in_cluster"):
        e.append("installation.database.mode must be external or in_cluster")
    elif db["mode"] == "external" or db.get("cidrs") is not None:
        _cidrs(db.get("cidrs"), "installation.database.cidrs", e)
    store = inst.get("object_storage")
    if not isinstance(store, dict):
        e.append("installation.object_storage is required")
    else:
        _https(store.get("endpoint"), "installation.object_storage.endpoint", e)
        if store.get("object_lock") is not True:
            e.append("installation.object_storage.object_lock must be true (evidence is write-once, ADR-0033)")
        if not isinstance(store.get("evidence_storage_class"), str) or not K8S_NAME.match(store["evidence_storage_class"]):
            e.append("installation.object_storage.evidence_storage_class must name a storage class")
    _cidrs(inst.get("site_service_cidrs"), "installation.site_service_cidrs", e)
    if inst.get("secrets") not in SECRET_MODES:
        e.append(f"installation.secrets must be one of {', '.join(SECRET_MODES)}")
    elif inst["secrets"] == "external_secrets":
        ss = inst.get("secret_store")
        if not isinstance(ss, dict):
            e.append("installation.secret_store is required with external_secrets")
        else:
            _https(ss.get("vault_server"), "installation.secret_store.vault_server", e)
            for k in ("path", "role"):
                if not isinstance(ss.get(k), str) or not ss[k].strip():
                    e.append(f"installation.secret_store.{k} is required")
    km = inst.get("key_management")
    if km is not None:
        if not isinstance(km, dict):
            e.append("installation.key_management must be an object")
        else:
            if not isinstance(km.get("keys"), list):
                e.append("installation.key_management.keys must be a list")
            else:
                for i, k in enumerate(km["keys"]):
                    if not isinstance(k, dict) or not isinstance(k.get("purpose"), str) or not isinstance(k.get("reference"), str):
                        e.append(f"installation.key_management.keys[{i}] must be {{ purpose, reference, custodian }}")
    if inst.get("site_ca_file") is not None and not isinstance(inst["site_ca_file"], str):
        e.append("installation.site_ca_file must be a path")
    ai = inst.get("ai")
    if ai is not None:
        if not isinstance(ai, dict):
            e.append("installation.ai must be an object")
        else:
            _https(ai.get("endpoint"), "installation.ai.endpoint", e)
            if not isinstance(ai.get("model"), str) or not MODEL_NAME.match(ai["model"]):
                e.append("installation.ai.model must be the approved model pack's model name")
            if not isinstance(ai.get("location"), str) or not LOCATION.match(ai["location"]):
                e.append("installation.ai.location must be a location label")
            if ai.get("auth", "bearer") not in ("bearer", "none"):
                e.append("installation.ai.auth must be bearer or none")
    adm = inst.get("first_administrator")
    if not isinstance(adm, dict):
        e.append("installation.first_administrator is required")
    else:
        if not isinstance(adm.get("email"), str) or not EMAIL.match(adm["email"]):
            e.append("installation.first_administrator.email must be an e-mail address")
        if not isinstance(adm.get("national_environment_id"), str) or not UUID.match(adm["national_environment_id"]):
            e.append("installation.first_administrator.national_environment_id must be the site's national environment id")
        for k in ("legal_name", "tenant_type"):
            if not isinstance(adm.get(k), str) or len(adm[k].strip()) < 2:
                e.append(f"installation.first_administrator.{k} is required")
    if not isinstance(inst.get("operator"), str) or len(inst.get("operator", "").strip()) < 2:
        e.append("installation.operator must name who runs the installation")
    return e


def site_refusals(site, licence, edition):
    """Refusals that follow from the site description alone (and the licence's edition)."""
    out = []
    inst = site["installation"]
    reg = site.get("registration") or {}
    if site.get("technical_mode") != "private" or site.get("deployment_model", "customer_operated") != "customer_operated":
        out.append(("site.not_customer_operated", f"technical_mode {site.get('technical_mode')!r} and deployment_model "
                    f"{site.get('deployment_model')!r}: this kit installs private, customer-operated sites only"))
    locations = reg.get("processing_locations")
    if not isinstance(locations, list) or not locations or not all(isinstance(x, str) and REGION_CODE.match(x) for x in locations):
        out.append(("site.no_region", "the registration names no processing location: the site's region (THYRON_REGION) is its first"))
    sovereign = edition == "sovereign" or inst.get("edition") == "sovereign"
    if sovereign:
        km = inst.get("key_management") if isinstance(inst.get("key_management"), dict) else {}
        missing = []
        if reg.get("customer_managed_keys") is not True:
            missing.append("the registration does not declare customer_managed_keys")
        if km.get("type") not in KEY_MANAGEMENT:
            missing.append(f"installation.key_management.type must be one of {', '.join(KEY_MANAGEMENT)}")
        if not isinstance(km.get("endpoint"), str) or not km.get("endpoint"):
            missing.append("installation.key_management.endpoint is missing")
        keys = {k.get("purpose"): k for k in km.get("keys") or [] if isinstance(k, dict)}
        for p in KEY_PURPOSES:
            k = keys.get(p)
            if not k or not str(k.get("reference", "")).strip():
                missing.append(f"no customer key for {p}")
            elif k.get("custodian", "customer") != "customer":
                missing.append(f"the {p} key is held by the {k.get('custodian')}, not the customer")
        if missing:
            out.append(("keys.customer_keys_missing", "; ".join(missing)))
    standing = []
    va = inst.get("vendor_access")
    if isinstance(va, dict) and va.get("standing") is not False:
        standing.append("installation.vendor_access asks for standing access")
    for g in ((site.get("observed") or {}).get("vendor_access_grants") or []):
        if isinstance(g, dict) and (g.get("standing") or g.get("expires_at") in (None, "")):
            standing.append(f"a standing grant for {g.get('grantee')} is recorded")
    if standing:
        out.append(("access.standing_vendor_access", "; ".join(standing) + "; THYRON support uses just-in-time access granted by the customer"))
    ai = inst.get("ai")
    if isinstance(ai, dict):
        registered = reg.get("ai_processing_locations") or []
        if ai.get("location") not in registered:
            out.append(("ai.location_not_registered", f"{ai.get('location')} is not in the registration's ai_processing_locations ({', '.join(registered) or 'none'})"))
    adm = inst.get("first_administrator") or {}
    m = EMAIL.match(str(adm.get("email", "")))
    if m:
        domain = m.group(1).lower()
        vendor = [d.lower() for d in inst.get("vendor_domains") or []]
        if "thyron" in domain.split(".") or any(domain == d or domain.endswith("." + d) for d in vendor):
            out.append(("admin.vendor_address", f"the first administrator must be the customer's own, not an address at {domain}"))
    return out


# --------------------------------------------------------------------------
# Verification with thyron-release
# --------------------------------------------------------------------------

def verify_release(tool, args, site, state_dir, at, dry_run):
    """Bundle, cancellation list, licence and model pack. Returns (facts, refusals)."""
    refusals, facts = [], {}
    code, b, err = tool.run(["bundle", "verify", "--dir", args.bundle, "--trusted-keys", args.trusted_keys])
    if code != 0 or not b or not b.get("valid"):
        refusals.append(("bundle.invalid", "; ".join((b or {}).get("problems") or [err.strip()[:300] or "the bundle does not verify"])))
        return facts, refusals
    facts["bundle"] = {"version": b["version"], "key_id": b.get("keyId"), "signed_at": b.get("signedAt"), "files": b.get("files"),
                       "manifest_sha256": sha256_file(os.path.join(args.bundle, "thyron-release.json"))}
    missing = [p for p in (OVERLAY_IN_BUNDLE, RENDERER_IN_BUNDLE, REVOCATION_FILE) if not os.path.exists(os.path.join(args.bundle, p))]
    if missing:
        refusals.append(("bundle.incomplete", f"the bundle lacks {', '.join(missing)}"))
        return facts, refusals

    # Signed images (M15): every image component is attested by digest, with its SBOM, build provenance
    # and signature archives, under a key trusted for "image". Checked offline; no transparency log is used.
    code, im, err = tool.run(["images", "verify", "--bundle", args.bundle, "--trusted-keys", args.trusted_keys])
    if code != 0 or not im or not im.get("valid"):
        unsigned = isinstance(im, dict) and im.get("present") is False
        refusals.append(("images.unsigned" if unsigned else "images.mismatch",
                         "; ".join((im or {}).get("problems") or [err.strip()[:300] or "the image attestation does not verify"])))
        return facts, refusals
    facts["images"] = {"key_id": im.get("keyId"), "digests": {i["name"]: i["digest"] for i in im.get("images") or []}}

    # The cancellation list, against the highest number this site has accepted. A dry run works on a copy of the state.
    state_file = os.path.join(state_dir, "revocations-state.json")
    work = state_file
    tmp = None
    if not dry_run:
        os.makedirs(state_dir, exist_ok=True)
    else:
        tmp = tempfile.mkdtemp(prefix="thyron-install-")
        work = os.path.join(tmp, "revocations-state.json")
        if os.path.exists(state_file):
            shutil.copyfile(state_file, work)
    try:
        code, rl, err = tool.run(["revocations", "verify", "--list", os.path.join(args.bundle, REVOCATION_FILE), "--trusted-keys", args.trusted_keys, "--state", work])
    finally:
        if tmp:
            shutil.rmtree(tmp, ignore_errors=True)
    if code != 0 or not rl:
        text = err.strip()
        code_ = "revocations.older_than_recorded" if "older than list" in text else "revocations.invalid"
        refusals.append((code_, text.replace("INVALID cancellation list:", "").strip()[:500] or "the cancellation list does not verify"))
        return facts, refusals
    facts["revocations"] = {"sequence": rl["sequence"], "issued_at": rl["issued_at"]}

    code, lic, err = tool.run(["licence", "verify", "--licence", args.licence, "--trusted-keys", args.trusted_keys,
                               "--revocations", os.path.join(args.bundle, REVOCATION_FILE), "--running-version", b["version"], "--at", iso(at)])
    if not lic:
        refusals.append(("licence.invalid", err.strip()[:300] or "the licence could not be verified"))
        return facts, refusals
    licence = lic.get("licence") or {}
    facts["licence"] = {"licence_id": licence.get("licence_id"), "edition": licence.get("edition"), "licence_model": licence.get("licence_model"),
                        "licensed_entity": licence.get("licensed_entity"), "valid_until": lic.get("validUntil"), "key_id": lic.get("keyId")}
    if not lic.get("valid"):
        for reason in lic.get("reasons") or []:
            if "outside the licensed scope" in reason:
                refusals.append(("licence.version_not_covered", reason))
            elif "cancellation list" in reason:
                refusals.append(("licence.cancelled", reason))
            else:
                refusals.append(("licence.invalid", reason))
        return facts, refusals
    if lic.get("inGrace"):
        refusals.append(("licence.in_grace", "; ".join(lic.get("warnings") or [])))
    J = site.get("jurisdiction", "")
    if licence.get("deployment_model") != site.get("deployment_model", "customer_operated"):
        refusals.append(("licence.site_mismatch", f"the licence is for {licence.get('deployment_model')}, the site is {site.get('deployment_model')}"))
    juris = licence.get("jurisdictions") or []
    if not any(j == J or j == J[:2] for j in juris):
        refusals.append(("licence.site_mismatch", f"the licence does not cover {J} (it lists {', '.join(juris)})"))

    ai = site["installation"].get("ai")
    if isinstance(ai, dict):
        if not args.model_pack:
            refusals.append(("ai.model_pack_missing", "AI is configured; pass --model-pack with the signed pack for the model the server runs"))
        else:
            cmd = ["model-pack", "verify", "--pack", args.model_pack, "--trusted-keys", args.trusted_keys, "--model", ai["model"], "--at", iso(at)]
            if args.weights:
                cmd += ["--weights", args.weights]
            code, mp, err = tool.run(cmd)
            if code != 0 or not mp or not mp.get("valid"):
                refusals.append(("ai.model_pack_invalid", "; ".join((mp or {}).get("problems") or [err.strip()[:300]])))
            else:
                facts["model_pack"] = {"model": mp["pack"]["model"]["name"], "version": mp["pack"]["model"]["version"],
                                       "weights_digest": mp["pack"]["weights"]["digest"], "weights_checked": mp.get("weightsChecked", False), "key_id": mp.get("keyId")}

    # The site's own declarations, before anything is installed. For the sovereign edition a declared failure
    # is refused now; for other editions it is reported, since sovereignty is not what they are sold as.
    code, pre, err = tool.run(["verify-site", "--site", args.site, "--at", iso(at)])
    if not pre or pre.get("overall") == "invalid":
        refusals.append(("usage.site_invalid", "; ".join((pre or {}).get("errors") or [err.strip()[:300]])))
    else:
        sovereign = licence.get("edition") == "sovereign" or site["installation"].get("edition") == "sovereign"
        for f in pre.get("findings") or []:
            if f.get("status") == "fail" and f.get("basis") == "declared":
                text = f"{f.get('dimension')}: {f.get('check')}: {f.get('detail')}"
                if sovereign:
                    refusals.append(("site.declared_failure", text))
                else:
                    facts.setdefault("warnings", []).append(text)
    return facts, refusals


# --------------------------------------------------------------------------
# Rendering
# --------------------------------------------------------------------------

def image_signatures(bundle_dir):
    """The signature and attestation archives of each image, from the bundle's image attestation (verified before use)."""
    path = os.path.join(bundle_dir, IMAGE_ATTESTATION_FILE)
    if not os.path.exists(path):
        return {}
    with open(path, encoding="utf-8") as f:
        att = (json.load(f) or {}).get("attestation") or {}
    out = {}
    for img in att.get("images") or []:
        arch = {k: img[k]["path"] for k in ("signature_archive", "attestations_archive") if isinstance(img.get(k), dict)}
        if arch:
            out[img.get("name")] = arch
    return out


def image_components(bundle_dir):
    with open(os.path.join(bundle_dir, "thyron-release.json"), encoding="utf-8") as f:
        manifest = json.load(f)
    return [c for c in manifest.get("components") or [] if c.get("kind") == "image"]


def base_name(image):
    """registry.example.invalid/thyron/core-api:0.1.0 -> core-api."""
    ref = image.split("@", 1)[0]
    last = ref.rsplit("/", 1)[-1]
    return last.split(":", 1)[0]


def current_images(bundle_dir, renderer=None):
    """The image names the bundle's on-premises overlay renders (without tag or digest), by base name."""
    names = {}
    for d in render(bundle_dir, os.path.join(bundle_dir, OVERLAY_IN_BUNDLE), renderer):
        pod = ((d.get("spec") or {}).get("template") or {}).get("spec") if d.get("kind") in ("Deployment", "Job") else None
        for c in ((pod or {}).get("initContainers") or []) + ((pod or {}).get("containers") or []):
            ref = c.get("image", "").split("@", 1)[0]
            last = ref.rsplit("/", 1)[-1]
            names[base_name(ref)] = ref[: len(ref) - len(last)] + last.split(":", 1)[0]
    return names


def build_overlay(site, bundle_dir, overlay_dir, components, ca_pem, image_names):
    """The site's kustomization: the bundle's on-premises overlay with the site's values."""
    inst = site["installation"]
    reg = site.get("registration") or {}
    host = inst["hostname"]
    origin = f"https://{host}"
    km = inst.get("key_management") if isinstance(inst.get("key_management"), dict) else {}

    def p(kind, name, ops):
        return {"target": {"kind": kind, "name": name}, "patch": yaml.safe_dump(ops, sort_keys=False)}

    db_to = [{"ipBlock": {"cidr": c}} for c in (inst["database"].get("cidrs") or [])]
    if inst["database"]["mode"] == "in_cluster":
        db_to.append({"namespaceSelector": {"matchLabels": {"thyron.io/role": "database"}}})
    patches = [
        p("NetworkPolicy", "allow-database", [{"op": "replace", "path": "/spec/egress/0/to", "value": db_to}]),
        p("NetworkPolicy", "allow-site-services", [{"op": "replace", "path": "/spec/egress/0/to", "value": [{"ipBlock": {"cidr": c}} for c in inst["site_service_cidrs"]]}]),
        p("PersistentVolumeClaim", "evidence-store", [{"op": "replace", "path": "/spec/storageClassName", "value": inst["object_storage"]["evidence_storage_class"]}]),
        p("ConfigMap", "core-api-config", [
            {"op": "replace", "path": "/data/OIDC_ISSUER", "value": inst["identity"]["issuer"]},
            {"op": "replace", "path": "/data/OIDC_JWKS_URI", "value": inst["identity"]["jwks_uri"]},
            {"op": "replace", "path": "/data/VAULT_ADDR", "value": inst["credential_vault"]},
            {"op": "replace", "path": "/data/OAUTH_REDIRECT_URIS", "value": f"{origin}/accounts/connect/callback"},
            {"op": "replace", "path": "/data/WEB_ALLOWED_ORIGINS", "value": origin},
            # The site's region (M15 residency): its first registered processing location. The API then
            # serves only tenants whose national environment has it as data region.
            {"op": "replace", "path": "/data/THYRON_REGION", "value": reg["processing_locations"][0]},
        ]),
        p("ConfigMap", "web-config", [
            {"op": "replace", "path": "/data/THYRON_API_BASE_URL", "value": f"{origin}/api/v1"},
            {"op": "replace", "path": "/data/THYRON_OIDC_ISSUER", "value": inst["identity"]["issuer"]},
            {"op": "replace", "path": "/data/THYRON_OIDC_CLIENT_ID", "value": inst["identity"]["web_client_id"]},
        ]),
        p("Ingress", "thyron", [
            {"op": "replace", "path": "/spec/ingressClassName", "value": inst["ingress_class"]},
            {"op": "replace", "path": "/spec/tls/0/hosts", "value": [host]},
            {"op": "replace", "path": "/spec/tls/0/secretName", "value": inst.get("tls_secret") or "thyron-tls"},
            {"op": "replace", "path": "/spec/rules/0/host", "value": host},
        ]),
        p("ConfigMap", "thyron-site", [
            {"op": "replace", "path": "/data/EDITION", "value": inst.get("edition") or "sovereign"},
            {"op": "replace", "path": "/data/TECHNICAL_MODE", "value": site["technical_mode"]},
            {"op": "replace", "path": "/data/DEPLOYMENT_MODEL", "value": site.get("deployment_model", "customer_operated")},
            {"op": "replace", "path": "/data/CUSTOMER_MANAGED_KEYS", "value": "true" if reg.get("customer_managed_keys") is True else "false"},
            {"op": "replace", "path": "/data/KEY_MANAGEMENT", "value": str(km.get("type", "none"))},
            {"op": "replace", "path": "/data/KEY_MANAGEMENT_ENDPOINT", "value": str(km.get("endpoint", ""))},
            {"op": "replace", "path": "/data/VENDOR_STANDING_ACCESS", "value": "false"},
        ]),
        p("ConfigMap", "site-ca", [{"op": "replace", "path": "/data/ca.pem", "value": ca_pem}]),
    ]
    if inst["secrets"] == "external_secrets":
        ss = inst["secret_store"]
        patches.append(p("SecretStore", "thyron", [
            {"op": "replace", "path": "/spec/provider/vault/server", "value": ss["vault_server"]},
            {"op": "replace", "path": "/spec/provider/vault/path", "value": ss["path"]},
            {"op": "replace", "path": "/spec/provider/vault/auth/kubernetes/role", "value": ss["role"]},
        ]))
    ai = inst.get("ai")
    if isinstance(ai, dict):
        patches.append(p("ConfigMap", "worker-config", [
            {"op": "replace", "path": "/data/AI_MODEL", "value": ai["model"]},
            {"op": "replace", "path": "/data/AI_PROVIDER_REGION", "value": ai["location"]},
            {"op": "replace", "path": "/data/AI_REGISTERED_LOCATIONS", "value": ",".join(reg.get("ai_processing_locations") or [])},
            {"op": "replace", "path": "/data/AI_SELF_HOSTED_ENDPOINT", "value": ai["endpoint"]},
            {"op": "replace", "path": "/data/AI_SELF_HOSTED_AUTH", "value": ai.get("auth", "bearer")},
        ]))
    else:
        # No AI on this site: tasks stay queued.
        patches.append(p("ConfigMap", "worker-config", [{"op": "replace", "path": "/data/AI_PROVIDER", "value": "none"}] + [
            {"op": "remove", "path": f"/data/{k}"} for k in ("AI_MODEL", "AI_PROVIDER_REGION", "AI_REGISTERED_LOCATIONS", "AI_SELF_HOSTED_ENDPOINT",
                                                             "AI_SELF_HOSTED_AUTH", "AI_SELF_HOSTED_CA_FILE")]))
    images = []
    for c in components:
        n = base_name(c["image"])
        if n not in image_names:
            continue
        images.append({"name": image_names[n],
                       "newName": f"{inst['registry']}/{base_name(c['image'])}", "digest": c["image_digest"]})
    os.makedirs(overlay_dir, exist_ok=True)
    rel = os.path.relpath(os.path.join(os.path.abspath(bundle_dir), OVERLAY_IN_BUNDLE), os.path.abspath(overlay_dir))
    k = {"apiVersion": "kustomize.config.k8s.io/v1beta1", "kind": "Kustomization", "resources": [rel], "images": images, "patches": patches}
    text = "# Rendered by tools/sovereign-install for this site; do not edit by hand.\n" + yaml.safe_dump(k, sort_keys=False)
    write_if_changed(os.path.join(overlay_dir, "kustomization.yaml"), text)
    return k


def write_if_changed(path, text, mode=None):
    old = None
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            old = f.read()
    if old == text:
        return False
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    if mode is not None:
        os.chmod(path, mode)
    return True


def render(bundle_dir, overlay_dir, renderer=None):
    """Renders with the bundle's renderer (python3 -I, after the bundle verified) or kubectl kustomize."""
    if renderer == "kubectl":
        cmd = ["kubectl", "kustomize", overlay_dir]
    else:
        cmd = [sys.executable, "-I", os.path.join(bundle_dir, RENDERER_IN_BUNDLE), overlay_dir]
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
    if p.returncode != 0:
        raise StepFailed(f"rendering failed: {p.stderr.strip()[-500:]}")
    return [d for d in yaml.safe_load_all(p.stdout) if d is not None]


def policy_errors(bundle_dir, docs, registry, components):
    """The bundle's own policy checks on the rendered site, and image pinning."""
    errors = []
    path = os.path.join(bundle_dir, POLICIES_IN_BUNDLE)
    if os.path.exists(path):
        # Loaded without writing bytecode into the bundle (an added file would make it fail verification),
        # and with the bundle's tools on the import path only while it runs.
        saved_flag, saved_path, saved_mod = sys.dont_write_bytecode, list(sys.path), sys.modules.pop("render_kustomize", None)
        sys.dont_write_bytecode = True
        try:
            spec = importlib.util.spec_from_file_location("bundle_check_policies", path)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            r = mod.Report()
            mod.check_overlay(r, "on-premises", docs)
            errors += r.errors
        finally:
            sys.dont_write_bytecode, sys.path[:] = saved_flag, saved_path
            sys.modules.pop("render_kustomize", None)
            if saved_mod is not None:
                sys.modules["render_kustomize"] = saved_mod
    digests = {f"{registry}/{base_name(c['image'])}@{c['image_digest']}" for c in components}
    for d in docs:
        spec_ = (d.get("spec") or {}).get("template", {}).get("spec") if d.get("kind") in ("Deployment", "Job") else None
        for c in ((spec_ or {}).get("initContainers") or []) + ((spec_ or {}).get("containers") or []):
            if c.get("image") not in digests:
                errors.append(f"{d['kind']}/{d['metadata']['name']}: image {c.get('image')} is not one of the bundle's images in {registry}")
    return errors


def split_phases(docs, secrets_mode):
    """Foundations (everything not labelled thyron.io/phase=app, including the migration Job) and the application."""
    if secrets_mode == "customer_created":
        docs = [d for d in docs if d.get("kind") not in ("SecretStore", "ExternalSecret")]
    found, app = [], []
    for d in docs:
        ((app if ((d.get("metadata") or {}).get("labels") or {}).get("thyron.io/phase") == "app" else found)).append(d)
    return found, app


def dump(docs):
    return yaml.safe_dump_all(docs, sort_keys=False, default_flow_style=False)


# --------------------------------------------------------------------------
# The plan
# --------------------------------------------------------------------------

def plan_steps(site, args, facts, components, files, k):
    """Each step: id, title, probe (read-only check that the step is done) and commands."""
    inst = site["installation"]
    reg = inst["registry"]
    version = facts["bundle"]["version"]
    steps = []
    for c in components:
        name = base_name(c["image"])
        archive = os.path.join(args.bundle, c["files"][0])
        steps.append({"id": f"image.{name}", "title": f"load image {name} ({c['image_digest'][:19]}...) into {reg}",
                      "probe": ["skopeo", "inspect", "--format", "{{.Digest}}", f"docker://{reg}/{name}@{c['image_digest']}"],
                      "expect": c["image_digest"],
                      "commands": [["skopeo", "copy", "--preserve-digests", f"oci-archive:{archive}", f"docker://{reg}/{name}:{version}"]]})
    # The cosign signature and attestations go to the site registry next to each image (tags sha256-<hex>.sig and
    # .att, where an admission controller looks for them: infra/k8s/components/image-signatures).
    sigs = image_signatures(args.bundle)
    for c in components:
        name = base_name(c["image"])
        for kind, suffix in (("signature_archive", "sig"), ("attestations_archive", "att")):
            rel = (sigs.get(name) or {}).get(kind)
            if not rel:
                continue
            tag = f"{c['image_digest'].replace(':', '-')}.{suffix}"
            steps.append({"id": f"{'signature' if suffix == 'sig' else 'attestations'}.{name}",
                          "title": f"load the {'signature' if suffix == 'sig' else 'SBOM and provenance attestations'} of {name} into {reg}",
                          "probe": ["skopeo", "inspect", "--format", "{{.Digest}}", f"docker://{reg}/{name}:{tag}"], "expect_nonempty": True,
                          "commands": [["skopeo", "copy", "--preserve-digests", f"oci-archive:{os.path.join(args.bundle, rel)}", f"docker://{reg}/{name}:{tag}"]]})
    for role, what in ROLE_NAMESPACES.items():
        steps.append({"id": f"prerequisite.namespace.{role}", "title": f"{what} runs in a namespace labelled thyron.io/role={role}",
                      "probe": [k, "get", "namespaces", "-l", f"thyron.io/role={role}", "-o", "name"], "expect_nonempty": True, "commands": [], "required": True})
    if inst["database"]["mode"] == "in_cluster":
        steps.append({"id": "prerequisite.namespace.database", "title": "the in-cluster PostgreSQL runs in a namespace labelled thyron.io/role=database",
                      "probe": [k, "get", "namespaces", "-l", "thyron.io/role=database", "-o", "name"], "expect_nonempty": True, "commands": [], "required": True})
    if isinstance(inst.get("ai"), dict):
        steps.append({"id": "prerequisite.namespace.inference", "title": "the inference server runs in a namespace labelled thyron.io/role=inference",
                      "probe": [k, "get", "namespaces", "-l", "thyron.io/role=inference", "-o", "name"], "expect_nonempty": True, "commands": [], "required": True})
    if inst["secrets"] == "customer_created":
        required = dict(REQUIRED_SECRETS)
        if isinstance(inst.get("ai"), dict) and inst["ai"].get("auth", "bearer") == "bearer":
            required["worker-secrets"] = required["worker-secrets"] + ["AI_SELF_HOSTED_TOKEN"]
        for name, keys in required.items():
            # Lists the key names only; values are never read.
            steps.append({"id": f"prerequisite.secret.{name}", "title": f"Secret {name} exists with {', '.join(keys)}",
                          "probe": [k, "-n", NAMESPACE, "get", "secret", name, "-o", "go-template={{range $k, $v := .data}}{{$k}} {{end}}"],
                          "expect_keys": keys, "commands": [], "required": True})
    migrate_image = f"{reg}/migrate@" + next((c["image_digest"] for c in components if base_name(c["image"]) == "migrate"), "")
    steps.append({"id": "migrate", "title": f"apply the foundations and run the migration Job for {version}",
                  "probe": [k, "-n", NAMESPACE, "get", "job", "db-migrate", "-o", "jsonpath={.spec.template.spec.containers[0].image} {.status.succeeded}"],
                  "expect": f"{migrate_image} 1",
                  # Migrations of this version already ran: the foundations are applied again (a no-op when unchanged), the Job is kept.
                  "commands_when_done": [[k, "apply", "-f", files["foundation"]]],
                  "commands": [[k, "-n", NAMESPACE, "delete", "job", "db-migrate", "--ignore-not-found", "--wait=true"],
                               [k, "apply", "-f", files["foundation"]],
                               [k, "-n", NAMESPACE, "wait", "--for=condition=complete", "job/db-migrate", "--timeout=30m"]]})
    steps.append({"id": "application", "title": "apply the application and wait for every rollout",
                  "probe": None,
                  "commands": [[k, "apply", "-f", files["app"]]] + [
                      [k, "-n", NAMESPACE, "rollout", "status", f"deployment/{d}", "--timeout=15m"] for d in ("core-api", "worker", "web")]})
    steps.append({"id": "first_administrator", "title": f"invite the customer's first administrator ({inst['first_administrator']['email']})",
                  "probe": None, "commands": [], "kind": "invitation"})
    steps.append({"id": "verify_site", "title": "run thyron-release verify-site and write the installation record", "probe": None, "commands": [], "kind": "verify"})
    return steps


def probe_done(step, code, out):
    if code is None:
        return False
    if step.get("expect_nonempty"):
        return code == 0 and out.strip() != ""
    if step.get("expect_keys"):
        have = set(out.split())
        return code == 0 and all(x in have for x in step["expect_keys"])
    return code == 0 and out.strip() == step.get("expect")


def invite(site, args, state, executor, at):
    """The first administrator's invitation through the site's own API, as the site's own platform administrator."""
    inst = site["installation"]
    adm = inst["first_administrator"]
    done = (state.get("first_administrator") or {})
    if done.get("email") == adm["email"].lower():
        return {"status": "already_invited", "invitation_id": done.get("invitation_id"), "tenant_id": done.get("tenant_id")}
    if executor.dry_run:
        return {"status": "planned"}
    token = os.environ.get("THYRON_SITE_ADMIN_TOKEN")
    if not token:
        raise StepFailed("THYRON_SITE_ADMIN_TOKEN is not set: the token of the site's own platform administrator (the customer's staff identity provider)")
    api = args.site_api or f"https://{inst['hostname']}"
    # Read first: a customer with this legal name may exist from an earlier, interrupted run.
    after = None
    for _ in range(100):
        url = f"{api}/api/v1/global/tenants?limit=100" + (f"&after={after}" if after else "")
        status, body = http_json("GET", url, token, ca_file=args.site_ca)
        if status != 200:
            raise StepFailed(f"the site API refused to list customers (HTTP {status}, {(body or {}).get('code', 'no problem code')})")
        for t in body.get("data") or []:
            if t.get("legal_name") == adm["legal_name"]:
                return {"status": "customer_exists", "tenant_id": t.get("id"),
                        "note": "a customer with this name exists; its owner invitation was created earlier and is not repeated"}
        after = ((body.get("meta") or {}).get("next_cursor") or (body.get("meta") or {}).get("nextCursor"))
        if not after:
            break
    status, body = http_json("POST", f"{api}/api/v1/global/tenants", token, {
        "national_environment_id": adm["national_environment_id"], "tenant_type": adm["tenant_type"], "edition": inst.get("edition") or "sovereign",
        "legal_name": adm["legal_name"], "owner_email": adm["email"]}, ca_file=args.site_ca)
    if status != 201:
        raise StepFailed(f"the site API refused the customer and its owner invitation (HTTP {status}, {(body or {}).get('code', 'no problem code')})")
    data = body.get("data") or {}
    inv = data.get("owner_invitation") or {}
    out = {"status": "invited", "tenant_id": (data.get("tenant") or {}).get("id"), "invitation_id": inv.get("id"), "expires_at": inv.get("expires_at")}
    secret = {"format": "thyron.first-administrator-invitation/1", "email": adm["email"], "invitation_id": inv.get("id"), "token": inv.get("token"),
              "expires_at": inv.get("expires_at"), "created_at": iso(at)}
    if args.secrets_out:
        fd = os.open(args.secrets_out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(secret, f, indent=2)
        out["token_written_to"] = args.secrets_out
    else:
        out["warning"] = "no --secrets-out: the one-time invitation token was discarded; revoke the invitation and invite again"
    state["first_administrator"] = {"email": adm["email"].lower(), "invitation_id": inv.get("id"), "tenant_id": out["tenant_id"]}
    return out


# --------------------------------------------------------------------------
# Running
# --------------------------------------------------------------------------

def load_state(state_dir):
    p = os.path.join(state_dir, "state.json")
    if not os.path.exists(p):
        return {}
    return read_json(p, "installation state")


def save_state(state_dir, state):
    os.makedirs(state_dir, exist_ok=True)
    write_if_changed(os.path.join(state_dir, "state.json"), json.dumps(state, indent=2, sort_keys=True) + "\n")


def install(args, tool=None, executor=None, out=print, at=None):
    """Returns (exit code, result dict)."""
    at = at or (dt.datetime.fromisoformat(args.at.replace("Z", "+00:00")) if args.at else now_utc())
    tool = tool or ReleaseTool(json.loads(args.thyron_release) if args.thyron_release.startswith("[") else [args.thyron_release])
    executor = executor or Executor(args.dry_run)
    k = "kubectl"
    result = {"format": RECORD_FORMAT, "dry_run": args.dry_run, "started_at": iso(at), "refusals": [], "steps": []}

    site = read_json(args.site, "site description")
    problems = check_installation(site)
    if problems:
        result["refusals"] = [{"code": "usage.site_invalid", "detail": p} for p in problems]
        return 1, result
    state = load_state(args.state)
    facts, refusals = verify_release(tool, args, site, args.state, at, args.dry_run)
    result["verified"] = facts
    if "licence" in facts or "bundle" in facts:
        refusals += site_refusals(site, facts.get("licence"), (facts.get("licence") or {}).get("edition"))
    installed = state.get("installed_version")
    if installed and "bundle" in facts and version_key(facts["bundle"]["version"]) and version_key(installed) \
            and version_key(facts["bundle"]["version"]) < version_key(installed):
        refusals.append(("install.downgrade", f"the site runs {installed}; the bundle is {facts['bundle']['version']}"))

    components = []
    if "bundle" in facts and not any(c == "bundle.incomplete" for c, _ in refusals):
        components = image_components(args.bundle)
        names = {base_name(c.get("image", "")) for c in components}
        for need in ("core-api", "migrate", "web"):
            if need not in names:
                refusals.append(("bundle.incomplete", f"the bundle has no {need} image component"))
        for c in components:
            if not DIGEST.match(str(c.get("image_digest", ""))) or not c.get("files"):
                refusals.append(("bundle.incomplete", f"image component {c.get('name')} has no image_digest or archive file"))
    if refusals:
        result["refusals"] = [{"code": c, "detail": d} for c, d in refusals]
        return 1, result

    # Render into --out (also in a dry run, for review).
    inst = site["installation"]
    ca_pem = ""
    if inst.get("site_ca_file"):
        ca_path = inst["site_ca_file"] if os.path.isabs(inst["site_ca_file"]) else os.path.join(os.path.dirname(os.path.abspath(args.site)), inst["site_ca_file"])
        try:
            with open(ca_path, encoding="utf-8") as f:
                ca_pem = f.read()
        except OSError:
            raise UsageError(f"cannot read the site CA file {ca_path}")
        if "-----BEGIN CERTIFICATE-----" not in ca_pem or "PRIVATE KEY" in ca_pem:
            raise UsageError("installation.site_ca_file must hold CA certificates only (PEM)")
    overlay_dir = os.path.join(args.out, "overlay")
    build_overlay(site, args.bundle, overlay_dir, components, ca_pem, current_images(args.bundle, args.renderer))
    docs = render(args.bundle, overlay_dir, args.renderer)
    errs = policy_errors(args.bundle, docs, inst["registry"], components)
    if errs:
        result["refusals"] = [{"code": "render.policy", "detail": e} for e in errs]
        return 1, result
    found, app = split_phases(docs, inst["secrets"])
    files = {"foundation": os.path.join(args.out, "rendered", "10-foundation.yaml"), "app": os.path.join(args.out, "rendered", "20-application.yaml")}
    os.makedirs(os.path.dirname(files["foundation"]), exist_ok=True)
    write_if_changed(files["foundation"], dump(found))
    write_if_changed(files["app"], dump(app))
    result["rendered"] = {name: {"path": p, "sha256": sha256_file(p)} for name, p in files.items()}

    steps = plan_steps(site, args, facts, components, files, k)
    status = 0
    for s in steps:
        entry = {"id": s["id"], "title": s["title"]}
        result["steps"].append(entry)
        try:
            if s.get("kind") == "invitation":
                entry.update(invite(site, args, state, executor, at))
                continue
            if s.get("kind") == "verify":
                entry["status"] = "planned" if args.dry_run else "done"
                continue
            if s["probe"] is not None:
                code, text = executor.check(s["probe"])
                if probe_done(s, code, text):
                    for cmd in s.get("commands_when_done") or []:
                        executor.run(cmd)
                    entry["status"] = "already_done"
                    continue
                if s.get("required"):
                    if args.dry_run:
                        entry["status"] = "to_check"
                        continue
                    raise StepFailed(f"prerequisite not met: {s['title']}")
            for cmd in s["commands"]:
                executor.run(cmd)
            entry["status"] = "planned" if args.dry_run else "done"
            entry["commands"] = [" ".join(c) for c in s["commands"]]
        except StepFailed as e:
            entry["status"] = "failed"
            entry["error"] = str(e)
            result["failed_step"] = s["id"]
            status = 1
            break

    if args.dry_run:
        result["plan_only"] = True
        return 0, result
    if status:
        save_state(args.state, state)
        write_record(args, result, at)
        return 1, result

    # Verification on site, with the bundle and licence checked again by the kit.
    code, rep, err = tool.run(["verify-site", "--site", args.site, "--bundle", args.bundle, "--licence", args.licence, "--trusted-keys", args.trusted_keys,
                               "--revocations", os.path.join(args.bundle, REVOCATION_FILE), "--running-version", facts["bundle"]["version"], "--at", iso(now_utc())])
    report_path = os.path.join(args.out, "verify-site-report.json")
    with open(report_path, "w", encoding="utf-8") as f:
        json.dump(rep, f, indent=2)
    result["verify_site"] = {"overall": (rep or {}).get("overall"), "dimensions": (rep or {}).get("dimensions"), "report": report_path,
                             "report_sha256": sha256_file(report_path)}
    # The site accepted this bundle's cancellation list (verify_release recorded it in the state file).
    state["installed_version"] = facts["bundle"]["version"]
    state["installed_at"] = iso(at)
    state["highest_revocation_sequence"] = facts["revocations"]["sequence"]
    save_state(args.state, state)
    result["finished_at"] = iso(now_utc())
    result["outcome"] = {0: "installed_and_verified", 3: "installed_review_needed"}.get(code, "installed_verification_failed")
    write_record(args, result, at)
    return {0: 0, 3: 3}.get(code, 1), result


def write_record(args, result, at):
    """The installation record: what was verified, rendered and done, with hashes; no secret."""
    d = os.path.join(args.state, "installations")
    os.makedirs(d, exist_ok=True)
    version = (result.get("verified") or {}).get("bundle", {}).get("version", "unknown")
    path = os.path.join(d, f"{version}-{at.strftime('%Y%m%dT%H%M%SZ')}.json")
    record = dict(result)
    record["operator"] = None
    try:
        record["operator"] = read_json(args.site, "site description")["installation"]["operator"]
    except (UsageError, KeyError, TypeError):
        pass
    text = json.dumps(record, indent=2, sort_keys=True) + "\n"
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    result["record"] = {"path": path, "sha256": hashlib.sha256(text.encode()).hexdigest()}


def format_text(code, r):
    lines = [f"THYRON sovereign installation{' (dry run)' if r.get('dry_run') else ''}"]
    v = r.get("verified") or {}
    if "bundle" in v:
        lines.append(f"  bundle {v['bundle']['version']} verified, signed by {v['bundle']['key_id']}")
    if "images" in v:
        lines.append(f"  {len(v['images']['digests'])} images verified by digest with SBOM and provenance, attested by {v['images']['key_id']}")
    if "revocations" in v:
        lines.append(f"  cancellation list {v['revocations']['sequence']} verified")
    if "licence" in v and v["licence"].get("licence_id"):
        lines.append(f"  licence {v['licence']['licence_id']} ({v['licence']['edition']}, {v['licence']['licence_model']}) checked")
    if "model_pack" in v:
        lines.append(f"  model pack {v['model_pack']['model']} {v['model_pack']['version']} verified ({v['model_pack']['weights_digest']})")
    if r.get("refusals"):
        lines.append("REFUSED: nothing was changed.")
        for x in r["refusals"]:
            lines.append(f"  - [{x['code']}] {x['detail']}")
        return "\n".join(lines)
    for s in r.get("steps") or []:
        lines.append(f"  {s.get('status', '?'):<14} {s['title']}" + (f": {s['error']}" if s.get("error") else ""))
        if r.get("dry_run"):
            for c in s.get("commands") or []:
                lines.append(f"                   $ {c}")
    if r.get("verify_site"):
        lines.append(f"  verify-site: {str(r['verify_site']['overall']).upper()} ({r['verify_site']['report']})")
    if r.get("record"):
        lines.append(f"  installation record: {r['record']['path']} (sha256 {r['record']['sha256']})")
    lines.append({0: "OK", 1: "FAILED", 3: "INSTALLED; items need a person's review (see the verify-site report)"}.get(code, ""))
    return "\n".join(lines)


def parse_args(argv):
    ap = argparse.ArgumentParser(description="THYRON sovereign installation kit")
    ap.add_argument("--site", required=True, help="site description (thyron.site-description/1 with an installation block)")
    ap.add_argument("--bundle", required=True, help="the signed release bundle directory")
    ap.add_argument("--licence", required=True, help="the signed licence file")
    ap.add_argument("--trusted-keys", required=True, help="the trusted-keys file, delivered separately from the bundle")
    ap.add_argument("--state", required=True, help="the site's installation state directory (kept between installations)")
    ap.add_argument("--out", required=True, help="where the site overlay, rendered manifests and reports are written")
    ap.add_argument("--model-pack", help="the signed model pack, when installation.ai is set")
    ap.add_argument("--weights", help="the weights directory to check against the model pack")
    ap.add_argument("--thyron-release", default="thyron-release", help="the thyron-release program, or a JSON list such as [\"node\",\"/opt/kit/cli.js\"]")
    ap.add_argument("--renderer", choices=["bundle", "kubectl"], default="bundle")
    ap.add_argument("--site-api", help="the site API's base URL (default https://<installation.hostname>)")
    ap.add_argument("--site-ca", help="CA bundle for the site API")
    ap.add_argument("--secrets-out", help="file (mode 0600) for the first administrator's one-time invitation token")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--at", help="the time to check licences at (UTC), for rehearsals")
    ap.add_argument("--json", action="store_true")
    return ap.parse_args(argv)


def main(argv=None, tool=None, executor=None, out=print):
    try:
        args = parse_args(argv if argv is not None else sys.argv[1:])
    except SystemExit as e:
        return 2 if e.code else 0
    try:
        code, r = install(args, tool=tool, executor=executor, out=out)
    except UsageError as e:
        print(f"usage: {e}", file=sys.stderr)
        return 2
    out(json.dumps(r, indent=2) if args.json else format_text(code, r))
    return code


if __name__ == "__main__":
    sys.exit(main())
