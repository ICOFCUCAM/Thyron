#!/usr/bin/env python3
"""Canary release of the API with automatic rollback on SLO burn (M22, specification 23).

  python3 -I infra/tools/canary.py --image IMAGE --prometheus URL --environment ENV [options]

1. Clones the running core-api Deployment as core-api-canary (label
   thyron.io/track=canary) with the new image and --replicas pods (default
   1). The Service selects both, so the canary takes about replicas/(stable+
   replicas) of the traffic. It waits until the canary is ready
   (readiness probe /health/ready; progressDeadlineSeconds).
2. Analysis: every --interval seconds for --analysis-minutes, the canary's
   own 5-minute error ratio (5xx over valid requests, as the SLO record
   slo:api_requests:error_ratio_rate5m, restricted to the canary's pods) is
   divided by the error budget (1 - --objective) to give its burn rate. It
   fails when the burn rate exceeds --max-burn (default 14.4, the fast-burn
   page of the api-availability SLO), when the canary's error ratio is more
   than --max-excess above the stable pods', or when a canary pod restarts or
   stops being ready. Too little traffic (< --min-requests in the window)
   is not a pass: the analysis waits until the end, then aborts.
3. Pass: the stable Deployment is updated to the image (a rolling update with
   maxUnavailable 0, K6), the canary is removed, and the whole API is watched
   for --watch-minutes; a burn above --max-burn then undoes the rollout
   (kubectl rollout undo). Fail: the canary is deleted; the stable pods never
   changed.

Every analysis and post-promotion watch is recorded as a reliability run
(kind canary; infra/tools/reliability_record.py) when
THYRON_RELIABILITY_DATABASE_URL is set.

Why a script and not Argo Rollouts: THYRON runs in customer-operated and
sovereign clusters (on-premises, private, hybrid Plane B) where every added
controller and CRD must be approved, bundled and operated by the customer;
the canary needs nothing beyond kubectl and the Prometheus every deployment
already has, keeps the Deployments as they are (K6: maxUnavailable 0, PDB,
HPA), and reads the same SLO signals as the alerts. Argo Rollouts remains an
option where a cluster already runs it.

Exit status: 0 promoted, 1 rolled back (canary failed or post-promotion
burn), 2 usage or environment error, 3 aborted (not enough traffic; the
canary is removed, nothing promoted).
"""
import argparse
import copy
import json
import os
import subprocess
import sys
import time
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import reliability_record  # noqa: E402

TRACK = "thyron.io/track"


class CanaryError(Exception):
    pass


class Kubectl:
    def __init__(self, namespace, run=subprocess.run):
        self.ns, self.run = namespace, run

    def __call__(self, *args, input=None, check=True):
        p = self.run(["kubectl", "-n", self.ns, *args], input=input, capture_output=True, text=True)
        if check and p.returncode != 0:
            raise CanaryError(f"kubectl {' '.join(args[:3])}: {(p.stderr or '').strip()[:300]}")
        return p.stdout

    def json(self, *args):
        return json.loads(self(*args, "-o", "json"))


class Prometheus:
    def __init__(self, url, opener=None):
        self.url = url.rstrip("/")
        self.open = opener or (lambda u: urllib.request.urlopen(u, timeout=15).read())

    def value(self, query):
        """The query's single value, or None when it has no result (no traffic)."""
        body = json.loads(self.open(f"{self.url}/api/v1/query?{urllib.parse.urlencode({'query': query})}"))
        if body.get("status") != "success":
            raise CanaryError(f"prometheus: {body.get('error', 'query failed')}")
        result = body["data"]["result"]
        if not result:
            return None
        v = float(result[0]["value"][1])
        return None if v != v else v   # NaN: no valid requests


def ratio_queries(service, pods):
    sel = f'service="{service}", pod=~"{pods}"'
    errors = f'sum(rate(http_server_request_duration_seconds_count{{{sel}, http_response_status_code=~"5.."}}[5m]))'
    valid = f'sum(rate(http_server_request_duration_seconds_count{{{sel}, http_response_status_code!~"4.."}}[5m]))'
    return f"({errors} or vector(0)) / {valid}", f"sum(increase(http_server_request_duration_seconds_count{{{sel}, http_response_status_code!~\"4..\"}}[5m]))"


def canary_manifest(stable, image, replicas, container):
    """The canary Deployment: the stable one's pod template with the new image and the canary track."""
    d = copy.deepcopy(stable)
    name = stable["metadata"]["name"]
    meta = d["metadata"]
    for k in ("uid", "resourceVersion", "generation", "creationTimestamp", "managedFields", "selfLink"):
        meta.pop(k, None)
    meta.get("annotations", {}).pop("deployment.kubernetes.io/revision", None)
    meta.get("annotations", {}).pop("kubectl.kubernetes.io/last-applied-configuration", None)
    meta["name"] = f"{name}-canary"
    meta.setdefault("labels", {})[TRACK] = "canary"
    d.pop("status", None)
    spec = d["spec"]
    spec["replicas"] = replicas
    spec["selector"] = {"matchLabels": dict(spec["selector"]["matchLabels"], **{TRACK: "canary"})}
    spec["template"]["metadata"].setdefault("labels", {})[TRACK] = "canary"
    found = False
    for c in spec["template"]["spec"]["containers"]:
        if c["name"] == container:
            c["image"], found = image, True
    if not found:
        raise CanaryError(f"no container {container} in {name}")
    return d


def pods_healthy(kubectl, selector):
    pods = kubectl.json("get", "pods", "-l", selector).get("items", [])
    if not pods:
        return False, "no canary pods"
    for p in pods:
        for s in (p.get("status") or {}).get("containerStatuses") or []:
            if s.get("restartCount", 0) > 0:
                return False, f"pod {p['metadata']['name']} restarted"
            if not s.get("ready"):
                return False, f"pod {p['metadata']['name']} not ready"
    return True, ""


def analyse(args, kubectl, prom, clock, sleep, pods, service, check_pods):
    """('passed' | 'failed' | 'aborted', measurements, detail)."""
    budget = 1 - args.objective
    ratio_q, volume_q = ratio_queries(service, pods)
    stable_q, _ = ratio_queries(service, f"{args.deployment}-[a-z0-9]+-[a-z0-9]+")
    end = clock() + args.analysis_minutes * 60
    worst, samples, seen = 0.0, 0, False
    while True:
        if check_pods:
            ok, why = pods_healthy(kubectl, check_pods)
            if not ok:
                return "failed", {"burn_rate_max": round(worst, 3), "samples": samples}, why
        volume = prom.value(volume_q) or 0
        ratio = prom.value(ratio_q)
        if volume >= args.min_requests and ratio is not None:
            seen = True
            samples += 1
            burn = ratio / budget
            worst = max(worst, burn)
            stable = prom.value(stable_q) if check_pods else None
            if burn > args.max_burn:
                return "failed", {"burn_rate_max": round(worst, 3), "error_ratio": ratio, "samples": samples}, \
                    f"error budget burn {burn:.1f}x exceeds {args.max_burn}x"
            if stable is not None and ratio - stable > args.max_excess:
                return "failed", {"burn_rate_max": round(worst, 3), "error_ratio": ratio, "stable_error_ratio": stable, "samples": samples}, \
                    f"canary error ratio {ratio:.4f} exceeds the stable pods' {stable:.4f} by more than {args.max_excess}"
        if clock() >= end:
            break
        sleep(args.interval)
    if not seen:
        return "aborted", {"samples": 0}, f"fewer than {args.min_requests} requests in every window: not enough traffic to judge"
    return "passed", {"burn_rate_max": round(worst, 3), "samples": samples}, ""


def main(argv, run=subprocess.run, opener=None, clock=time.time, sleep=time.sleep, env=None):
    ap = argparse.ArgumentParser(description="Canary release of core-api with automatic rollback on SLO burn.")
    ap.add_argument("--image", required=True)
    ap.add_argument("--prometheus", required=True, help="Prometheus base URL, e.g. http://prometheus.monitoring:9090")
    ap.add_argument("--environment", required=True, choices=reliability_record.ENVIRONMENTS)
    ap.add_argument("--namespace", default="thyron")
    ap.add_argument("--deployment", default="core-api")
    ap.add_argument("--container", default="core-api")
    ap.add_argument("--service", default="core-api", help="the service label of the API's metrics")
    ap.add_argument("--replicas", type=int, default=1)
    ap.add_argument("--objective", type=float, default=0.999, help="the deployment's availability objective (thyron_slo_objective)")
    ap.add_argument("--max-burn", type=float, default=14.4)
    ap.add_argument("--max-excess", type=float, default=0.01, help="most the canary's error ratio may exceed the stable pods'")
    ap.add_argument("--min-requests", type=float, default=50)
    ap.add_argument("--analysis-minutes", type=float, default=10)
    ap.add_argument("--watch-minutes", type=float, default=10)
    ap.add_argument("--interval", type=float, default=60)
    ap.add_argument("--timeout", default="10m", help="how long the canary may take to become ready")
    ap.add_argument("--deployment-code", help="global.deployments code, for the recorded run")
    ap.add_argument("--release", help="the release being rolled out, for the recorded run")
    a = ap.parse_args(argv[1:])
    if not 0.9 < a.objective < 1 or a.replicas < 1 or a.max_burn <= 0:
        print("objective must be between 0.9 and 1, replicas at least 1, max-burn positive", file=sys.stderr)
        return 2
    env = os.environ if env is None else env
    kubectl, prom = Kubectl(a.namespace, run), Prometheus(a.prometheus, opener)

    def rec(check, result, started, measures, detail):
        try:
            reliability_record.record("canary", check, a.environment, result, started, clock(), measures, detail, "canary.py", a.release,
                                      a.deployment_code, env=env, run=run)
        except reliability_record.RecordError as e:
            print(f"warning: {e}", file=sys.stderr)

    try:
        stable = kubectl.json("get", "deployment", a.deployment)
        canary = canary_manifest(stable, a.image, a.replicas, a.container)
        cname = canary["metadata"]["name"]
        selector = ",".join(f"{k}={v}" for k, v in canary["spec"]["selector"]["matchLabels"].items())
        started = clock()
        print(f"canary: {cname} with {a.image} ({a.replicas} pod(s))")
        kubectl("apply", "-f", "-", input=json.dumps(canary))
        try:
            kubectl("rollout", "status", f"deployment/{cname}", f"--timeout={a.timeout}")
            result, measures, detail = analyse(a, kubectl, prom, clock, sleep, f"{cname}-.*", a.service, selector)
        except CanaryError as e:
            result, measures, detail = "failed", {}, f"canary did not become ready: {e}"
        rec("canary_analysis", result, started, measures, detail)
        kubectl("delete", "deployment", cname, "--ignore-not-found", "--wait=false")
        if result != "passed":
            print(f"canary {result}: {detail}; the canary was removed and the stable release kept", file=sys.stderr)
            return 3 if result == "aborted" else 1
        print("canary passed: promoting")
        kubectl("set", "image", f"deployment/{a.deployment}", f"{a.container}={a.image}")
        kubectl("rollout", "status", f"deployment/{a.deployment}", "--timeout=15m")
        watch = copy.copy(a)
        watch.analysis_minutes = a.watch_minutes
        watch.max_excess = float("inf")
        started = clock()
        result, measures, detail = analyse(watch, kubectl, prom, clock, sleep, f"{a.deployment}-.*", a.service, None)
        if result == "failed":
            kubectl("rollout", "undo", f"deployment/{a.deployment}")
            kubectl("rollout", "status", f"deployment/{a.deployment}", "--timeout=15m")
            rec("post_promotion", "failed", started, measures, f"{detail}; rolled back")
            print(f"post-promotion watch failed: {detail}; rolled back", file=sys.stderr)
            return 1
        rec("post_promotion", "passed" if result == "passed" else "aborted", started, measures, detail)
        print("promoted")
        return 0
    except CanaryError as e:
        print(str(e), file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
