#!/usr/bin/env python3
"""Tests for the monitoring checks and the YAML subset reader.

    python3 -I infra/monitoring/test_check_monitoring.py
"""
import glob
import os
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
import check_monitoring as cm  # noqa: E402
import yaml_subset  # noqa: E402

MONITORING_FILES = sorted(glob.glob(os.path.join(HERE, "rules", "*.yaml"))) + [
    os.path.join(HERE, "slos", "slos.yaml"), os.path.join(HERE, "alertmanager", "alertmanager.yaml")]


def read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def write(path, text):
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


class YamlSubsetTest(unittest.TestCase):
    def test_reads_mappings_sequences_and_scalars(self):
        doc = yaml_subset.loads(
            "a: 1\nb: 'x: y'\nc: \"q\\\"\"\nd: [p, 'q', 3]\ne:\n  - k: v\n    n: true\n  - plain\nf: |\n  line 1\n  line 2\ng: {}\nh: []\n"
            "i:\n- one\n- two\n")
        self.assertEqual(doc, {"a": 1, "b": "x: y", "c": 'q"', "d": ["p", "q", 3], "e": [{"k": "v", "n": True}, "plain"],
                               "f": "line 1\nline 2\n", "g": {}, "h": [], "i": ["one", "two"]})

    def test_comments_and_literal_blocks(self):
        doc = yaml_subset.loads("# head\nx: a # trailing\ny: |-\n  keep # this\n\n  and this\nz: 2\n")
        self.assertEqual(doc, {"x": "a", "y": "keep # this\n\nand this", "z": 2})

    def test_refuses_ambiguous_and_unsupported_constructs(self):
        for text in ("a: yes\n", "a: &x 1\n", "a: *x\n", "a: !!str 1\n", "a: {b: 1}\n", "a: >\n  folded\n",
                     "a: 1\na: 2\n", "a:\n\t- x\n", "a: b: c\n", "a: one two: three\n",
                     "---\na: 1\n---\nb: 2\n", "a: [[1]]\n"):
            with self.assertRaises(yaml_subset.YamlError, msg=text):
                yaml_subset.loads(text)

    def test_monitoring_files_read_the_same_as_pyyaml(self):
        """When PyYAML is installed (as in CI), it reads every file to the same value."""
        try:
            import yaml  # noqa: F401
        except ImportError:
            self.skipTest("PyYAML not installed; the subset reader alone is used")
        import yaml
        for path in MONITORING_FILES:
            self.assertEqual(yaml.safe_load(read(path)), yaml_subset.loads(read(path)), path)


class PromqlHelpersTest(unittest.TestCase):
    def test_metric_names(self):
        expr = ('sum by (deployment_id) (rate(http_server_request_duration_seconds_count{code=~"5..", x="a b"}[5m] offset 1h))'
                ' / on (deployment_id) group_left () slo:api:ratio > 1e3 and up{job="x"} unless vector(1)')
        self.assertEqual(cm.metric_names(expr), {"http_server_request_duration_seconds_count", "slo:api:ratio", "up"})

    def test_aggregation_labels(self):
        self.assertEqual(cm.aggregation_label_sets("max by (a, b) (x) + sum by(c)(y)"), [["a", "b"], ["c"]])

    def test_balanced(self):
        self.assertTrue(cm.balanced('sum(rate(x{a="(" }[5m]))'))
        self.assertFalse(cm.balanced("sum(rate(x[5m])"))


class CheckTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="thyron-monitoring-test-")
        shutil.copytree(HERE, os.path.join(self.root, "infra", "monitoring"),
                        ignore=shutil.ignore_patterns("__pycache__"))
        shutil.copytree(os.path.join(REPO, "docs", "runbooks"), os.path.join(self.root, "docs", "runbooks"))
        self.mon = os.path.join(self.root, "infra", "monitoring")

    def tearDown(self):
        shutil.rmtree(self.root, ignore_errors=True)

    def errors(self):
        res, _ = cm.check(self.root)
        return "\n".join(res.errors)

    def edit(self, rel, old, new):
        path = os.path.join(self.root, rel)
        text = read(path)
        self.assertIn(old, text, f"{old!r} not in {rel}")
        write(path, text.replace(old, new, 1))

    def test_repository_passes(self):
        res, summary = cm.check(REPO)
        self.assertEqual(res.errors, [])
        self.assertGreaterEqual(summary["alerts"], 30)

    def test_copy_passes(self):
        self.assertEqual(self.errors(), "")

    def test_every_spec_alert_is_covered(self):
        self.edit("infra/monitoring/rules/platform.yaml", "alert_id: ALR-14", "alert_id: THY-MON-99")
        self.assertIn("M7 specification 23 ALR-14 has no alert", self.errors())

    def test_missing_runbook(self):
        os.remove(os.path.join(self.root, "docs", "runbooks", "backup-failed.md"))
        self.assertIn("runbook docs/runbooks/backup-failed.md does not exist", self.errors())

    def test_runbook_missing_a_section(self):
        self.edit("docs/runbooks/backup-failed.md", "## Escalation", "## Who to call")
        self.assertIn("missing section '## Escalation'", self.errors())

    def test_orphan_runbook(self):
        write(os.path.join(self.root, "docs", "runbooks", "nothing-links-here.md"), "# x\n")
        self.assertIn("no alert links to this runbook", self.errors())

    def test_dashboard_names_unlisted_metric(self):
        self.edit("infra/monitoring/dashboards/speed.json", "thyron_read_replica_lag_seconds", "thyron_invented_lag_seconds")
        self.assertIn("M10 dashboards/speed.json: metric thyron_invented_lag_seconds is not listed in METRICS.md", self.errors())

    def test_unlisted_metric(self):
        self.edit("infra/monitoring/rules/integrity.yaml", "thyron_log_secret_pattern_matches_total", "thyron_invented_metric_total")
        self.assertIn("metric thyron_invented_metric_total is not listed in METRICS.md", self.errors())

    def test_undefined_recording_rule(self):
        self.edit("infra/monitoring/rules/api.yaml", "slo:api_latency:p95_seconds > on", "slo:api_latency:p90_seconds > on")
        self.assertIn("reads recording rule slo:api_latency:p90_seconds, which no rule defines", self.errors())

    def test_aggregation_must_keep_deployment(self):
        self.edit("infra/monitoring/rules/integrity.yaml",
                  "sum by (deployment_id, region, service) (increase(thyron_log_secret_pattern_matches_total",
                  "sum by (region, service) (increase(thyron_log_secret_pattern_matches_total")
        self.assertIn("drops deployment_id", self.errors())

    def test_aggregation_must_keep_national_environment(self):
        self.edit("infra/monitoring/rules/integrity.yaml",
                  "sum by (deployment_id, region, national_environment) (increase(thyron_intelligence_authorisation_threshold_exceeded_total",
                  "sum by (deployment_id, region) (increase(thyron_intelligence_authorisation_threshold_exceeded_total")
        self.assertIn("drops national_environment", self.errors())

    def test_sev2_must_page(self):
        self.edit("infra/monitoring/rules/data-protection.yaml",
                  "severity: sev2\n          page: \"true\"\n          team: platform-on-call\n          alert_id: ALR-13",
                  "severity: sev2\n          page: \"false\"\n          team: platform-on-call\n          alert_id: ALR-13")
        self.assertIn("SEV1 and SEV2 alerts page the on-call", self.errors())

    def test_unquoted_label_value(self):
        self.edit("infra/monitoring/rules/data-protection.yaml", 'page: "true"', "page: true")
        self.assertIn("must be a string (quote it)", self.errors())

    def test_team_without_route(self):
        self.edit("infra/monitoring/rules/platform.yaml", "team: platform-team", "team: nobody")
        self.assertIn("team nobody is used by alerts but has no route", self.errors())

    def test_inline_secret_refused(self):
        self.edit("infra/monitoring/alertmanager/alertmanager.yaml",
                  "url_file: /etc/alertmanager/secrets/platform-team-ticket-webhook-url", "url: https://hooks.invalid/abc")
        self.assertIn("holds a value inline; use url_file", self.errors())

    def test_grouping_per_country(self):
        self.edit("infra/monitoring/alertmanager/alertmanager.yaml",
                  "group_by: [alertname, deployment_id, national_environment]", "group_by: [alertname]")
        errs = self.errors()
        self.assertIn("must group by deployment_id", errs)
        self.assertIn("must group by national_environment", errs)

    def test_slo_names_missing_alert(self):
        self.edit("infra/monitoring/slos/slos.yaml", "alerts: [ThyronDataExportOverdue]", "alerts: [ThyronNoSuchAlert]")
        self.assertIn("alert ThyronNoSuchAlert is not defined", self.errors())

    def test_bad_yaml_is_reported(self):
        self.edit("infra/monitoring/rules/commercial.yaml", "interval: 5m", "interval: 5m\n    interval: 6m")
        self.assertIn("M1", self.errors())

    def test_bad_range(self):
        self.edit("infra/monitoring/rules/queues.yaml", "[5m]", "[5 minutes]")
        self.assertIn("bad range", self.errors())


if __name__ == "__main__":
    unittest.main(verbosity=1)
