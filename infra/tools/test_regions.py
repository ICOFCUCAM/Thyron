#!/usr/bin/env python3
"""Tests for the control-plane region configuration.

Run: python3 -I infra/tools/test_regions.py
"""
import io
import os
import sys
import unittest
from contextlib import redirect_stderr, redirect_stdout

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import regions  # noqa: E402

A = {"name": "region-a", "enabled": True, "writer": True}
B = {"name": "region-b", "enabled": False, "writer": False}
OVERLAYS = {"control-plane-region-a": ("region-a", ["region-a", "region-b"]), "control-plane-region-b": ("region-b", ["region-a", "region-b"])}
ROUTING = {"control_plane_regions": ["region-a", "region-b"], "staff": {"origins": {"region-a": {}, "region-b": {}}}}


class Configuration(unittest.TestCase):
    def test_repository_is_consistent_and_second_region_off(self):
        out = io.StringIO()
        with redirect_stdout(out):
            self.assertEqual(regions.main(["regions.py", "check"]), 0)
        conf = regions.load()
        self.assertEqual([r["name"] for r in conf if r["enabled"]], ["region-a"])
        self.assertIn("enabled region-a", out.getvalue())

    def test_rules(self):
        self.assertEqual(regions.problems([A, B], OVERLAYS, ROUTING), [])
        self.assertIn("exactly one region holds the writer, found 2", regions.problems([A, dict(B, writer=True)]))
        self.assertIn("the writer's region region-a is not enabled", regions.problems([dict(A, enabled=False), B]))
        self.assertIn("no region is enabled", regions.problems([dict(A, enabled=False, writer=False), B]))
        self.assertTrue(any("CONTROL_PLANE_REGIONS" in p for p in regions.problems([A], OVERLAYS, None)))
        self.assertTrue(any("no staff origin" in p for p in regions.problems([A, B, {"name": "region-c", "enabled": False, "writer": False}], None, ROUTING)))
        self.assertTrue(any("true or false" in p for p in regions.problems([dict(A, enabled="yes"), B])))

    def test_lists_enabled_regions_and_overlays(self):
        out = io.StringIO()
        with redirect_stdout(out):
            self.assertEqual(regions.main(["regions.py", "enabled"]), 0)
            self.assertEqual(regions.main(["regions.py", "overlays"]), 0)
        self.assertEqual(out.getvalue().split(), ["region-a", "infra/k8s/overlays/control-plane-region-a"])

    def test_failover_never_targets_a_disabled_region(self):
        calls = []
        err = io.StringIO()
        with redirect_stderr(err):
            self.assertEqual(regions.main(["regions.py", "failover", "--to", "region-b"], run=lambda a: calls.append(a)), 1)
        self.assertEqual(calls, [])
        self.assertIn("not an enabled", err.getvalue())

    def test_usage(self):
        with redirect_stderr(io.StringIO()):
            self.assertEqual(regions.main(["regions.py"]), 2)
            self.assertEqual(regions.main(["regions.py", "failover"]), 2)


if __name__ == "__main__":
    unittest.main()
