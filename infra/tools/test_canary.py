#!/usr/bin/env python3
"""Tests for the canary release (kubectl and Prometheus simulated).

Run: python3 -I infra/tools/test_canary.py
"""
import io
import json
import os
import sys
import unittest
from contextlib import redirect_stderr, redirect_stdout

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import canary  # noqa: E402

STABLE = {"apiVersion": "apps/v1", "kind": "Deployment",
          "metadata": {"name": "core-api", "namespace": "thyron", "uid": "u", "resourceVersion": "9", "labels": {"app.kubernetes.io/name": "core-api"},
                       "annotations": {"deployment.kubernetes.io/revision": "4"}},
          "spec": {"replicas": 3, "selector": {"matchLabels": {"app.kubernetes.io/name": "core-api"}},
                   "strategy": {"type": "RollingUpdate", "rollingUpdate": {"maxUnavailable": 0, "maxSurge": 1}},
                   "template": {"metadata": {"labels": {"app.kubernetes.io/name": "core-api"}},
                                "spec": {"containers": [{"name": "core-api", "image": "reg/core-api:1.0.0"}]}}},
          "status": {"readyReplicas": 3}}


class Proc:
    def __init__(self, out="", code=0, err=""):
        self.stdout, self.returncode, self.stderr = out, code, err


class Cluster:
    """kubectl, simulated: records every call; the canary's pods are healthy unless told otherwise."""

    def __init__(self, restarts=0, ready_fails=False):
        self.calls, self.restarts, self.ready_fails, self.applied = [], restarts, ready_fails, None

    def __call__(self, args, input=None, capture_output=True, text=True, env=None):
        if args[0] == "psql":
            self.calls.append(["psql"])
            return Proc("")
        a = args[3:]
        self.calls.append(a)
        if a[:2] == ["get", "deployment"]:
            return Proc(json.dumps(STABLE))
        if a[:2] == ["apply", "-f"]:
            self.applied = json.loads(input)
            return Proc("applied")
        if a[:2] == ["rollout", "status"] and "canary" in a[2] and self.ready_fails:
            return Proc("", 1, "deadline exceeded")
        if a[:2] == ["get", "pods"]:
            return Proc(json.dumps({"items": [{"metadata": {"name": "core-api-canary-abc-1"},
                                               "status": {"containerStatuses": [{"ready": True, "restartCount": self.restarts}]}}]}))
        return Proc("")


def prometheus(canary_ratio, stable_ratio=0.0, volume=500.0, after_promotion=None):
    state = {"promoted": False}

    def opener(url):
        q = url.split("query=", 1)[1]
        import urllib.parse
        q = urllib.parse.unquote_plus(q)
        if "increase(" in q:
            v = volume
        elif "core-api-canary" in q:
            v = canary_ratio
        elif "core-api-[a-z0-9]+" in q:
            v = stable_ratio
        else:
            v = after_promotion if after_promotion is not None else canary_ratio
        res = [] if v is None else [{"value": [0, str(v)]}]
        return json.dumps({"status": "success", "data": {"result": res}}).encode()
    return opener


class Clock:
    def __init__(self):
        self.t = 1_800_000_000.0

    def __call__(self):
        return self.t

    def sleep(self, s):
        self.t += s


def run(cluster, opener, *extra, env=None):
    clock = Clock()
    out, err = io.StringIO(), io.StringIO()
    with redirect_stdout(out), redirect_stderr(err):
        code = canary.main(["canary.py", "--image", "reg/core-api:1.1.0", "--prometheus", "http://prom:9090", "--environment", "staging",
                            "--analysis-minutes", "3", "--watch-minutes", "2", *extra], run=cluster, opener=opener, clock=clock, sleep=clock.sleep,
                           env=env if env is not None else {})
    return code, out.getvalue(), err.getvalue()


class Manifest(unittest.TestCase):
    def test_canary_clone(self):
        d = canary.canary_manifest(STABLE, "reg/core-api:1.1.0", 1, "core-api")
        self.assertEqual(d["metadata"]["name"], "core-api-canary")
        self.assertEqual(d["spec"]["replicas"], 1)
        self.assertEqual(d["spec"]["selector"]["matchLabels"], {"app.kubernetes.io/name": "core-api", "thyron.io/track": "canary"})
        self.assertEqual(d["spec"]["template"]["metadata"]["labels"]["thyron.io/track"], "canary")
        self.assertEqual(d["spec"]["template"]["spec"]["containers"][0]["image"], "reg/core-api:1.1.0")
        self.assertEqual(d["spec"]["strategy"]["rollingUpdate"]["maxUnavailable"], 0)
        for k in ("uid", "resourceVersion"):
            self.assertNotIn(k, d["metadata"])
        self.assertNotIn("status", d)
        self.assertEqual(STABLE["spec"]["template"]["spec"]["containers"][0]["image"], "reg/core-api:1.0.0")   # the stable one is untouched
        with self.assertRaises(canary.CanaryError):
            canary.canary_manifest(STABLE, "x:1", 1, "nope")


class Release(unittest.TestCase):
    def test_promotes_a_healthy_canary(self):
        c = Cluster()
        code, out, _ = run(c, prometheus(0.0002))
        self.assertEqual(code, 0, out)
        self.assertIn(["set", "image", "deployment/core-api", "core-api=reg/core-api:1.1.0"], c.calls)
        self.assertIn(["delete", "deployment", "core-api-canary", "--ignore-not-found", "--wait=false"], c.calls)
        self.assertNotIn(["rollout", "undo", "deployment/core-api"], c.calls)

    def test_rolls_back_on_burn(self):
        c = Cluster()
        code, _, err = run(c, prometheus(0.05))
        self.assertEqual(code, 1)
        self.assertIn("burn", err)
        self.assertFalse(any(x[:2] == ["set", "image"] for x in c.calls))
        self.assertIn(["delete", "deployment", "core-api-canary", "--ignore-not-found", "--wait=false"], c.calls)

    def test_rolls_back_when_worse_than_stable(self):
        code, _, err = run(Cluster(), prometheus(0.0009, stable_ratio=0.0), "--max-excess", "0.0005", "--max-burn", "100")
        self.assertEqual(code, 1)
        self.assertIn("stable pods", err)

    def test_restart_or_not_ready_fails(self):
        self.assertEqual(run(Cluster(restarts=1), prometheus(0.0))[0], 1)
        c = Cluster(ready_fails=True)
        code, _, err = run(c, prometheus(0.0))
        self.assertEqual(code, 1)
        self.assertIn("did not become ready", err)

    def test_no_traffic_aborts(self):
        code, _, err = run(Cluster(), prometheus(None, volume=0))
        self.assertEqual(code, 3)
        self.assertIn("not enough traffic", err)

    def test_undo_after_promotion_burn(self):
        c = Cluster()
        code, _, err = run(c, prometheus(0.0001, after_promotion=0.2))
        self.assertEqual(code, 1)
        self.assertIn(["rollout", "undo", "deployment/core-api"], c.calls)

    def test_records_runs_when_configured(self):
        c = Cluster()
        code, out, _ = run(c, prometheus(0.0001), env={"THYRON_RELIABILITY_DATABASE_URL": "postgres://r@db/thyron"})
        self.assertEqual(code, 0)
        self.assertEqual(sum(1 for x in c.calls if x == ["psql"]), 2)   # the analysis and the post-promotion watch
        _, out, _ = run(Cluster(), prometheus(0.0001))
        self.assertIn('"recorded": false', out)

    def test_bad_arguments(self):
        self.assertEqual(run(Cluster(), prometheus(0.0), "--objective", "2")[0], 2)


if __name__ == "__main__":
    unittest.main()
