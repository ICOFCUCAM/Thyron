#!/usr/bin/env python3
"""Tests for the chaos experiments (kubectl simulated; nothing touches a cluster).

Run: python3 -I infra/tools/test_chaos.py
"""
import io
import json
import os
import random
import sys
import unittest
from contextlib import redirect_stderr, redirect_stdout

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import chaos  # noqa: E402


class Proc:
    def __init__(self, out="", code=0, err=""):
        self.stdout, self.returncode, self.stderr = out, code, err


class Cluster:
    """A staging cluster: three API pods over three nodes in two zones. A lost pod is back after `recover_after` polls."""

    def __init__(self, context="staging", recover_after=2, healthy=True, never_recovers=False):
        self.context, self.calls, self.polls = context, [], 0
        self.recover_after, self.healthy, self.never_recovers, self.disturbed = recover_after, healthy, never_recovers, False

    def __call__(self, args, capture_output=True, text=True, input=None, env=None):
        self.calls.append(args)
        if args[0] == "psql":
            return Proc("")
        if args[0] != "kubectl":
            return Proc("failed over")
        a = [x for x in args[1:] if x not in ("-n", "thyron")]
        if a[:2] == ["config", "current-context"]:
            return Proc(self.context + "\n")
        if a[:2] == ["get", "deployments"]:
            if self.disturbed:
                self.polls += 1
            ready = 3 if self.healthy and (not self.disturbed or (self.polls >= self.recover_after and not self.never_recovers)) else 2
            return Proc(json.dumps({"items": [{"metadata": {"name": "core-api"}, "spec": {"replicas": 3},
                                               "status": {"readyReplicas": ready, "updatedReplicas": 3}}]}))
        if a[:2] == ["get", "pods"]:
            return Proc(json.dumps({"items": [{"metadata": {"name": f"core-api-x-{i}"}, "spec": {"nodeName": f"n{i}"}} for i in range(3)]}))
        if a[:2] == ["get", "nodes"]:
            return Proc(json.dumps({"items": [{"metadata": {"name": "n0", "labels": {chaos.ZONE: "z1"}}},
                                              {"metadata": {"name": "n1", "labels": {chaos.ZONE: "z2"}}},
                                              {"metadata": {"name": "n2", "labels": {chaos.ZONE: "z2"}}}]}))
        if a[0] in ("delete", "drain"):
            self.disturbed = True
        return Proc("")

    def did(self, verb):
        return [c for c in self.calls if c[0] == "kubectl" and verb in c]


class Clock:
    def __init__(self):
        self.t = 1_800_000_000.0

    def __call__(self):
        return self.t

    def sleep(self, s):
        self.t += s


def run(cluster, *args, env=None, opener=lambda u: 200):
    clock = Clock()
    out, err = io.StringIO(), io.StringIO()
    with redirect_stdout(out), redirect_stderr(err):
        code = chaos.main(["chaos.py", *args], run=cluster, opener=opener, clock=clock, sleep=clock.sleep, env=env or {}, rng=random.Random(4))
    return code, out.getvalue(), err.getvalue()


STAGING = ["--environment", "staging", "--expect-context", "staging", "--probe-url", "https://api.staging.test/health/ready"]


class GuardRails(unittest.TestCase):
    def test_production_needs_two_explicit_switches(self):
        c = Cluster()
        self.assertEqual(run(c, "pod_loss", "--environment", "production", "--expect-context", "staging")[0], 2)
        self.assertEqual(run(c, "pod_loss", "--environment", "production", "--expect-context", "staging", "--allow-production")[0], 2)
        self.assertEqual(c.calls, [])   # nothing was even asked of the cluster
        code, _, _ = run(Cluster(context="prod"), "pod_loss", "--environment", "production", "--expect-context", "prod", "--allow-production",
                         env={"THYRON_CHAOS_ALLOW_PRODUCTION": "true"})
        self.assertEqual(code, 0)

    def test_database_failover_never_in_production(self):
        c = Cluster(context="prod")
        code, _, err = run(c, "database_failover", "--environment", "production", "--expect-context", "prod", "--allow-production",
                           env={"THYRON_CHAOS_ALLOW_PRODUCTION": "true", "THYRON_CHAOS_DB_FAILOVER_COMMAND": '["fail-over"]'})
        self.assertEqual(code, 2)
        self.assertIn("staging only", err)
        self.assertEqual(c.calls, [])

    def test_wrong_context_does_nothing(self):
        c = Cluster(context="production-cluster")
        code, _, err = run(c, "pod_loss", *STAGING)
        self.assertEqual(code, 2)
        self.assertIn("context", err)
        self.assertEqual(c.did("delete"), [])

    def test_no_experiment_without_steady_state(self):
        c = Cluster(healthy=False)
        self.assertEqual(run(c, "pod_loss", *STAGING)[0], 3)
        self.assertEqual(c.did("delete"), [])
        self.assertEqual(run(Cluster(), "pod_loss", *STAGING, opener=lambda u: 503)[0], 3)

    def test_dry_run_changes_nothing(self):
        c = Cluster()
        code, out, _ = run(c, "node_loss", *STAGING, "--dry-run")
        self.assertEqual(code, 0)
        self.assertIn("dry run: kubectl cordon", out)
        self.assertEqual(c.did("cordon") + c.did("drain"), [])


class Experiments(unittest.TestCase):
    def test_pod_loss_recovers(self):
        c = Cluster()
        code, out, _ = run(c, "pod_loss", *STAGING)
        self.assertEqual(code, 0, out)
        self.assertEqual(len(c.did("delete")), 1)
        self.assertIn("passed", out)

    def test_not_recovering_fails(self):
        self.assertEqual(run(Cluster(never_recovers=True), "pod_loss", *STAGING, "--recovery-seconds", "20")[0], 1)

    def test_probe_failures_fail(self):
        n = {"i": 0}

        def flaky(url):
            n["i"] += 1
            return 200 if n["i"] == 1 else 503
        self.assertEqual(run(Cluster(recover_after=3), "pod_loss", *STAGING, opener=flaky)[0], 1)

    def test_node_loss_uncordons_afterwards(self):
        c = Cluster()
        self.assertEqual(run(c, "node_loss", *STAGING)[0], 0)
        self.assertEqual(len(c.did("cordon")), 1)
        self.assertEqual(len(c.did("uncordon")), 1)

    def test_zone_loss_drains_a_whole_zone_and_restores_it(self):
        c = Cluster()
        code, out, _ = run(c, "zone_loss", *STAGING, "--zone", "z2")
        self.assertEqual(code, 0, out)
        self.assertEqual(sorted(x[-1] for x in c.did("uncordon")), ["n1", "n2"])
        self.assertIn("drained zone z2 (2 node(s))", out)

    def test_database_failover_runs_the_configured_command(self):
        c = Cluster()
        self.assertEqual(run(c, "database_failover", *STAGING)[0], 2)   # not configured
        c = Cluster()
        code, out, _ = run(c, "database_failover", *STAGING, env={"THYRON_CHAOS_DB_FAILOVER_COMMAND": '["provider-cli", "failover", "--cluster", "staging"]'})
        self.assertIn(["provider-cli", "failover", "--cluster", "staging"], c.calls)

    def test_records_the_run(self):
        c = Cluster()
        run(c, "pod_loss", *STAGING, env={"THYRON_RELIABILITY_DATABASE_URL": "postgres://r@db/thyron"})
        psql = [x for x in c.calls if x[0] == "psql"]
        self.assertEqual(len(psql), 1)
        self.assertIn("kind=chaos", psql[0])
        self.assertIn("check=pod_loss", psql[0])
        self.assertIn("result=passed", psql[0])
        self.assertFalse(any("postgres://" in a for a in psql[0]))   # the URL is never on psql's command line


if __name__ == "__main__":
    unittest.main()
