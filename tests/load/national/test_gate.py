#!/usr/bin/env python3
"""Tests of the national-scale load test gate: python3 -I tests/load/national/test_gate.py"""
import copy
import json
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import gate  # noqa: E402

PROFILE = json.load(open(os.path.join(HERE, "profiles", "local-reduced.json"), encoding="utf-8"))
TEMPLATE = open(os.path.join(HERE, "REPORT-TEMPLATE.md"), encoding="utf-8").read()
SCENARIOS = ["sign_in", "dashboards", "search", "live", "co_editing", "publishing"]


def result(**over):
    metrics = {
        "http_req_failed": {"values": {"rate": 0.0}, "thresholds": {"rate<0.001": {"ok": True}}},
        "checks": {"values": {"rate": 1.0}, "thresholds": {"rate>0.999": {"ok": True}}},
        "http_reqs": {"values": {"count": 5000}},
        "http_req_duration{class:search}": {"values": {}, "thresholds": {"p(95)<800": {"ok": True}}},
        **{f"iterations{{scenario:{s}}}": {"values": {"count": 10}, "thresholds": {"count>0": {"ok": True}}} for s in SCENARIOS},
    }
    r = {"kind": "thyron-national-load-result", "national_environment": PROFILE["national_environment"], "scale": 1,
         "steady_minutes": PROFILE["run"]["steady_minutes"], "co_editing": True, "metrics": metrics}
    r.update(over)
    return r


def filled():
    return gate.PLACEHOLDER.sub("value", TEMPLATE)


def failed(findings):
    return {gid for gid, ok, _ in findings if not ok}


class Gate(unittest.TestCase):
    def test_a_complete_full_scale_run_passes(self):
        self.assertEqual(failed(gate.evaluate(PROFILE, result(), filled())), set())

    def test_the_template_profile_is_refused(self):
        tpl = json.load(open(os.path.join(HERE, "profiles", "TEMPLATE.json"), encoding="utf-8"))
        self.assertIn("G1", failed(gate.evaluate(tpl, result(national_environment=None), filled())))

    def test_another_environment_is_refused(self):
        self.assertIn("G1", failed(gate.evaluate(PROFILE, result(national_environment="XM"), filled())))

    def test_a_reduced_run_never_passes(self):
        self.assertIn("G2", failed(gate.evaluate(PROFILE, result(scale=0.1), filled())))
        self.assertIn("G2", failed(gate.evaluate(PROFILE, result(), filled(), rehearsal=True)))

    def test_too_short(self):
        self.assertIn("G3", failed(gate.evaluate(PROFILE, result(steady_minutes=1), filled())))

    def test_a_failed_threshold(self):
        r = result()
        r["metrics"]["http_req_duration{class:search}"]["thresholds"]["p(95)<800"]["ok"] = False
        f = gate.evaluate(PROFILE, r, filled())
        self.assertEqual(failed(f), {"G4"})
        self.assertIn("http_req_duration{class:search} p(95)<800", dict((i, m) for i, _, m in f)["G4"])

    def test_errors_over_the_budget(self):
        r = result()
        r["metrics"]["http_req_failed"]["values"]["rate"] = 0.01
        self.assertIn("G5", failed(gate.evaluate(PROFILE, r, filled())))

    def test_a_scenario_that_did_not_run(self):
        r = result(co_editing=False)
        self.assertIn("G6", failed(gate.evaluate(PROFILE, r, filled())))
        r = result()
        del r["metrics"]["iterations{scenario:live}"]
        self.assertIn("G6", failed(gate.evaluate(PROFILE, r, filled())))

    def test_the_report_must_be_filled_in(self):
        self.assertIn("G7", failed(gate.evaluate(PROFILE, result(), TEMPLATE)))
        self.assertIn("G7", failed(gate.evaluate(PROFILE, result(), "")))

    def test_command_line(self):
        import tempfile
        d = tempfile.mkdtemp()
        paths = {}
        for name, content in (("p.json", json.dumps(PROFILE)), ("r.json", json.dumps(result())), ("report.md", filled())):
            paths[name] = os.path.join(d, name)
            open(paths[name], "w", encoding="utf-8").write(content)
        out = os.path.join(d, "gate.json")
        self.assertEqual(gate.main(["--profile", paths["p.json"], "--result", paths["r.json"], "--report", paths["report.md"], "--out", out]), 0)
        self.assertTrue(json.load(open(out))["passed"])
        self.assertEqual(gate.main(["--profile", paths["p.json"], "--result", paths["r.json"], "--report", paths["report.md"], "--rehearsal"]), 1)
        self.assertEqual(gate.main(["--profile", os.path.join(d, "missing.json"), "--result", paths["r.json"], "--report", paths["report.md"]]), 2)


if __name__ == "__main__":
    unittest.main()
