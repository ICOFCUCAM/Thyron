#!/usr/bin/env python3
"""Chaos experiments: pod, node and zone loss, and a database primary failover (M22, specification 23).

  python3 -I infra/tools/chaos.py EXPERIMENT --environment ENV --expect-context CONTEXT [options]
  EXPERIMENT: pod_loss | node_loss | zone_loss | database_failover

Each experiment checks the steady state first (every THYRON Deployment
fully ready; the API's /health/ready answering), injects one fault, then
measures how long until the steady state returns and how many probes of the
API failed meanwhile. It passes when the steady state returns within
--recovery-seconds and at most --max-probe-failures probes failed.

  pod_loss           deletes one core-api pod (chosen at random)
  node_loss          cordons and drains the node of one core-api pod; the node is uncordoned at the end, whatever happens
  zone_loss          cordons and drains every node of one zone (topology.kubernetes.io/zone) holding THYRON pods; uncordoned at the end
  database_failover  runs the configured failover command (THYRON_CHAOS_DB_FAILOVER_COMMAND: the provider's own, for example a
                     managed database's "fail over" call or the Contabo cluster's switchover, as an argument list in JSON);
                     staging only, never production, whatever the flags

Guard rails:
  * --environment is required. production is refused unless both
    --allow-production is given and THYRON_CHAOS_ALLOW_PRODUCTION=true is set
    in the environment (an explicit decision of the owner, D-45); the
    database failover is refused in production in every case (and the
    database refuses to record one: migration 0066).
  * --expect-context must equal kubectl's current context, so a laptop
    pointed at the wrong cluster does nothing.
  * nothing happens unless the steady state holds first (the run is recorded as aborted).
  * --dry-run prints what would be done.

Every run is recorded (kind chaos; infra/tools/reliability_record.py) when
THYRON_RELIABILITY_DATABASE_URL is set; the worker turns the results into
thyron_chaos_test_last_result and thyron_chaos_test_last_success_timestamp_seconds
(THY-MON-67) and the staff console's Reliability page shows them.

Exit status: 0 passed, 1 failed, 2 refused or usage error, 3 aborted (steady state did not hold).
"""
import argparse
import json
import os
import random
import shlex
import subprocess
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import reliability_record  # noqa: E402

EXPERIMENTS = ("pod_loss", "node_loss", "zone_loss", "database_failover")
ZONE = "topology.kubernetes.io/zone"


class ChaosError(Exception):
    pass


class Kubectl:
    def __init__(self, namespace, run, dry_run=False):
        self.ns, self.run, self.dry_run = namespace, run, dry_run

    def __call__(self, *args, mutate=False, namespaced=True):
        cmd = ["kubectl", *(["-n", self.ns] if namespaced else []), *args]
        if mutate and self.dry_run:
            print("dry run: " + " ".join(shlex.quote(c) for c in cmd))
            return ""
        p = self.run(cmd, capture_output=True, text=True)
        if p.returncode != 0:
            raise ChaosError(f"kubectl {' '.join(args[:2])}: {(p.stderr or '').strip()[:300]}")
        return p.stdout

    def json(self, *args, namespaced=True):
        return json.loads(self(*args, "-o", "json", namespaced=namespaced))


def steady(kubectl):
    """(True, '') when every Deployment has all its replicas ready and updated."""
    for d in kubectl.json("get", "deployments").get("items", []):
        want = (d.get("spec") or {}).get("replicas", 1)
        st = d.get("status") or {}
        if st.get("readyReplicas", 0) < want or st.get("updatedReplicas", 0) < want or st.get("unavailableReplicas", 0):
            return False, f"deployment {d['metadata']['name']} has {st.get('readyReplicas', 0)}/{want} ready"
    return True, ""


def probe(url, opener):
    if not url:
        return True
    try:
        return 200 <= opener(url) < 300
    except Exception:  # noqa: BLE001 - any failure to answer is a failed probe
        return False


def default_opener(url):
    with urllib.request.urlopen(url, timeout=3) as r:
        return r.status


def pods_of(kubectl, app):
    return kubectl.json("get", "pods", "-l", f"app.kubernetes.io/name={app}").get("items", [])


def inject(args, kubectl, run, env, rng):
    """Injects the fault; returns (description, cleanup function)."""
    if args.experiment == "pod_loss":
        pods = pods_of(kubectl, args.app)
        if not pods:
            raise ChaosError(f"no {args.app} pods")
        p = rng.choice(pods)["metadata"]["name"]
        kubectl("delete", "pod", p, "--wait=false", mutate=True)
        return f"deleted pod {p}", lambda: None
    if args.experiment in ("node_loss", "zone_loss"):
        pods = pods_of(kubectl, args.app)
        nodes = sorted({p["spec"].get("nodeName") for p in pods if p["spec"].get("nodeName")})
        if not nodes:
            raise ChaosError(f"no scheduled {args.app} pods")
        if args.experiment == "node_loss":
            chosen = [rng.choice(nodes)]
            what = f"drained node {chosen[0]}"
        else:
            info = kubectl.json("get", "nodes", namespaced=False).get("items", [])
            zone_of = {n["metadata"]["name"]: (n["metadata"].get("labels") or {}).get(ZONE) for n in info}
            zones = sorted({zone_of.get(n) for n in nodes if zone_of.get(n)})
            if len(zones) < 2:
                raise ChaosError(f"{args.app} runs in fewer than two zones: a zone loss would be an outage, not an experiment")
            zone = args.zone or rng.choice(zones)
            chosen = sorted(n for n, z in zone_of.items() if z == zone)
            what = f"drained zone {zone} ({len(chosen)} node(s))"
        done = []

        def cleanup():
            for n in done:
                try:
                    kubectl("uncordon", n, mutate=True, namespaced=False)
                except ChaosError as e:
                    print(f"warning: could not uncordon {n}: {e}", file=sys.stderr)
        try:
            for n in chosen:
                kubectl("cordon", n, mutate=True, namespaced=False)
                done.append(n)
                kubectl("drain", n, "--ignore-daemonsets", "--delete-emptydir-data", "--timeout=300s", "--pod-selector=app.kubernetes.io/part-of=thyron",
                        mutate=True, namespaced=False)
        except ChaosError:
            cleanup()
            raise
        return what, cleanup
    if args.experiment == "database_failover":
        raw = env.get("THYRON_CHAOS_DB_FAILOVER_COMMAND")
        if not raw:
            raise ChaosError("THYRON_CHAOS_DB_FAILOVER_COMMAND is not set: name the provider's failover command as a JSON argument list")
        try:
            cmd = json.loads(raw)
            assert isinstance(cmd, list) and cmd and all(isinstance(c, str) for c in cmd)
        except (ValueError, AssertionError):
            raise ChaosError("THYRON_CHAOS_DB_FAILOVER_COMMAND must be a JSON list of strings") from None
        if args.dry_run:
            print("dry run: " + " ".join(shlex.quote(c) for c in cmd))
        else:
            p = run(cmd, capture_output=True, text=True)
            if p.returncode != 0:
                raise ChaosError(f"failover command failed ({p.returncode}): {(p.stderr or '').strip()[:300]}")
        return f"database primary failover ({os.path.basename(cmd[0])})", lambda: None
    raise ChaosError(f"unknown experiment {args.experiment}")


def main(argv, run=subprocess.run, opener=default_opener, clock=time.time, sleep=time.sleep, env=None, rng=None):
    ap = argparse.ArgumentParser(description="THYRON chaos experiments (staging by default).")
    ap.add_argument("experiment", choices=EXPERIMENTS)
    ap.add_argument("--environment", required=True, choices=reliability_record.ENVIRONMENTS)
    ap.add_argument("--expect-context", required=True, help="kubectl's current context must be this one")
    ap.add_argument("--allow-production", action="store_true")
    ap.add_argument("--namespace", default="thyron")
    ap.add_argument("--app", default="core-api", help="the workload whose pods are lost")
    ap.add_argument("--zone", help="zone_loss: this zone (default: one of the API's zones, at random)")
    ap.add_argument("--probe-url", help="the API's /health/ready as clients reach it")
    ap.add_argument("--recovery-seconds", type=float, default=300)
    ap.add_argument("--max-probe-failures", type=int, default=0)
    ap.add_argument("--poll", type=float, default=2)
    ap.add_argument("--deployment-code")
    ap.add_argument("--release")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args(argv[1:])
    env = os.environ if env is None else env
    rng = rng or random.SystemRandom()

    if a.environment == "production":
        if a.experiment == "database_failover":
            print("refused: the database primary failover is tested in staging only", file=sys.stderr)
            return 2
        if not (a.allow_production and env.get("THYRON_CHAOS_ALLOW_PRODUCTION") == "true"):
            print("refused: production needs --allow-production and THYRON_CHAOS_ALLOW_PRODUCTION=true (the owner's decision)", file=sys.stderr)
            return 2
    kubectl = Kubectl(a.namespace, run, a.dry_run)

    def rec(result, started, measures, detail):
        if a.dry_run:
            return
        try:
            reliability_record.record("chaos", a.experiment, a.environment, result, started, clock(), measures, detail, "chaos.py",
                                      a.release, a.deployment_code, env=env, run=run)
        except reliability_record.RecordError as e:
            print(f"warning: {e}", file=sys.stderr)

    started = clock()
    try:
        current = kubectl("config", "current-context", namespaced=False).strip()
        if current != a.expect_context:
            print(f"refused: kubectl's context is {current!r}, not {a.expect_context!r}", file=sys.stderr)
            return 2
        ok, why = steady(kubectl)
        if ok and not probe(a.probe_url, opener):
            ok, why = False, "the API's readiness probe fails"
        if not ok:
            rec("aborted", started, {}, f"steady state did not hold before the experiment: {why}")
            print(f"aborted: {why}", file=sys.stderr)
            return 3
        what, cleanup = inject(a, kubectl, run, env, rng)
        print(f"{a.experiment}: {what}")
        injected = clock()
        failures, probes, recovered_at = 0, 0, None
        try:
            # Give the cluster a moment to notice before steady state counts.
            sleep(a.poll)
            while clock() - injected < a.recovery_seconds:
                probes += 1
                if not probe(a.probe_url, opener):
                    failures += 1
                if a.dry_run or steady(kubectl)[0]:
                    recovered_at = clock()
                    break
                sleep(a.poll)
        finally:
            cleanup()
        measures = {"probes": probes, "probe_failures": failures}
        if recovered_at is not None:
            measures["recovery_seconds"] = round(recovered_at - injected, 1)
        if recovered_at is None:
            result, detail = "failed", f"{what}; not recovered within {a.recovery_seconds:.0f}s"
        elif failures > a.max_probe_failures:
            result, detail = "failed", f"{what}; {failures} of {probes} probes failed"
        else:
            result, detail = "passed", f"{what}; recovered in {measures['recovery_seconds']}s"
        rec(result, started, measures, detail)
        print(f"{result}: {detail}")
        return 0 if result == "passed" else 1
    except ChaosError as e:
        rec("aborted", started, {}, str(e)[:900])
        print(f"error: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
