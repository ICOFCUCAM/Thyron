#!/usr/bin/env python3
"""Tests of the sovereign installation kit: planning, refusals, rendering,
idempotency and the installation record. No cluster is needed: cluster and
registry commands go to a fake executor. thyron-release is the real CLI,
compiled from packages/release-tools into a temporary directory, and every
bundle, licence, cancellation list and model pack here is signed with keys
made at run time. Names are obviously fake.

Run: python3 -I tools/sovereign-install/test_sovereign_install.py
     (KUBECONFORM=/path/to/kubeconform also validates the rendered output)
"""
import copy
import datetime as dt
import io
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest

import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
import sovereign_install as si  # noqa: E402

EXAMPLE = os.path.join(HERE, "examples", "site-description.json")
VERSION = "2.1.0"
DIGESTS = {"core-api": "sha256:" + "1" * 64, "migrate": "sha256:" + "2" * 64, "web": "sha256:" + "3" * 64}
LICENCE_ID = "6f1c1c3e-1d2b-4c55-9a8e-2b3c4d5e6f70"
# Checks run an hour from now, after everything here is signed.
_NOW = dt.datetime.now(dt.timezone.utc)
AT = (_NOW + dt.timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M:%SZ")


def grace_terms():
    """A 12-month subscription that ended ten days ago (in its 30-day grace period). Days kept at most 28."""
    end = (_NOW - dt.timedelta(days=10)).date()
    end = end.replace(day=min(end.day, 28))
    return {"term_start": end.replace(year=end.year - 1).isoformat(), "term_end": end.isoformat()}


def oci_archive(path, digest):
    """A minimal OCI image layout archive whose index.json names the digest."""
    with tarfile.open(path, "w", format=tarfile.USTAR_FORMAT) as t:
        for name, data in (("oci-layout", b'{"imageLayoutVersion":"1.0.0"}'),
                           ("index.json", json.dumps({"schemaVersion": 2, "manifests": [{"digest": digest, "size": 2}]}).encode())):
            info = tarfile.TarInfo(name)
            info.size = len(data)
            t.addfile(info, io.BytesIO(data))


def text(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def jload(path):
    return json.loads(text(path))


def node_cli(tmp):
    """Compiles thyron-release; returns its command, or None without Node and TypeScript."""
    tsc = os.path.join(REPO, "node_modules", ".bin", "tsc")
    if not shutil.which("node") or not os.path.exists(tsc):
        return None
    out = os.path.join(tmp, "release-tools")
    subprocess.run([tsc, "-p", os.path.join(REPO, "packages", "release-tools", "tsconfig.build.json"), "--outDir", out],
                   check=True, capture_output=True)
    return ["node", os.path.join(out, "cli.js")]


class FakeExecutor(si.Executor):
    """Records commands; probes answer from a table (command prefix -> (code, output))."""

    def __init__(self, dry_run=False, answers=None, fail_on=None):
        super().__init__(dry_run)
        self.answers = answers or {}
        self.fail_on = fail_on

    def check(self, cmd):
        self.log.append({"probe": cmd})
        if self.dry_run:
            return None, ""
        key = " ".join(cmd)
        for prefix, ans in self.answers.items():
            if key.startswith(prefix):
                return ans
        return 1, ""

    def run(self, cmd, timeout=3600):
        if self.dry_run:
            self.log.append({"planned": cmd})
            return ""
        self.log.append({"run": cmd})
        if self.fail_on and " ".join(cmd).startswith(self.fail_on):
            raise si.StepFailed(f"{cmd[0]} failed (exit 1)")
        return ""

    def runs(self):
        return [" ".join(x["run"]) for x in self.log if "run" in x]


class Kit:
    """A signed bundle, licence, cancellation list and model pack in a temporary directory."""

    def __init__(self, cli):
        self.cli = cli
        self.dir = tempfile.mkdtemp(prefix="thyron-install-test-")
        self.p = lambda *f: os.path.join(self.dir, *f)
        self.run("keygen", "--private", self.p("k.key"), "--public", self.p("k.pub"))
        self.run("trust", "--keys", self.p("trusted.json"), "--public", self.p("k.pub"), "--purposes", "release,licence,revocation,model_pack,image",
                 "--valid-from", "2020-01-01T00:00:00Z")
        self.bundle(VERSION, sequence=5)
        self.licence()
        self.model_pack()

    def run(self, *args, check=True):
        p = subprocess.run(self.cli + list(args), capture_output=True, text=True)
        if check and p.returncode != 0:
            raise AssertionError(f"thyron-release {' '.join(args)}: {p.stderr}")
        return p

    def revocations(self, path, sequence, entries=()):
        with open(self.p("revocations.json"), "w") as f:
            json.dump({"format": "thyron.licence-revocations/1", "sequence": sequence, "issued_at": "2026-12-01T00:00:00Z", "entries": list(entries)}, f)
        self.run("revocations", "issue", "--in", self.p("revocations.json"), "--key", self.p("k.key"), "--out", path)

    def bundle(self, version, sequence, entries=(), name="bundle", sign_images=True):
        b = self.p(name)
        shutil.rmtree(b, ignore_errors=True)
        shutil.copytree(os.path.join(REPO, "infra", "k8s", "base"), os.path.join(b, "k8s", "base"))
        shutil.copytree(os.path.join(REPO, "infra", "k8s", "overlays", "on-premises"), os.path.join(b, "k8s", "overlays", "on-premises"))
        os.makedirs(os.path.join(b, "tools"))
        for t in ("render_kustomize.py", "check_policies.py"):
            shutil.copyfile(os.path.join(REPO, "infra", "tools", t), os.path.join(b, "tools", t))
        os.makedirs(os.path.join(b, "images"))
        comps = []
        for sub in ("sbom", "provenance", "signatures"):
            os.makedirs(os.path.join(b, sub))
        images = []
        for n, d in DIGESTS.items():
            image = f"registry.example.invalid/thyron/{n}"
            oci_archive(os.path.join(b, "images", f"{n}.oci.tar"), d)
            oci_archive(os.path.join(b, "signatures", f"{n}.sig.oci.tar"), "sha256:" + "9" * 64)
            oci_archive(os.path.join(b, "signatures", f"{n}.att.oci.tar"), "sha256:" + "8" * 64)
            with open(os.path.join(b, "sbom", f"{n}.spdx.json"), "w") as f:
                json.dump({"spdxVersion": "SPDX-2.3", "SPDXID": "SPDXRef-DOCUMENT", "name": n}, f)
            with open(os.path.join(b, "provenance", f"{n}.intoto.json"), "w") as f:
                json.dump({"_type": "https://in-toto.io/Statement/v1", "predicateType": "https://slsa.dev/provenance/v1",
                           "subject": [{"name": image, "digest": {"sha256": d[7:]}}], "predicate": {}}, f)
            comps.append({"name": n, "version": version, "kind": "image", "image": image, "image_digest": d,
                          "files": [f"images/{n}.oci.tar"]})
            images.append({"name": n, "image": image, "digest": d, "archive": {"path": f"images/{n}.oci.tar", "sha256": ""},
                           "sbom": {"path": f"sbom/{n}.spdx.json", "sha256": "", "format": "spdx-json"},
                           "provenance": {"path": f"provenance/{n}.intoto.json", "sha256": "", "predicate_type": "https://slsa.dev/provenance/v1"},
                           "signature_archive": {"path": f"signatures/{n}.sig.oci.tar", "sha256": ""},
                           "attestations_archive": {"path": f"signatures/{n}.att.oci.tar", "sha256": ""}, "base_images": []})
        with open(self.p(f"{name}-components.json"), "w") as f:
            json.dump(comps, f)
        if sign_images:
            with open(self.p(f"{name}-images.json"), "w") as f:
                json.dump({"format": "thyron.image-attestation/1", "product": "THYRON", "release": version, "created_at": "2026-12-01T00:00:00Z",
                           "source": {"repository": "https://example.invalid/thyron", "commit": "d" * 40}, "builder": {"id": "test"},
                           "admission_keys": [], "images": images}, f)
            self.run("images", "sign", "--in", self.p(f"{name}-images.json"), "--key", self.p("k.key"), "--out", os.path.join(b, si.IMAGE_ATTESTATION_FILE),
                     "--base", b)
        self.revocations(os.path.join(b, si.REVOCATION_FILE), sequence, entries)
        self.rebuild(b, version, name)
        return b

    def rebuild(self, b, version, name="bundle"):
        """(Re)writes the bundle's manifest and signature over what the directory holds now."""
        self.run("bundle", "build", "--dir", b, "--version", version, "--key", self.p("k.key"), "--components", self.p(f"{name}-components.json"),
                 "--created-at", "2026-12-01T00:00:00Z")

    def licence(self, **over):
        lic = {"format": "thyron.licence/1", "licence_id": LICENCE_ID, "licence_model": "perpetual", "edition": "sovereign",
               "licensed_entity": "Example institution", "licensed_version_scope": ">=2.0.0 <3.0.0", "term_start": "2026-12-01",
               "deployment_model": "customer_operated", "jurisdictions": ["TL"], "environments": 1, "institutional_users": 100,
               "modules": ["comms_ops"], "issued_at": "2026-12-01T00:00:00Z"}
        lic.update(over)
        lic = {k: v for k, v in lic.items() if v is not None}
        with open(self.p("licence.json"), "w") as f:
            json.dump(lic, f)
        self.run("licence", "issue", "--in", self.p("licence.json"), "--key", self.p("k.key"), "--out", self.p("licence.signed.json"))
        return self.p("licence.signed.json")

    def model_pack(self, model="site-approved-model"):
        w = self.p("weights")
        os.makedirs(w, exist_ok=True)
        with open(os.path.join(w, "part-1.bin"), "w") as f:
            f.write("fake weights")
        pack = {"format": "thyron.model-pack/1", "model": {"name": model, "version": "1.0.0"},
                "licence": {"name": "Test-Licence-1.0", "text_reference": "LICENCE.txt", "reviewed_by": "Test counsel"},
                "evaluation": {"record": "EVAL-TEST-0001", "performed_by": "Test evaluators", "performed_at": "2026-12-01T00:00:00Z",
                               "suites": [{"name": "schema conformance", "result": "100/100", "passed": True}], "passed": True},
                "approved_by": [{"name": "Test approver", "role": "AI governance", "approved_at": "2026-12-02T00:00:00Z"}],
                "created_at": "2026-12-02T00:00:00Z"}
        with open(self.p("pack.json"), "w") as f:
            json.dump(pack, f)
        self.run("model-pack", "sign", "--in", self.p("pack.json"), "--key", self.p("k.key"), "--out", self.p("pack.signed.json"), "--weights", w)

    def site(self, mutate=None, name="site.json"):
        with open(EXAMPLE) as f:
            s = json.load(f)
        if mutate:
            mutate(s)
        path = self.p(name)
        with open(path, "w") as f:
            json.dump(s, f)
        return path

    def argv(self, site=None, dry_run=False, bundle=None, extra=()):
        a = ["--site", site or self.site(), "--bundle", bundle or self.p("bundle"), "--licence", self.p("licence.signed.json"),
             "--trusted-keys", self.p("trusted.json"), "--state", self.p("state"), "--out", self.p("out"),
             "--thyron-release", json.dumps(self.cli), "--model-pack", self.p("pack.signed.json"), "--weights", self.p("weights"),
             "--secrets-out", self.p("invitation.json"), "--at", AT, "--json"]
        if dry_run:
            a.append("--dry-run")
        return a + list(extra)

    def close(self):
        shutil.rmtree(self.dir, ignore_errors=True)


def go(kit, argv, executor):
    out = []
    code = si.main(argv, executor=executor, out=out.append)
    return code, (json.loads(out[0]) if out else None)


def ready(kit):
    """Probe answers for a cluster where the prerequisites are met and nothing is installed yet."""
    return {"kubectl get namespaces -l thyron.io/role=": (0, "namespace/x\n")}


class TestSovereignInstall(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="thyron-cli-")
        cls.cli = node_cli(cls.tmp)
        if cls.cli is None:
            raise unittest.SkipTest("Node.js and the repository's TypeScript are needed to build thyron-release")

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def setUp(self):
        self.kit = Kit(self.cli)

    def tearDown(self):
        self.kit.close()

    def refusals(self, argv):
        code, r = go(self.kit, argv, FakeExecutor(dry_run=True))
        self.assertEqual(code, 1, r)
        return {x["code"] for x in r["refusals"]}, r

    # ------------------------------------------------------------- planning
    def test_dry_run_plans_every_step_and_changes_nothing(self):
        ex = FakeExecutor(dry_run=True)
        code, r = go(self.kit, self.kit.argv(dry_run=True), ex)
        self.assertEqual(code, 0, r)
        self.assertEqual(r["refusals"], [])
        self.assertEqual(r["verified"]["bundle"]["version"], VERSION)
        self.assertEqual(r["verified"]["revocations"]["sequence"], 5)
        self.assertEqual(r["verified"]["licence"]["licence_id"], LICENCE_ID)
        self.assertEqual(r["verified"]["model_pack"]["model"], "site-approved-model")
        self.assertTrue(r["verified"]["model_pack"]["weights_checked"])
        ids = [s["id"] for s in r["steps"]]
        self.assertEqual(ids[:3], ["image.core-api", "image.migrate", "image.web"])
        self.assertEqual(ids[3:9], ["signature.core-api", "attestations.core-api", "signature.migrate", "attestations.migrate", "signature.web", "attestations.web"])
        self.assertEqual(set(r["verified"]["images"]["digests"].items()), set(DIGESTS.items()))
        sig = next(s for s in r["steps"] if s["id"] == "signature.core-api")
        self.assertEqual(sig["commands"], [f"skopeo copy --preserve-digests oci-archive:{self.kit.p('bundle', 'signatures', 'core-api.sig.oci.tar')} "
                                           f"docker://registry.institution.example.invalid/thyron/core-api:sha256-{'1' * 64}.sig"])
        self.assertEqual(ids[-4:], ["migrate", "application", "first_administrator", "verify_site"])
        self.assertLess(ids.index("prerequisite.namespace.ingress"), ids.index("migrate"))
        self.assertIn("prerequisite.namespace.inference", ids)
        # Nothing was run, nothing written to the state; the rendered manifests are there for review.
        self.assertEqual(ex.runs(), [])
        self.assertFalse(os.path.exists(self.kit.p("state", "state.json")))
        self.assertFalse(os.path.exists(self.kit.p("state", "revocations-state.json")))
        self.assertTrue(os.path.exists(self.kit.p("out", "rendered", "10-foundation.yaml")))
        self.assertFalse(os.path.exists(self.kit.p("invitation.json")))
        migrate = next(s for s in r["steps"] if s["id"] == "migrate")
        self.assertIn("kubectl -n thyron wait --for=condition=complete job/db-migrate --timeout=30m", migrate["commands"])

    def test_rendered_site_is_pinned_to_the_bundle_and_passes_the_policies(self):
        code, r = go(self.kit, self.kit.argv(dry_run=True), FakeExecutor(dry_run=True))
        self.assertEqual(code, 0, r)
        docs = []
        for f in ("10-foundation.yaml", "20-application.yaml"):
            with open(self.kit.p("out", "rendered", f)) as fh:
                docs += [d for d in yaml.safe_load_all(fh) if d]
        images = {c["image"] for d in docs if d["kind"] in ("Deployment", "Job") for c in d["spec"]["template"]["spec"]["containers"]}
        reg = "registry.institution.example.invalid/thyron"
        self.assertEqual(images, {f"{reg}/{n}@{d}" for n, d in DIGESTS.items()})
        cm = {d["metadata"]["name"]: d.get("data") for d in docs if d["kind"] == "ConfigMap"}
        self.assertEqual(cm["worker-config"]["AI_PROVIDER"], "self_hosted")
        self.assertEqual(cm["worker-config"]["AI_MODEL"], "site-approved-model")
        self.assertEqual(cm["worker-config"]["AI_REGISTERED_LOCATIONS"], "tl-dc1")
        self.assertEqual(cm["core-api-config"]["WEB_ALLOWED_ORIGINS"], "https://thyron.institution.example.invalid")
        # M15: the site's region is its first registered processing location.
        self.assertEqual(cm["core-api-config"]["THYRON_REGION"], "tl-dc1")
        self.assertEqual(cm["thyron-site"]["KEY_MANAGEMENT"], "kmip")
        ing = next(d for d in docs if d["kind"] == "Ingress")
        self.assertEqual(ing["spec"]["ingressClassName"], "site-ingress")
        self.assertEqual(ing["spec"]["rules"][0]["host"], "thyron.institution.example.invalid")
        # The migration Job is a foundation; the Deployments are the application.
        found = [d["kind"] for d in yaml.safe_load_all(text(self.kit.p("out", "rendered", "10-foundation.yaml"))) if d]
        self.assertIn("Job", found)
        self.assertNotIn("Deployment", found)
        # The repository's own policy checks agree.
        sys.path.insert(0, os.path.join(REPO, "infra", "tools"))
        import check_policies as cp
        rep = cp.Report()
        cp.check_overlay(rep, "on-premises", docs)
        self.assertEqual(rep.errors, [])
        kc = os.environ.get("KUBECONFORM") or shutil.which("kubeconform")
        if kc:
            p = subprocess.run([kc, "-strict", "-summary", "-kubernetes-version", "1.31.0", "-schema-location", "default", "-schema-location",
                                "https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json",
                                self.kit.p("out", "rendered", "10-foundation.yaml"), self.kit.p("out", "rendered", "20-application.yaml")],
                               capture_output=True, text=True)
            self.assertEqual(p.returncode, 0, p.stdout + p.stderr)

    def test_customer_created_secrets_and_no_ai(self):
        def m(s):
            s["installation"]["secrets"] = "customer_created"
            del s["installation"]["secret_store"]
            del s["installation"]["ai"]
        code, r = go(self.kit, self.kit.argv(site=self.kit.site(m), dry_run=True), FakeExecutor(dry_run=True))
        self.assertEqual(code, 0, r)
        found = text(self.kit.p("out", "rendered", "10-foundation.yaml"))
        self.assertNotIn("kind: ExternalSecret", found)
        self.assertNotIn("kind: SecretStore", found)
        worker = next(d for d in yaml.safe_load_all(found) if d and d["kind"] == "ConfigMap" and d["metadata"]["name"] == "worker-config")
        self.assertEqual(worker["data"]["AI_PROVIDER"], "none")
        self.assertNotIn("AI_MODEL", worker["data"])
        ids = [s["id"] for s in r["steps"]]
        self.assertIn("prerequisite.secret.migrate-secrets", ids)
        self.assertNotIn("prerequisite.namespace.inference", ids)
        self.assertNotIn("model_pack", r["verified"])

    # ------------------------------------------------------------- refusals
    def test_refuses_a_sovereign_site_without_customer_keys(self):
        def m(s):
            s["installation"]["key_management"]["keys"] = s["installation"]["key_management"]["keys"][:2]
        codes, r = self.refusals(self.kit.argv(site=self.kit.site(m), dry_run=True))
        self.assertEqual(codes, {"keys.customer_keys_missing"})
        self.assertIn("no customer key for vault", r["refusals"][0]["detail"])

        def vendor_held(s):
            s["installation"]["key_management"]["keys"][0]["custodian"] = "vendor"
            s["installation"]["key_management"]["type"] = "cloud_kms"
        codes, _ = self.refusals(self.kit.argv(site=self.kit.site(vendor_held), dry_run=True))
        self.assertIn("keys.customer_keys_missing", codes)

        def undeclared(s):
            s["registration"]["customer_managed_keys"] = False
        codes, _ = self.refusals(self.kit.argv(site=self.kit.site(undeclared), dry_run=True))
        self.assertEqual(codes, {"keys.customer_keys_missing", "site.declared_failure"})

    def test_refuses_standing_vendor_access(self):
        def m(s):
            s["installation"]["vendor_access"] = {"standing": True}
        codes, _ = self.refusals(self.kit.argv(site=self.kit.site(m), dry_run=True))
        self.assertEqual(codes, {"access.standing_vendor_access"})

        def recorded(s):
            s["observed"]["vendor_access_grants"] = [{"grantee": "THYRON support", "standing": False, "approved_by": "x", "granted_at": "2026-12-01T00:00:00Z",
                                                      "expires_at": None, "logged_in_audit": True}]
        codes, _ = self.refusals(self.kit.argv(site=self.kit.site(recorded), dry_run=True))
        self.assertIn("access.standing_vendor_access", codes)

    def test_refuses_a_site_without_a_region(self):
        def m(s):
            s["registration"]["processing_locations"] = []
        codes, _ = self.refusals(self.kit.argv(site=self.kit.site(m), dry_run=True))
        self.assertIn("site.no_region", codes)

    def test_refuses_a_cancellation_list_older_than_recorded(self):
        # The site has accepted list 7; the bundle carries list 5.
        os.makedirs(self.kit.p("state"))
        with open(self.kit.p("state", "revocations-state.json"), "w") as f:
            json.dump({"highest_revocation_sequence": 7}, f)
        codes, r = self.refusals(self.kit.argv(dry_run=True))
        self.assertEqual(codes, {"revocations.older_than_recorded"})
        self.assertIn("older than list 7", r["refusals"][0]["detail"])

    def test_refuses_a_licence_that_does_not_cover_the_version(self):
        b = self.kit.bundle("3.0.0", sequence=5, name="bundle3")
        codes, r = self.refusals(self.kit.argv(bundle=b, dry_run=True))
        self.assertEqual(codes, {"licence.version_not_covered"})
        self.assertIn("outside the licensed scope", r["refusals"][0]["detail"])

    def test_refuses_a_cancelled_licence_and_one_in_grace(self):
        b = self.kit.bundle(VERSION, sequence=6, entries=[{"licence_id": LICENCE_ID, "status": "terminated", "effective_at": "2026-12-10T00:00:00Z",
                                                           "reason": "contract terminated"}], name="bundle-cancelled")
        codes, _ = self.refusals(self.kit.argv(bundle=b, dry_run=True))
        self.assertEqual(codes, {"licence.cancelled"})
        self.kit.licence(licence_model="subscription", licensed_version_scope=None, term_months=12, **grace_terms())
        codes, _ = self.refusals(self.kit.argv(dry_run=True))
        self.assertEqual(codes, {"licence.in_grace"})

    def test_refuses_a_licence_for_another_site(self):
        self.kit.licence(jurisdictions=["XQ"], deployment_model="hybrid")
        codes, r = self.refusals(self.kit.argv(dry_run=True))
        self.assertEqual(codes, {"licence.site_mismatch"})
        self.assertEqual(len(r["refusals"]), 2)

    def test_refuses_an_altered_bundle(self):
        with open(self.kit.p("bundle", "images", "web.oci.tar"), "a") as f:
            f.write("!")
        codes, r = self.refusals(self.kit.argv(dry_run=True))
        self.assertEqual(codes, {"bundle.invalid"})
        self.assertIn("images/web.oci.tar has been altered", r["refusals"][0]["detail"])

    def test_refuses_unsigned_or_swapped_images(self):
        b = self.kit.bundle(VERSION, sequence=5, name="bundle-unsigned", sign_images=False)
        codes, r = self.refusals(self.kit.argv(bundle=b, dry_run=True))
        self.assertEqual(codes, {"images.unsigned"})
        self.assertIn("images are unsigned", r["refusals"][0]["detail"])
        # A release-signed bundle whose image archive was swapped after the images were attested.
        oci_archive(self.kit.p("bundle", "images", "core-api.oci.tar"), "sha256:" + "7" * 64)
        self.kit.rebuild(self.kit.p("bundle"), VERSION)
        codes, r = self.refusals(self.kit.argv(dry_run=True))
        self.assertEqual(codes, {"images.mismatch"})
        self.assertIn("core-api", r["refusals"][0]["detail"])

    def test_refuses_an_image_attested_by_a_key_not_trusted_for_images(self):
        doc = jload(self.kit.p("trusted.json"))
        doc["keys"][0]["purposes"] = ["release", "licence", "revocation", "model_pack"]
        with open(self.kit.p("trusted.json"), "w") as f:
            json.dump(doc, f)
        codes, r = self.refusals(self.kit.argv(dry_run=True))
        self.assertEqual(codes, {"images.mismatch"})
        self.assertIn("not trusted to sign image documents", r["refusals"][0]["detail"])

    def test_refuses_ai_outside_the_registration_or_without_a_valid_pack(self):
        def m(s):
            s["installation"]["ai"]["location"] = "tl-dc2"
        codes, _ = self.refusals(self.kit.argv(site=self.kit.site(m), dry_run=True))
        self.assertEqual(codes, {"ai.location_not_registered"})

        def other_model(s):
            s["installation"]["ai"]["model"] = "other-test-model"
        codes, _ = self.refusals(self.kit.argv(site=self.kit.site(other_model), dry_run=True))
        self.assertEqual(codes, {"ai.model_pack_invalid"})
        argv = self.kit.argv(dry_run=True)
        i = argv.index("--model-pack")
        codes, _ = self.refusals(argv[:i] + argv[i + 2:])
        self.assertEqual(codes, {"ai.model_pack_missing"})

    def test_refuses_a_vendor_operated_site_a_vendor_administrator_and_a_downgrade(self):
        def m(s):
            s["technical_mode"] = "dedicated_cloud"
            s["deployment_model"] = "vendor_operated"
            s["installation"]["first_administrator"]["email"] = "ops@support.thyron.example.invalid"
        codes, _ = self.refusals(self.kit.argv(site=self.kit.site(m), dry_run=True))
        self.assertTrue({"site.not_customer_operated", "admin.vendor_address", "licence.site_mismatch"} <= codes, codes)
        os.makedirs(self.kit.p("state"))
        with open(self.kit.p("state", "state.json"), "w") as f:
            json.dump({"installed_version": "2.2.0"}, f)
        codes, _ = self.refusals(self.kit.argv(dry_run=True))
        self.assertEqual(codes, {"install.downgrade"})

    def test_refuses_an_incomplete_site_description(self):
        def m(s):
            del s["installation"]["first_administrator"]
            s["installation"]["object_storage"]["object_lock"] = False
            s["installation"]["database"]["cidrs"] = ["not-a-range"]
        codes, r = self.refusals(self.kit.argv(site=self.kit.site(m), dry_run=True))
        self.assertEqual(codes, {"usage.site_invalid"})
        text = " ".join(x["detail"] for x in r["refusals"])
        for part in ("first_administrator", "object_lock", "not-a-range"):
            self.assertIn(part, text)

    def test_every_refusal_code_is_listed(self):
        with open(os.path.join(HERE, "sovereign_install.py")) as f:
            src = f.read()
        import re
        used = set(re.findall(r'\("([a-z_]+\.[a-z_]+)",', src)) | {"usage.site_invalid", "render.policy"}
        self.assertEqual(used - set(si.REFUSALS), set())

    # ------------------------------------------------------- installing
    def test_installs_in_order_then_a_second_run_changes_nothing(self):
        ex = FakeExecutor(answers=ready(self.kit))
        calls = []
        orig = si.http_json

        def fake_http(method, url, token, body=None, ca_file=None, timeout=60):
            calls.append((method, url, body))
            self.assertEqual(token, "site-staff-token")
            if method == "GET":
                return 200, {"data": [], "meta": {}}
            return 201, {"data": {"tenant": {"id": "t-1"}, "owner_invitation": {"id": "i-1", "token": "one-time-invitation-token", "expires_at": "2027-01-03T00:00:00Z"}}}
        si.http_json = fake_http
        os.environ["THYRON_SITE_ADMIN_TOKEN"] = "site-staff-token"
        try:
            code, r = go(self.kit, self.kit.argv(), ex)
            self.assertIn(code, (0, 3), r)  # 3: verify-site leaves items for people (nothing observed on site yet)
            runs = ex.runs()
            idx = lambda prefix: next(i for i, c in enumerate(runs) if c.startswith(prefix))  # noqa: E731
            self.assertLess(idx("skopeo copy"), idx("kubectl apply -f"))
            self.assertLess(idx("kubectl -n thyron wait --for=condition=complete job/db-migrate"), idx(f"kubectl apply -f {self.kit.p('out', 'rendered', '20-application.yaml')}"))
            self.assertLess(idx(f"kubectl apply -f {self.kit.p('out', 'rendered', '20-application.yaml')}"), idx("kubectl -n thyron rollout status deployment/web"))
            self.assertEqual([c[0] for c in calls], ["GET", "POST"])
            self.assertEqual(calls[1][2]["owner_email"], "platform.owner@institution.example.invalid")
            self.assertEqual(calls[1][2]["edition"], "sovereign")
            # The token went to the 0600 file only, never to the output or the record.
            self.assertEqual(os.stat(self.kit.p("invitation.json")).st_mode & 0o777, 0o600)
            self.assertNotIn("one-time-invitation-token", json.dumps(r))
            record = text(r["record"]["path"])
            self.assertNotIn("one-time-invitation-token", record)
            self.assertNotIn("site-staff-token", record)
            rec = json.loads(record)
            self.assertEqual(rec["format"], "thyron.installation-record/1")
            self.assertEqual(rec["operator"], "Example institution platform team")
            self.assertIn(rec["outcome"], ("installed_and_verified", "installed_review_needed"))
            self.assertEqual(rec["verified"]["bundle"]["version"], VERSION)
            self.assertEqual(set(rec["rendered"]), {"foundation", "app"})
            self.assertTrue(os.path.exists(rec["verify_site"]["report"]))
            state = jload(self.kit.p("state", "state.json"))
            self.assertEqual(state["installed_version"], VERSION)
            self.assertEqual(state["highest_revocation_sequence"], 5)
            self.assertEqual(jload(self.kit.p("state", "revocations-state.json"))["highest_revocation_sequence"], 5)

            # Second run: images present, migrations done for this version, administrator invited.
            reg = "registry.institution.example.invalid/thyron"
            answers = ready(self.kit)
            for n, d in DIGESTS.items():
                answers[f"skopeo inspect --format {{{{.Digest}}}} docker://{reg}/{n}@{d}"] = (0, d + "\n")
                answers[f"skopeo inspect --format {{{{.Digest}}}} docker://{reg}/{n}:sha256-"] = (0, "sha256:" + "9" * 64 + "\n")
            answers["kubectl -n thyron get job db-migrate"] = (0, f"{reg}/migrate@{DIGESTS['migrate']} 1")
            ex2 = FakeExecutor(answers=answers)
            calls.clear()
            code2, r2 = go(self.kit, self.kit.argv(), ex2)
            self.assertIn(code2, (0, 3), r2)
            runs2 = ex2.runs()
            self.assertFalse([c for c in runs2 if c.startswith(("skopeo copy", "kubectl -n thyron delete job", "kubectl -n thyron wait"))], runs2)
            self.assertEqual(calls, [])
            status = {s["id"]: s["status"] for s in r2["steps"]}
            self.assertEqual(status["image.core-api"], "already_done")
            self.assertEqual(status["migrate"], "already_done")
            self.assertEqual(status["first_administrator"], "already_invited")
            self.assertEqual(r2["rendered"], r["rendered"])
        finally:
            si.http_json = orig
            del os.environ["THYRON_SITE_ADMIN_TOKEN"]

    def test_stops_at_an_unmet_prerequisite_or_a_failed_step_and_records_it(self):
        ex = FakeExecutor(answers={})  # no labelled namespaces
        code, r = go(self.kit, self.kit.argv(), ex)
        self.assertEqual(code, 1)
        self.assertEqual(r["failed_step"], "prerequisite.namespace.ingress")
        self.assertFalse([c for c in ex.runs() if c.startswith("kubectl apply")])
        self.assertTrue(os.path.exists(r["record"]["path"]))
        ex = FakeExecutor(answers=ready(self.kit), fail_on="kubectl -n thyron wait")
        code, r = go(self.kit, self.kit.argv(), ex)
        self.assertEqual(code, 1)
        self.assertEqual(r.get("failed_step"), "migrate", r)
        self.assertFalse([c for c in ex.runs() if "20-application.yaml" in c], "the application is not applied after failed migrations")
        self.assertNotIn("installed_version", jload(self.kit.p("state", "state.json")))


class TestPlanningWithoutNode(unittest.TestCase):
    """The site checks alone, with no thyron-release."""

    def site(self):
        with open(EXAMPLE) as f:
            return json.load(f)

    def test_example_is_complete(self):
        self.assertEqual(si.check_installation(self.site()), [])
        self.assertEqual(si.site_refusals(self.site(), {}, "sovereign"), [])

    def test_non_sovereign_editions_need_no_customer_keys(self):
        s = self.site()
        s["installation"]["edition"] = "enterprise"
        del s["installation"]["key_management"]
        s["registration"]["customer_managed_keys"] = False
        self.assertEqual(si.site_refusals(s, {}, "enterprise"), [])
        self.assertEqual([c for c, _ in si.site_refusals(s, {}, "sovereign")], ["keys.customer_keys_missing"])

    def test_version_order(self):
        self.assertLess(si.version_key("2.1.0-rc.1"), si.version_key("2.1.0"))
        self.assertLess(si.version_key("2.1.0"), si.version_key("2.10.0"))


if __name__ == "__main__":
    unittest.main(verbosity=1)
