#!/usr/bin/env python3
"""Launch-readiness gate of the national-scale load test (M22 workstream C, review item 226).

    python3 -I tests/load/national/gate.py --profile tests/load/national/profiles/<code>.json \
        --result national-result.json --report report.md [--rehearsal] [--out gate.json]

Decides whether one run of tests/load/national.js shows that a national
environment can launch at its projected volume. It passes only when:

  G1  the profile is complete (no missing value) and the result is for it
  G2  the run was at the projected volume (scale 1 or more), unless
      --rehearsal (a reduced run, which can never pass for launch)
  G3  the steady period lasted as long as the profile says
  G4  every k6 threshold passed (latency per request class, NFR-PF-01..06;
      search NFR-PF-03; stream opening; session after sign-in; co-editing)
  G5  at most 0.1% of requests failed and 99.9% of checks passed (NFR-AV-01)
  G6  every scenario of the profile ran (co-editing included)
  G7  the report is filled in: no placeholder of REPORT-TEMPLATE.md is left

Exit 0 when the gate passes, 1 when it does not, 2 for a usage error.
Python 3 standard library only.
"""
import argparse
import json
import re
import sys

PLACEHOLDER = re.compile(r"<(fill|to fill|placeholder)[^>]*>", re.I)


def missing_values(node, at=""):
    out = []
    for k, v in node.items():
        if k.startswith("$"):
            continue
        if v is None:
            out.append(at + k)
        elif isinstance(v, dict):
            out.extend(missing_values(v, f"{at}{k}."))
    return out


def evaluate(profile, result, report_text, rehearsal=False):
    """The gate's findings: a list of (id, ok, message)."""
    f = []
    miss = missing_values(profile)
    f.append(("G1", not miss and result.get("national_environment") == profile.get("national_environment")
              and result.get("kind") == "thyron-national-load-result",
              "profile complete and the result is for it" if not miss else f"profile has no value for {', '.join(miss)}"))
    if result.get("national_environment") != profile.get("national_environment"):
        f[-1] = ("G1", False, f"the result is for {result.get('national_environment')!r}, the profile for {profile.get('national_environment')!r}")
    scale = result.get("scale")
    full = isinstance(scale, (int, float)) and scale >= 1
    f.append(("G2", full and not rehearsal,
              f"run at scale {scale}" + ("" if full else ": a reduced run (rehearsal) cannot show launch readiness")
              + (" (checked as a rehearsal: never passes for launch)" if rehearsal else "")))
    steady = (profile.get("run") or {}).get("steady_minutes")
    f.append(("G3", isinstance(steady, (int, float)) and result.get("steady_minutes", 0) >= steady,
              f"steady {result.get('steady_minutes')} minutes, the profile asks for {steady}"))
    metrics = result.get("metrics") or {}
    failed = [f"{m} {t}" for m, v in metrics.items() for t, r in (v.get("thresholds") or {}).items() if not r.get("ok")]
    has_thresholds = any(v.get("thresholds") for v in metrics.values())
    f.append(("G4", has_thresholds and not failed, "every threshold passed" if has_thresholds and not failed
              else ("no thresholds in the result" if not has_thresholds else "failed: " + "; ".join(sorted(failed)))))
    req_failed = ((metrics.get("http_req_failed") or {}).get("values") or {}).get("rate")
    checks = ((metrics.get("checks") or {}).get("values") or {}).get("rate")
    f.append(("G5", req_failed is not None and req_failed <= 0.001 and checks is not None and checks >= 0.999,
              f"failed requests {req_failed}, checks passed {checks}"))
    wanted = {"sign_in", "dashboards", "search", "live", "co_editing", "publishing"}
    ran = set()
    for m in metrics:
        mm = re.match(r"^iterations\{scenario:([a-z_]+)\}$", m)
        if mm:
            ran.add(mm.group(1))
    count = ((metrics.get("http_reqs") or {}).get("values") or {}).get("count", 0)
    ok6 = result.get("co_editing") is True and count > 0 and wanted <= ran
    f.append(("G6", ok6, "every scenario ran" if ok6 else
              ("co-editing was not prepared (COEDIT)" if result.get("co_editing") is not True else f"scenarios that did not run: {sorted(wanted - ran) or 'no requests'}")))
    left = PLACEHOLDER.findall(report_text or "")
    f.append(("G7", bool(report_text) and not left, "report filled in" if report_text and not left else f"report has {len(left) or 'no'} placeholder(s) left" if report_text else "no report"))
    return f


def main(argv):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--profile", required=True)
    ap.add_argument("--result", required=True)
    ap.add_argument("--report", required=True)
    ap.add_argument("--rehearsal", action="store_true", help="a reduced run: checked, never passing for launch")
    ap.add_argument("--out")
    try:
        a = ap.parse_args(argv)
    except SystemExit:
        return 2
    try:
        with open(a.profile, encoding="utf-8") as fh:
            profile = json.load(fh)
        with open(a.result, encoding="utf-8") as fh:
            result = json.load(fh)
        with open(a.report, encoding="utf-8") as fh:
            report = fh.read()
    except (OSError, ValueError) as e:
        print(f"gate: {e}", file=sys.stderr)
        return 2
    findings = evaluate(profile, result, report, a.rehearsal)
    passed = all(ok for _, ok, _ in findings)
    for gid, ok, msg in findings:
        print(f"{gid} {'pass' if ok else 'FAIL'}: {msg}")
    verdict = "ready for launch" if passed else ("rehearsal checked (not a launch decision)" if a.rehearsal else "not ready")
    print(f"national environment {profile.get('national_environment')}: {verdict}")
    if a.out:
        with open(a.out, "w", encoding="utf-8") as fh:
            json.dump({"national_environment": profile.get("national_environment"), "passed": passed, "rehearsal": a.rehearsal,
                       "findings": [{"id": i, "ok": ok, "message": m} for i, ok, m in findings]}, fh, indent=2)
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
