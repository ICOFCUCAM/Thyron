#!/usr/bin/env python3
"""Tests for the release notes generator (git and the AI gateway simulated).

Run: python3 -I tools/release-notes/test_generate.py
"""
import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import generate as g  # noqa: E402


class Proc:
    def __init__(self, out, code=0):
        self.stdout, self.returncode, self.stderr = out, code, ""


GIT = Proc("aaa1111\tM22-D: status page\nbbb2222\tFix a typo [no-notes]\nccc3333\tM22-D: support tickets\n")


def write(d, name, text):
    with open(os.path.join(d, name), "w", encoding="utf-8") as f:
        f.write(text)


class Notes(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.frag = os.path.join(self.tmp.name, "changelog.d")
        os.makedirs(self.frag)
        write(self.frag, "status.md", "---\nsection: added\naudience: customers\ncommits: aaa1111\nreviewed_by: A Reviewer\n---\n"
                                      "A status page.\nfr:\nUne page d'état.\n")
        self.out = os.path.join(self.tmp.name, "out")

    def tearDown(self):
        self.tmp.cleanup()

    def run_main(self, env, opener=None, *extra):
        with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            return g.main(["generate.py", "--version", "1.4.0", "--from", "v1.3.0", "--fragments", self.frag, "--out", self.out, *extra],
                          env=env, run=lambda *a, **k: GIT, opener=opener)

    def read(self, name):
        with open(os.path.join(self.out, "1.4.0", name), encoding="utf-8") as f:
            return f.read()

    def test_without_gateway_translation_is_pending(self):
        self.assertEqual(self.run_main({}), 0)
        notes = json.loads(self.read("notes.json"))
        ids = [e["id"] for e in notes["entries"]]
        self.assertEqual(ids, ["status", "ccc3333"])   # the commit the fragment covers and the [no-notes] one are left out
        self.assertEqual(notes["entries"][0]["translations"]["fr"], {"text": "Une page d'état.", "status": "reviewed"})
        self.assertEqual(notes["entries"][0]["translations"]["ar"]["status"], "pending")
        self.assertIn("Traduction en attente", self.read("fr.md"))
        self.assertIn("Une page d'état.", self.read("fr.md"))
        self.assertIn("الترجمة معلّقة", self.read("ar.md"))
        self.assertIn("## Added", self.read("en.md"))
        self.assertIn("M22-D: support tickets", self.read("en.md"))

    def test_with_gateway_translations_are_marked_machine_assisted(self):
        sent = []

        def opener(req):
            body = json.loads(req.data)
            sent.append((req.full_url, body, req.headers.get("Authorization")))
            return json.dumps({"text": f"[{body['target_language']}] {body['text']}"}).encode()
        env = {"THYRON_RELEASE_NOTES_AI_URL": "https://ai.example.test/translate", "THYRON_RELEASE_NOTES_AI_TOKEN": "token-for-test"}
        self.assertEqual(self.run_main(env, opener), 0)
        notes = json.loads(self.read("notes.json"))
        self.assertEqual(notes["entries"][0]["translations"]["ar"], {"text": "[ar] A status page.", "status": "machine_assisted_awaiting_review"})
        self.assertEqual(notes["entries"][0]["translations"]["fr"]["status"], "reviewed")   # a reviewed text is never re-translated
        self.assertEqual(len(sent), 3)
        self.assertTrue(all(b["task"] == "translation" and a == "Bearer token-for-test" for _, b, a in sent))
        self.assertIn("Traduction assistée par machine", self.read("fr.md"))
        self.assertNotIn("token-for-test", self.read("notes.json"))

    def test_a_failing_gateway_leaves_translation_pending(self):
        def opener(req):
            raise OSError("down")
        env = {"THYRON_RELEASE_NOTES_AI_URL": "https://ai.example.test/translate"}
        self.assertEqual(self.run_main(env, opener), 0)
        self.assertEqual(json.loads(self.read("notes.json"))["entries"][1]["translations"]["fr"]["status"], "pending")

    def test_invalid_fragments(self):
        write(self.frag, "bad.md", "---\nsection: wishes\n---\nText\n")
        self.assertEqual(self.run_main({}), 1)
        os.unlink(os.path.join(self.frag, "bad.md"))
        write(self.frag, "unreviewed.md", "---\nsection: fixed\n---\nText\nar:\nنص\n")
        self.assertEqual(self.run_main({}), 1)
        os.unlink(os.path.join(self.frag, "unreviewed.md"))
        self.assertEqual(self.run_main({"THYRON_RELEASE_NOTES_AI_URL": "http://insecure.test"}), 1)

    def test_usage_and_the_repository_fragments(self):
        self.assertEqual(self.run_main({}, None, "--check"), 0)
        with redirect_stderr(io.StringIO()):
            self.assertEqual(g.main(["generate.py", "--version", "latest", "--from", "x"], env={}), 2)
        for f in g.fragments(os.path.join(g.ROOT, "changelog.d")):
            self.assertIn(f["section"], g.SECTIONS)


if __name__ == "__main__":
    unittest.main()
