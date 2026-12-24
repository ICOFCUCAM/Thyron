#!/usr/bin/env python3
"""Tests of tests/rehearsal/personas.py's pure parts (no Keycloak):
python3 -I tests/rehearsal/test/test_personas.py"""
import importlib.util
import io
import json
import os
import stat
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("personas", HERE.parent / "personas.py")
personas = importlib.util.module_from_spec(spec)
spec.loader.exec_module(personas)


class Personas(unittest.TestCase):
    def test_passwords_are_random_and_mixed(self):
        seen = {personas.generate_password() for _ in range(50)}
        self.assertEqual(len(seen), 50)
        for p in seen:
            self.assertEqual(len(p), 24)
            self.assertTrue(any(c.islower() for c in p) and any(c.isupper() for c in p) and any(c.isdigit() for c in p))

    def test_representation_keeps_the_subject_and_no_credential(self):
        data = personas.load_personas()
        p = data["customers"][0]
        rep = personas.representation(p, "thyron")
        self.assertEqual(rep["id"], p["subject"])
        self.assertEqual(rep["username"], p["username"])
        self.assertTrue(rep["email"].endswith("@rehearsal.test"))
        self.assertNotIn("credentials", rep)
        staff = personas.representation(data["staff"][0], "thyron-staff")
        self.assertNotIn("attributes", staff)

    def test_the_credentials_file_stays_outside_the_repository_and_private(self):
        self.assertTrue(personas.inside_repository(personas.REPO / "x.json"))
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "creds.json"
            self.assertFalse(personas.inside_repository(f))
            store = personas.read_store(f)
            store["realms"]["thyron"]["xt-owner"] = {"password": "p" * 24}
            personas.write_store(f, store)
            self.assertEqual(stat.S_IMODE(os.stat(f).st_mode), 0o600)
            self.assertEqual(personas.read_store(f)["realms"]["thyron"]["xt-owner"]["password"], "p" * 24)
            f.write_text(json.dumps({"format": "other"}))
            with self.assertRaises(SystemExit):
                personas.read_store(f)

    def test_a_dry_run_prints_no_password_and_writes_nothing(self):
        with tempfile.TemporaryDirectory() as d:
            out = Path(d) / "creds.json"
            buf = io.StringIO()
            with redirect_stdout(buf):
                self.assertEqual(personas.main(["--out", str(out), "--dry-run"]), 0)
            self.assertFalse(out.exists())
            text = buf.getvalue()
            self.assertIn("xt-owner", text)
            self.assertNotRegex(text, r"[A-Za-z0-9!@#%._-]{24}")

    def test_refuses_an_output_inside_the_repository(self):
        with self.assertRaises(SystemExit), redirect_stdout(io.StringIO()):
            import contextlib
            with contextlib.redirect_stderr(io.StringIO()):
                personas.main(["--out", str(personas.REPO / "creds.json"), "--dry-run"])


if __name__ == "__main__":
    sys.exit(unittest.main())
