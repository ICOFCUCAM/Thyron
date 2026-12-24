#!/usr/bin/env python3
"""Tests for the security and privacy pack generator (M22 B).

    python3 -I tools/assurance/test_security_pack.py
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
import security_pack as sp  # noqa: E402

REPO = os.path.dirname(os.path.dirname(HERE))


def quiet(fn, *args):
    out = io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
        code = fn(*args)
    return code, out.getvalue()


def files(d):
    out = {}
    for root, _, names in os.walk(d):
        for n in names:
            with open(os.path.join(root, n), "rb") as f:
                out[os.path.relpath(os.path.join(root, n), d)] = f.read()
    return out


class PackTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="thyron-pack-test-")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def deployment(self, **kw):
        d = {"format": sp.DEPLOYMENT_FORMAT, "name": "Example deployment", "model": "dedicated", **kw}
        p = os.path.join(self.tmp, "deployment.json")
        with open(p, "w", encoding="utf-8") as f:
            json.dump(d, f)
        return p

    def test_committed_pack_is_current(self):
        self.assertEqual(sp.check(REPO, os.path.join(REPO, sp.DEFAULT_OUT)), [])
        self.assertEqual(quiet(sp.main, ["check"])[0], 0)

    def test_build_is_reproducible(self):
        a, b = os.path.join(self.tmp, "a"), os.path.join(self.tmp, "b")
        sp.build(REPO, a)
        sp.build(REPO, b)
        self.assertEqual(files(a), files(b))
        m = json.loads(files(a)["MANIFEST.json"])
        self.assertEqual(m["format"], sp.FORMAT)
        for name, digest in m["files"].items():
            self.assertEqual(sp.sha(files(a)[name]), digest, name)

    def test_tampering_or_a_changed_source_is_detected(self):
        pack = os.path.join(self.tmp, "pack")
        sp.build(REPO, pack)
        with open(os.path.join(pack, sp.MD_NAME), "a", encoding="utf-8") as f:
            f.write("THYRON is certified.\n")
        with open(os.path.join(pack, "extra.md"), "w", encoding="utf-8") as f:
            f.write("x")
        probs = sp.check(REPO, pack)
        self.assertTrue(any(sp.MD_NAME in p and "differs" in p for p in probs), probs)
        self.assertTrue(any("extra.md: not produced" in p for p in probs), probs)
        self.assertEqual(quiet(sp.main, ["check", "--pack", pack])[0], 1)

    def test_contents_come_from_the_sources(self):
        md = sp.render_md(sp.build_blocks(sp.Sources(REPO), None))
        # The catalogue, the key scope and the alerts of M22 B, read from their files.
        for want in ("A.8.24", "Use of cryptography", "Connection secrets", "Text kept in the database",
                     "THY-MON-62", "THY-MON-63", "NFR-SE-09", "ai_processing_locations", "not a certification"):
            self.assertIn(want, md)
        for model in ("Shared regional", "Dedicated", "Sovereign national", "Air-gapped"):
            self.assertIn(f"### {model}", md)
        self.assertNotRegex(md, r"(?i)\bis certified\b|\bcertified (to|against|for)\b")

    def test_every_diagram_is_accessible_svg(self):
        sp.build(REPO, self.tmp)
        for name in ("data-flows", "shared-regional", "dedicated", "sovereign-national", "air-gapped"):
            s = files(self.tmp)[f"diagrams/{name}.svg"].decode()
            self.assertTrue(s.startswith("<svg") and 'role="img"' in s and "<title" in s and "<desc" in s, name)

    def test_general_edition_names_no_subprocessor_or_contact(self):
        md = sp.render_md(sp.build_blocks(sp.Sources(REPO), None))
        self.assertIn("None is configured in this edition", md)
        self.assertIn("names no security contact", md)
        self.assertNotIn("Sub-processors as configured for this deployment", md)

    def test_deployment_edition_lists_what_is_configured_only(self):
        p = self.deployment(subprocessors=[{"name": "Example hosting", "purpose": "Infrastructure", "locations": ["region-1"]}],
                            security_contact="mailto:security@example.org")
        sp.build(REPO, self.tmp, p)
        md = files(self.tmp)[sp.MD_NAME].decode()
        self.assertIn("| Example hosting | Infrastructure | region-1 | not stated |", md)
        self.assertIn("`mailto:security@example.org`", md)
        self.assertIn("**Example deployment**", md)

    def test_bad_deployment_files_are_refused(self):
        for kw in ({"model": "somewhere"}, {"name": ""}, {"subprocessors": [{"name": "x"}]},
                   {"security_contact": "security@example.org"}, {"customers": ["x"]}):
            with self.assertRaises(sp.PackError, msg=kw):
                sp.load_deployment(self.deployment(**kw))

    def test_a_missing_reference_architecture_path_fails_the_build(self):
        fake = os.path.join(self.tmp, "repo")
        for rel in ("infra/README.md", "database/migrations/0061_control_evidence.sql", "services/core-api/src/keys/keys.controller.ts",
                    "apps/client-portal/src/messages/en.json", "docs/spec/20-non-functional-requirements.md",
                    "docs/brand/palette.json", "docs/brand/logo/thyron-lockup-on-dark.svg"):
            os.makedirs(os.path.dirname(os.path.join(fake, rel)), exist_ok=True)
            shutil.copyfile(os.path.join(REPO, rel), os.path.join(fake, rel))
        shutil.copytree(os.path.join(REPO, "infra/monitoring/rules"), os.path.join(fake, "infra/monitoring/rules"))
        with self.assertRaises(sp.PackError) as e:
            sp.build(fake, os.path.join(self.tmp, "out"))
        self.assertIn("does not exist", str(e.exception))

    def test_usage(self):
        self.assertEqual(quiet(sp.main, ["nonsense"])[0], 2)


if __name__ == "__main__":
    unittest.main()
