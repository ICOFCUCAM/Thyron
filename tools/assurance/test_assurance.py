#!/usr/bin/env python3
"""Tests for the certification mapping checker and the evidence pack.

    python3 -I tools/assurance/test_assurance.py
"""
import contextlib
import io
import json
import os
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import check_mappings as cm  # noqa: E402
import evidence_pack as ep  # noqa: E402

REPO = os.path.dirname(os.path.dirname(HERE))


def quiet(fn, *args):
    out = io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
        code = fn(*args)
    return code, out.getvalue()


class FakeRepo:
    """A copy of the parts of the repository the mapping checker reads."""

    def __init__(self):
        self.root = tempfile.mkdtemp(prefix="thyron-assurance-")
        for rel in (cm.CONTROLS_INDEX,):
            self.copy(rel)
        shutil.copytree(os.path.join(REPO, cm.CERT_DIR), os.path.join(self.root, cm.CERT_DIR))

    def copy(self, rel):
        os.makedirs(os.path.dirname(os.path.join(self.root, rel)), exist_ok=True)
        shutil.copyfile(os.path.join(REPO, rel), os.path.join(self.root, rel))

    def edit(self, rel, old, new):
        p = os.path.join(self.root, rel)
        with open(p, encoding="utf-8") as f:
            s = f.read()
        assert old in s, old
        with open(p, "w", encoding="utf-8") as f:
            f.write(s.replace(old, new, 1))

    def problems(self):
        # Links to files outside the copied folders are not this test's subject.
        return [p for p in cm.run(self.root)["problems"] if "does not exist" not in p]


class MappingTest(unittest.TestCase):
    ISO = cm.SCHEMES["iso-iec-27001-2022"]["file"]
    SOC = cm.SCHEMES["aicpa-soc-2"]["file"]

    def setUp(self):
        self.repo = FakeRepo()

    def tearDown(self):
        shutil.rmtree(self.repo.root, ignore_errors=True)

    def test_committed_mappings_pass(self):
        r = cm.run(REPO)
        self.assertEqual(r["problems"], [])
        self.assertEqual(r["schemes"]["iso-iec-27001-2022"]["mapped"], 93)
        self.assertEqual(r["schemes"]["aicpa-soc-2"]["mapped"], 61)
        self.assertEqual(quiet(cm.main, [])[0], 0)

    def test_scheme_id_lists(self):
        iso = cm.SCHEMES["iso-iec-27001-2022"]["ids"]
        self.assertEqual((len(iso), iso[0], iso[-1]), (93, "A.5.1", "A.8.34"))
        soc = cm.SCHEMES["aicpa-soc-2"]["ids"]
        self.assertEqual(len([i for i in soc if i.startswith("CC")]), 33)
        self.assertEqual(len(soc), 61)

    def test_missing_and_duplicate_controls(self):
        self.repo.edit(self.ISO, "| A.8.23 | Web filtering |", "| A.8.22 | Web filtering |")
        probs = self.repo.problems()
        self.assertTrue(any("A.8.23 is not mapped" in p for p in probs), probs)
        self.assertTrue(any("A.8.22: listed twice" in p for p in probs), probs)

    def test_unknown_id_status_provider_and_control(self):
        self.repo.edit(self.SOC, "| CC9.2 |", "| CC9.3 |")
        self.repo.edit(self.SOC, "| PI1.5 | Inputs and outputs stored completely and accurately | C-34, C-38 | Hash chains | THYRON | Built |",
                       "| PI1.5 | Inputs and outputs stored completely and accurately | C-34, C-99 | Hash chains | vendor | Met |")
        probs = self.repo.problems()
        for want in ("CC9.3 is not a SOC 2", "CC9.2 is not mapped", "status 'Met'", "provided by 'vendor'", "control C-99 is not in"):
            self.assertTrue(any(want in p for p in probs), (want, probs))

    def test_control_evidence_catalogue_names_mapped_controls(self):
        self.assertEqual(cm.run(REPO)["catalogue_rows"], 28)
        self.repo.copy(cm.CATALOGUE_MIGRATION)
        self.assertEqual(self.repo.problems(), [])
        self.repo.edit(cm.CATALOGUE_MIGRATION, "('iso27001_2022', 'A.8.15', 'Logging', 'audit_chain')", "('iso27001_2022', 'A.8.99', 'Logging', 'audit_chain')")
        self.repo.edit(cm.CATALOGUE_MIGRATION, "('soc2_tsc', 'CC8.1', 'Change management',", "('soc2_tsc', 'CC8.1', 'Changes',")
        probs = self.repo.problems()
        self.assertTrue(any("A.8.99 is not mapped in" in p for p in probs), probs)
        self.assertTrue(any("CC8.1 title 'Changes' differs" in p for p in probs), probs)

    def test_control_ranges_are_expanded(self):
        self.assertEqual(cm.cited_controls("C-01–C-03, C-08"), ["C-01", "C-02", "C-03", "C-08"])

    def test_broken_links_and_anchors(self):
        self.repo.edit(self.ISO, "[spec 23 §10 RACI](../../spec/23-operations.md#10-raci)",
                       "[spec 23 §10 RACI](../../spec/23-operations.md#no-such-heading) [x](../nowhere.md)")
        self.repo.copy("docs/spec/23-operations.md")
        probs = cm.run(self.repo.root)["problems"]
        self.assertTrue(any("no heading #no-such-heading" in p for p in probs), probs)
        self.assertTrue(any("nowhere.md does not exist" in p for p in probs), probs)

    def test_slug(self):
        self.assertEqual(cm.slug("8. Procurement security: FedRAMP, StateRAMP and others"),
                         "8-procurement-security-fedramp-stateramp-and-others")
        self.assertEqual(cm.slug("2. Zero Trust security model (source A)"), "2-zero-trust-security-model-source-a")


class EvidencePackTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="thyron-pack-")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def build(self, *extra):
        return quiet(ep.main, ["build", "--out", self.tmp, "--checks", "mappings", "--at", "2027-01-10T00:00:00Z",
                               "--commit", "c" * 40, *extra])

    def test_pack_without_release_evidence_records_what_is_missing(self):
        code, out = self.build("--release", "1.0.0", "--evidence-dir", os.path.join(self.tmp, "none"))
        self.assertEqual(code, 0, out)
        pack = os.path.join(self.tmp, "thyron-evidence-pack-1.0.0")
        with open(os.path.join(pack, "MANIFEST.json")) as f:
            m = json.load(f)
        self.assertEqual(m["format"], ep.FORMAT)
        self.assertEqual(m["checks"], [{"name": "mappings", "title": ep.CHECKS["mappings"]["title"], "exit_code": 0, "result": "passed",
                                        "log": "checks/mappings.log"}])
        self.assertEqual(len(m["missing"]), 4, m["missing"])
        paths = {f["path"] for f in m["files"]}
        for want in ("checks/mappings.log", "certification/04-controls-evidence-index.md", "certification/iso-iec-27001-2022/README.md",
                     "certification/aicpa-soc-2/README.md", "certification/penetration-testing.md", "FOR-PEOPLE.md"):
            self.assertIn(want, paths)
        with open(os.path.join(pack, "FOR-PEOPLE.md")) as f:
            people = f.read()
        self.assertIn("| A.6.1 | Screening | THYRON | Not covered |", people)
        self.assertNotIn("| A.8.3 |", people)  # Built
        self.assertEqual(quiet(ep.main, ["verify", "--pack", pack])[0], 0)

    def test_release_register_is_assessed_and_tampering_is_detected(self):
        rel = os.path.join(self.tmp, "evidence", "1.0.0")
        os.makedirs(os.path.join(rel, "security"))
        os.makedirs(os.path.join(rel, "report"))
        with open(os.path.join(rel, "security", "pentest-findings.json"), "w") as f:
            json.dump({"format": "thyron.pentest-findings/1", "tests": [], "findings": []}, f)
        for n in ("release-readiness.json", "release-readiness.md"):
            with open(os.path.join(rel, "report", n), "w") as f:
                f.write("{}" if n.endswith("json") else "# report")
        code, out = self.build("--release", "1.0.0", "--evidence-dir", os.path.join(self.tmp, "evidence"))
        self.assertEqual(code, 0, out)
        pack = os.path.join(self.tmp, "thyron-evidence-pack-1.0.0")
        with open(os.path.join(pack, "release", "pentest-assessment.json")) as f:
            a = json.load(f)
        self.assertTrue(a["valid"])
        self.assertEqual(a["testing"][0], "no independent penetration test is recorded")
        self.assertIn("1.0.0 is a major release", a["testing"][1])
        with open(os.path.join(pack, "MANIFEST.json")) as f:
            self.assertEqual(json.load(f)["missing"], ["signed image verification of a release bundle (give --bundle and --trusted-keys)"])
        with open(os.path.join(pack, "release", "release-readiness.md"), "a") as f:
            f.write("\nall gates passed\n")
        with open(os.path.join(pack, "extra.txt"), "w") as f:
            f.write("x")
        code, out = quiet(ep.main, ["verify", "--pack", pack])
        self.assertEqual(code, 1)
        self.assertIn("release/release-readiness.md: changed", out)
        self.assertIn("extra.txt: not in the manifest", out)

    def test_failed_check_is_recorded_not_hidden(self):
        ep.CHECKS["failing"] = {"title": "A failing check", "argv": [sys.executable, "-I", "-c", "import sys; print('bad'); sys.exit(1)"]}
        try:
            code, out = self.build("--checks", "failing")
        finally:
            del ep.CHECKS["failing"]
        self.assertEqual(code, 0, out)
        self.assertIn("failed: failing", out)
        pack = [d for d in os.listdir(self.tmp) if d.startswith("thyron-evidence-pack-")][0]
        with open(os.path.join(self.tmp, pack, "MANIFEST.json")) as f:
            self.assertEqual(json.load(f)["checks"][0]["result"], "failed")

    def test_usage_errors(self):
        self.assertEqual(quiet(ep.main, ["build", "--out", self.tmp, "--checks", "nope"])[0], 2)
        self.assertEqual(quiet(ep.main, ["build", "--out", self.tmp, "--release", "v1"])[0], 2)
        self.assertEqual(quiet(ep.main, ["build", "--out", self.tmp, "--bundle", "x"])[0], 2)
        self.assertEqual(quiet(ep.main, [])[0], 2)


if __name__ == "__main__":
    unittest.main(verbosity=1)
