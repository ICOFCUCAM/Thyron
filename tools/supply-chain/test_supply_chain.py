#!/usr/bin/env python3
"""Tests of the release image supply-chain helpers.

The end-to-end test assembles an attestation the way the release workflow
does, then signs and verifies it with the real thyron-release CLI (compiled
from packages/release-tools into a temporary directory) with a key made at
run time. No registry, Docker or network is needed.

Run: python3 -I tools/supply-chain/test_supply_chain.py
"""
import io
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
import supply_chain as sc  # noqa: E402

COMMIT = "c" * 40
RELEASE_DOCKERFILES = ["services/core-api/Dockerfile", "infra/docker/migrate.Dockerfile", "infra/web/Dockerfile", "services/hybrid-link/Dockerfile"]


def run(argv):
    out = []
    code = sc.main(argv, out=out.append)
    return code, "\n".join(out)


def oci_archive(path, digest):
    with tarfile.open(path, "w", format=tarfile.USTAR_FORMAT) as t:
        for name, data in (("oci-layout", b'{"imageLayoutVersion":"1.0.0"}'),
                           ("index.json", json.dumps({"schemaVersion": 2, "manifests": [{"digest": digest, "size": 2}]}).encode())):
            info = tarfile.TarInfo(name)
            info.size = len(data)
            t.addfile(info, io.BytesIO(data))


def node_cli(tmp):
    tsc = os.path.join(REPO, "node_modules", ".bin", "tsc")
    if not shutil.which("node") or not os.path.exists(tsc):
        return None
    out = os.path.join(tmp, "release-tools")
    subprocess.run([tsc, "-p", os.path.join(REPO, "packages", "release-tools", "tsconfig.build.json"), "--outDir", out], check=True, capture_output=True)
    return ["node", os.path.join(out, "cli.js")]


class Bases(unittest.TestCase):
    def test_release_dockerfiles_are_pinned(self):
        for rel in RELEASE_DOCKERFILES:
            code, out = run(["bases", os.path.join(REPO, rel)])
            self.assertEqual(code, 0, rel)
            bases = json.loads(out)
            self.assertTrue(bases and all("@sha256:" in b for b in bases), rel)

    def test_unpinned_base_and_frontend_refused(self):
        tmp = tempfile.mkdtemp()
        try:
            p = os.path.join(tmp, "Dockerfile")
            with open(p, "w") as f:
                f.write("# syntax=docker/dockerfile:1.7\nFROM node:22 AS build\nFROM build\nFROM scratch\n")
            code, _ = run(["bases", p])
            self.assertEqual(code, 1)
            with open(p, "w") as f:
                f.write(f"FROM node:22@sha256:{'a' * 64} AS build\nFROM --platform=linux/amd64 build AS second\nFROM scratch\n")
            self.assertEqual(run(["bases", p]), (0, json.dumps([f"node:22@sha256:{'a' * 64}"])))
            with open(p, "w") as f:
                f.write(f"FROM node@sha256:{'a' * 64}\n")
            self.assertEqual(run(["bases", p])[0], 1, "a digest without a tag is not reviewable")
        finally:
            shutil.rmtree(tmp)


class Provenance(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def argv(self, **over):
        a = {"name": "core-api", "image": "registry.example.invalid/thyron/core-api", "digest": "sha256:" + "1" * 64,
             "dockerfile": os.path.join(REPO, "services/core-api/Dockerfile"), "repository": "https://example.invalid/thyron", "commit": COMMIT,
             "ref": "refs/tags/v2.1.0", "builder-id": "https://example.invalid/thyron/.github/workflows/release-images.yml@refs/tags/v2.1.0",
             "invocation-id": "run-1", "source-date-epoch": "1766448000", "started-at": "2026-12-23T00:00:00Z", "finished-at": "2026-12-23T00:10:00Z",
             "out": os.path.join(self.tmp, "p.json"), "predicate-out": os.path.join(self.tmp, "pred.json")}
        a.update(over)
        out = ["provenance"]
        for k, v in a.items():
            if v is not None:
                out += [f"--{k}", v]
        return out

    def test_statement(self):
        code, _ = run(self.argv())
        self.assertEqual(code, 0)
        with open(os.path.join(self.tmp, "p.json")) as f:
            st = json.load(f)
        self.assertEqual(st["_type"], "https://in-toto.io/Statement/v1")
        self.assertEqual(st["predicateType"], "https://slsa.dev/provenance/v1")
        self.assertEqual(st["subject"], [{"name": "registry.example.invalid/thyron/core-api", "digest": {"sha256": "1" * 64}}])
        bd = st["predicate"]["buildDefinition"]
        self.assertEqual(bd["buildType"], sc.BUILD_TYPE)
        deps = bd["resolvedDependencies"]
        self.assertEqual(deps[0]["digest"], {"gitCommit": COMMIT})
        self.assertTrue(any(d["uri"].startswith("oci://node:") for d in deps))
        self.assertTrue(any(d["uri"].startswith("oci://gcr.io/distroless/") for d in deps))
        with open(os.path.join(self.tmp, "pred.json")) as f:
            self.assertEqual(json.load(f), st["predicate"])

    def test_refusals(self):
        self.assertEqual(run(self.argv(digest="sha256:short"))[0], 1)
        self.assertEqual(run(self.argv(image="registry.example.invalid/thyron/other"))[0], 1)
        self.assertEqual(run(self.argv(**{"source-date-epoch": "now"}))[0], 1)
        self.assertEqual(run(self.argv(**{"started-at": "yesterday"}))[0], 1)
        self.assertEqual(run(self.argv() + ["--build-arg", "NPM_TOKEN=x"])[0], 1)
        self.assertEqual(run(self.argv() + ["--build-arg", "APP_DIST=apps/client-portal/dist"])[0], 0)
        self.assertEqual(run(["provenance"])[0], 2)


class Attestation(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.dir = os.path.join(self.tmp, "release-images")
        for sub in ("digests", "sbom", "provenance", "images", "signatures"):
            os.makedirs(os.path.join(self.dir, sub))
        for i, name in enumerate(["core-api", "migrate"], 1):
            digest = "sha256:" + str(i) * 64
            dockerfile = {"core-api": "services/core-api/Dockerfile", "migrate": "infra/docker/migrate.Dockerfile"}[name]
            image = f"registry.example.invalid/thyron/{name}"
            with open(os.path.join(self.dir, "digests", f"{name}.json"), "w") as f:
                json.dump({"name": name, "image": image, "digest": digest, "dockerfile": dockerfile}, f)
            with open(os.path.join(self.dir, "sbom", f"{name}.spdx.json"), "w") as f:
                json.dump({"spdxVersion": "SPDX-2.3", "SPDXID": "SPDXRef-DOCUMENT", "name": name}, f)
            code, _ = run(["provenance", "--name", name, "--image", image, "--digest", digest, "--dockerfile", os.path.join(REPO, dockerfile),
                           "--repository", "https://example.invalid/thyron", "--commit", COMMIT, "--ref", "refs/tags/v2.1.0",
                           "--builder-id", "https://example.invalid/wf", "--invocation-id", "1", "--source-date-epoch", "1766448000",
                           "--started-at", "2026-12-23T00:00:00Z", "--finished-at", "2026-12-23T00:10:00Z",
                           "--out", os.path.join(self.dir, "provenance", f"{name}.intoto.json")])
            self.assertEqual(code, 0)
            oci_archive(os.path.join(self.dir, "images", f"{name}.oci.tar"), digest)
            oci_archive(os.path.join(self.dir, "signatures", f"{name}.sig.oci.tar"), "sha256:" + "9" * 64)
        with open(os.path.join(self.tmp, "cosign.pub"), "w") as f:
            f.write("-----BEGIN PUBLIC KEY-----\nTEST-ONLY-NOT-A-KEY\n-----END PUBLIC KEY-----\n")

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def assemble(self, *extra):
        return run(["attestation", "--dir", self.dir, "--release", "2.1.0", "--repository", "https://example.invalid/thyron", "--commit", COMMIT,
                    "--ref", "refs/tags/v2.1.0", "--builder-id", "https://example.invalid/wf", "--run-id", "1",
                    "--cosign-public-key", os.path.join(self.tmp, "cosign.pub"), "--out", os.path.join(self.tmp, "att.json"),
                    "--components-out", os.path.join(self.tmp, "components.json"), "--created-at", "2026-12-23T01:00:00Z", *extra])

    def test_assembles_attestation_and_components(self):
        code, out = self.assemble()
        self.assertEqual(code, 0, out)
        with open(os.path.join(self.tmp, "att.json")) as f:
            att = json.load(f)
        self.assertEqual(att["format"], "thyron.image-attestation/1")
        self.assertEqual([i["name"] for i in att["images"]], ["core-api", "migrate"])
        core = att["images"][0]
        self.assertIn("signature_archive", core)
        self.assertNotIn("attestations_archive", core)
        self.assertTrue(core["base_images"] and all("@sha256:" in b for b in core["base_images"]))
        self.assertEqual(len(att["admission_keys"]), 1)
        with open(os.path.join(self.tmp, "components.json")) as f:
            comps = json.load(f)
        self.assertEqual(comps[1], {"name": "migrate", "version": "2.1.0", "kind": "image", "image": "registry.example.invalid/thyron/migrate",
                                    "image_digest": "sha256:" + "2" * 64, "files": ["images/migrate.oci.tar"]})

    def test_refuses_missing_files_and_mismatched_provenance(self):
        os.remove(os.path.join(self.dir, "sbom", "migrate.spdx.json"))
        code, _ = self.assemble()
        self.assertEqual(code, 1)
        with open(os.path.join(self.dir, "sbom", "migrate.spdx.json"), "w") as f:
            f.write("{}")
        with open(os.path.join(self.dir, "digests", "migrate.json")) as f:
            d = json.load(f)
        d["digest"] = "sha256:" + "8" * 64
        with open(os.path.join(self.dir, "digests", "migrate.json"), "w") as f:
            json.dump(d, f)
        self.assertEqual(self.assemble()[0], 1)

    def test_signed_at_the_ceremony_and_verified_offline(self):
        cli = node_cli(self.tmp)
        if cli is None:
            self.skipTest("Node and TypeScript are not installed")
        self.assertEqual(self.assemble()[0], 0)
        k = lambda n: os.path.join(self.tmp, n)  # noqa: E731
        def tool(*args):
            return subprocess.run(cli + list(args), capture_output=True, text=True)
        self.assertEqual(tool("keygen", "--private", k("img.key"), "--public", k("img.pub")).returncode, 0)
        self.assertEqual(tool("trust", "--keys", k("trusted.json"), "--public", k("img.pub"), "--purposes", "image", "--valid-from", "2020-01-01T00:00:00Z").returncode, 0)
        signed = tool("images", "sign", "--in", k("att.json"), "--key", k("img.key"), "--out", k("thyron-images.json"), "--base", self.dir)
        self.assertEqual(signed.returncode, 0, signed.stderr)
        v = tool("images", "verify", "--attestation", k("thyron-images.json"), "--trusted-keys", k("trusted.json"), "--base", self.dir, "--release", "2.1.0")
        self.assertEqual(v.returncode, 0, v.stdout + v.stderr)
        # A rebuilt archive with another digest is refused.
        oci_archive(os.path.join(self.dir, "images", "core-api.oci.tar"), "sha256:" + "7" * 64)
        v = tool("images", "verify", "--attestation", k("thyron-images.json"), "--trusted-keys", k("trusted.json"), "--base", self.dir)
        self.assertEqual(v.returncode, 1)
        self.assertIn("differs from the attestation", v.stdout)


class SameDigest(unittest.TestCase):
    def test_reproducibility_check(self):
        tmp = tempfile.mkdtemp()
        try:
            def p(n, d):
                with open(os.path.join(tmp, n), "w") as f:
                    json.dump({"containerimage.digest": d}, f)
                return os.path.join(tmp, n)
            a, b, c = p("a", "sha256:" + "1" * 64), p("b", "sha256:" + "1" * 64), p("c", "sha256:" + "2" * 64)
            self.assertEqual(run(["same-digest", a, b])[0], 0)
            self.assertEqual(run(["same-digest", a, c])[0], 1)
        finally:
            shutil.rmtree(tmp)


if __name__ == "__main__":
    unittest.main(verbosity=1)
