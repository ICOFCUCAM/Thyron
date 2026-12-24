#!/usr/bin/env python3
"""Structural checks for THYRON alert rules, SLOs, Alertmanager routing and runbooks.

    python3 -I infra/monitoring/check_monitoring.py [--root DIR]

promtool and amtool are not assumed to be installed, so this checks what can
be checked without them (the release-gates CI workflow also runs promtool
when it can pull the Prometheus image). Exit status 0 when every check holds;
1 with one line per problem.

  M1  every file reads in the strict YAML subset (yaml_subset.py)
  M2  rule files: groups with unique names, valid intervals; each rule is a
      record or an alert with an expression; unique alert names; durations
      valid; brackets in expressions balanced
  M3  every alert has severity (sev1, sev2, sev3, notice), page ("true" for
      SEV1 and SEV2), team (routed in Alertmanager), alert_id (ALR-nn of
      specification 23 or THY-MON-nn), and summary, description and
      runbook_url annotations; label values are strings
  M4  each runbook_url is a file under docs/runbooks with the required
      sections that names its alert; every runbook there belongs to an alert
      (apart from the index, the launch-day checklist and the rollback runbook)
  M5  every metric an expression reads is listed in METRICS.md or recorded by
      a rule; every recording rule that is read is defined
  M6  every aggregation keeps deployment_id, and keeps national_environment
      when a metric it reads has that label (many deployments, many countries),
      unless the alert is labelled scope: deployment
  M7  ALR-01 to ALR-15 of specification 23 each have at least one alert
  M8  SLOs: id, NFRs, objective, window, labels with deployment_id; the
      records and alerts they name exist
  M9  Alertmanager: routes and receivers consistent, grouping per deployment
      and national environment, every team label routed, no inline secrets,
      time intervals in UTC
  M10 dashboards (dashboards/*.json, M22): valid JSON, a unique uid, UTC, and
      every metric a panel's query reads is listed in METRICS.md
"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import yaml_subset  # noqa: E402

DEFAULT_ROOT = os.path.dirname(os.path.dirname(HERE))
SEVERITIES = ("sev1", "sev2", "sev3", "notice")
ALERT_ID_RE = re.compile(r"^(ALR-(0[1-9]|1[0-9])|THY-MON-[0-9]{2})$")
ALERT_NAME_RE = re.compile(r"^Thyron[A-Z][A-Za-z0-9]+$")
RECORD_RE = re.compile(r"^[a-z_]+:[a-z0-9_]+:[a-z0-9_]+$")
DURATION_RE = re.compile(r"^([0-9]+(ms|s|m|h|d|w|y))+$")
RUNBOOK_SECTIONS = ("## Symptom", "## Impact", "## Severity", "## Immediate actions", "## Diagnosis",
                    "## Escalation", "## Recovery", "## Post-incident")
RUNBOOK_NOT_ALERTS = {"README.md", "launch-day-checklist.md", "rollback.md"}
REQUIRED_ALR = [f"ALR-{i:02d}" for i in range(1, 16)]
PROMQL_WORDS = {
    "and", "or", "unless", "by", "without", "on", "ignoring", "group_left", "group_right", "bool", "offset",
    "sum", "min", "max", "avg", "count", "group", "stddev", "stdvar", "topk", "bottomk", "quantile", "count_values",
    "rate", "irate", "increase", "delta", "idelta", "deriv", "predict_linear", "histogram_quantile", "label_replace",
    "label_join", "vector", "scalar", "time", "timestamp", "absent", "absent_over_time", "avg_over_time",
    "min_over_time", "max_over_time", "sum_over_time", "count_over_time", "last_over_time", "quantile_over_time",
    "changes", "resets", "abs", "ceil", "floor", "round", "clamp", "clamp_min", "clamp_max", "sort", "sort_desc",
    "inf", "nan", "e",
}
SECRET_KEYS = {"url", "routing_key", "service_key", "api_key", "api_url", "auth_password", "password", "bot_token",
               "token", "secret", "credentials", "client_secret", "webhook_url"}


class Result:
    def __init__(self):
        self.errors = []

    def err(self, msg):
        self.errors.append(msg)


def load_yaml(path, res):
    try:
        with open(path, encoding="utf-8") as f:
            return yaml_subset.loads(f.read())
    except (OSError, yaml_subset.YamlError) as e:
        res.err(f"M1 {path}: {e}")
        return None


def strip_promql(expr):
    """The expression without strings, label matchers, ranges and grouping clauses."""
    e = re.sub(r'"(?:[^"\\]|\\.)*"', '""', expr)
    e = re.sub(r"'(?:[^'\\]|\\.)*'", "''", e)
    e = re.sub(r"\{[^{}]*\}", "", e)
    e = re.sub(r"\[[^\[\]]*\]", "", e)
    e = re.sub(r"\boffset\s+-?[0-9a-z]+", "", e)
    e = re.sub(r"\b(by|without|on|ignoring|group_left|group_right)\s*\([^()]*\)", r"\1", e)
    return e


def metric_names(expr):
    e = strip_promql(expr)
    names = set()
    for m in re.finditer(r"[A-Za-z_:][A-Za-z0-9_:]*", e):
        tok = m.group(0)
        if tok in PROMQL_WORDS:
            continue
        nxt = e[m.end():].lstrip()
        if nxt.startswith("("):
            continue                       # a function call
        start = m.start()
        if start > 0 and (e[start - 1].isdigit() or e[start - 1] == "."):
            continue                       # the exponent or unit of a number
        names.add(tok)
    return names


def aggregation_label_sets(expr):
    """Label lists of every 'by (...)' clause."""
    e = re.sub(r'"(?:[^"\\]|\\.)*"', '""', expr)
    return [[x.strip() for x in m.group(1).split(",") if x.strip()] for m in re.finditer(r"\bby\s*\(([^()]*)\)", e)]


def balanced(expr):
    stack, pairs, q = [], {")": "(", "]": "[", "}": "{"}, None
    for i, c in enumerate(expr):
        if q:
            if c == "\\":
                continue
            if c == q and expr[i - 1] != "\\":
                q = None
            continue
        if c in "\"'":
            q = c
        elif c in "([{":
            stack.append(c)
        elif c in ")]}":
            if not stack or stack.pop() != pairs[c]:
                return False
    return not stack and q is None


def parse_metrics_md(path, res):
    metrics = {}
    try:
        with open(path, encoding="utf-8") as f:
            text = f.read()
    except OSError as e:
        res.err(f"M5 cannot read {path}: {e}")
        return metrics
    for line in text.splitlines():
        m = re.match(r"^\|\s*`([a-z_:][a-z0-9_:]*)`\s*\|\s*([a-z]+)\s*\|([^|]*)\|\s*([a-z -]+?)\s*\|", line)
        if not m:
            continue
        name, mtype, labels, status = m.group(1), m.group(2), m.group(3), m.group(4)
        if mtype not in ("counter", "gauge", "histogram", "summary"):
            res.err(f"M5 METRICS.md: {name} has unknown type {mtype}")
        if status not in ("to be emitted", "third-party", "emitted"):
            res.err(f"M5 METRICS.md: {name} has unknown status {status!r}")
        labs = set(re.findall(r"`([a-z_][a-z0-9_]*)`", labels))
        if name in metrics:
            res.err(f"M5 METRICS.md: {name} listed twice")
        if name.startswith("thyron_") and "deployment_id" not in labs:
            res.err(f"M6 METRICS.md: {name} lacks the deployment_id label")
        if mtype == "counter" and not name.endswith("_total"):
            res.err(f"M5 METRICS.md: counter {name} should end in _total")
        metrics[name] = {"type": mtype, "labels": labs, "status": status}
    return metrics


def base_metric(name, metrics):
    if name in metrics:
        return name
    for suffix in ("_bucket", "_count", "_sum"):
        if name.endswith(suffix) and metrics.get(name[: -len(suffix)], {}).get("type") in ("histogram", "summary"):
            return name[: -len(suffix)]
    return None


def check(root):
    res = Result()
    mon = os.path.join(root, "infra", "monitoring")
    rules_dir = os.path.join(mon, "rules")
    runbooks_dir = os.path.join(root, "docs", "runbooks")
    metrics = parse_metrics_md(os.path.join(mon, "METRICS.md"), res)

    # ---- rules
    alerts, records, group_names = {}, {}, set()
    rule_files = sorted(f for f in os.listdir(rules_dir) if f.endswith((".yaml", ".yml"))) if os.path.isdir(rules_dir) else []
    if not rule_files:
        res.err(f"M2 no rule files in {rules_dir}")
    exprs = []   # (where, expr, is_alert)
    for fn in rule_files:
        path = os.path.join(rules_dir, fn)
        doc = load_yaml(path, res)
        if doc is None:
            continue
        if not isinstance(doc, dict) or set(doc) != {"groups"} or not isinstance(doc["groups"], list) or not doc["groups"]:
            res.err(f"M2 {fn}: the file must hold only a non-empty 'groups' list")
            continue
        for g in doc["groups"]:
            if not isinstance(g, dict) or not isinstance(g.get("name"), str):
                res.err(f"M2 {fn}: a group without a name")
                continue
            gname = g["name"]
            if gname in group_names:
                res.err(f"M2 {fn}: group name {gname} used twice")
            group_names.add(gname)
            extra = set(g) - {"name", "interval", "rules", "limit"}
            if extra:
                res.err(f"M2 {fn} {gname}: unknown keys {sorted(extra)}")
            if "interval" in g and not (isinstance(g["interval"], str) and DURATION_RE.match(g["interval"])):
                res.err(f"M2 {fn} {gname}: bad interval {g['interval']!r}")
            if not isinstance(g.get("rules"), list) or not g["rules"]:
                res.err(f"M2 {fn} {gname}: no rules")
                continue
            for r in g["rules"]:
                if not isinstance(r, dict):
                    res.err(f"M2 {fn} {gname}: a rule is not a mapping")
                    continue
                is_alert = "alert" in r
                if is_alert == ("record" in r):
                    res.err(f"M2 {fn} {gname}: each rule is exactly one of record or alert")
                    continue
                allowed = {"alert", "expr", "for", "keep_firing_for", "labels", "annotations"} if is_alert else {"record", "expr", "labels"}
                if set(r) - allowed:
                    res.err(f"M2 {fn} {gname}: unknown rule keys {sorted(set(r) - allowed)}")
                expr = r.get("expr")
                name = r.get("alert") or r.get("record")
                where = f"{fn} {name}"
                if not isinstance(expr, str) or not expr.strip():
                    res.err(f"M2 {where}: no expression")
                    continue
                if not balanced(expr):
                    res.err(f"M2 {where}: unbalanced brackets or quotes in the expression")
                for d in re.findall(r"\[([^\[\]]*)\]", re.sub(r'"(?:[^"\\]|\\.)*"', '""', expr)):
                    if not DURATION_RE.match(d.strip()):
                        res.err(f"M2 {where}: bad range [{d}]")
                exprs.append((where, expr, is_alert, (r.get("labels") or {}).get("scope") if is_alert else None))
                if is_alert:
                    if not ALERT_NAME_RE.match(str(name)):
                        res.err(f"M2 {where}: alert names are Thyron followed by CamelCase")
                    if name in alerts:
                        res.err(f"M2 {where}: alert defined twice")
                    alerts[name] = {"rule": r, "file": fn}
                    if "for" in r and not (isinstance(r["for"], str) and DURATION_RE.match(r["for"])):
                        res.err(f"M2 {where}: bad 'for' duration {r['for']!r}")
                else:
                    if not RECORD_RE.match(str(name)):
                        res.err(f"M2 {where}: recording rule names are level:metric:operations")
                    records.setdefault(name, []).append(r)

    # ---- alert labels, annotations and runbooks
    teams_used, alr_seen, runbooks_used = set(), set(), set()
    for name, a in alerts.items():
        r, where = a["rule"], f"{a['file']} {name}"
        labels = r.get("labels") or {}
        ann = r.get("annotations") or {}
        for k, v in list(labels.items()) + list(ann.items()):
            if not isinstance(v, str):
                res.err(f"M3 {where}: {k} must be a string (quote it)")
        sev = labels.get("severity")
        if sev not in SEVERITIES:
            res.err(f"M3 {where}: severity must be one of {SEVERITIES}")
        page = labels.get("page")
        if page not in ("true", "false"):
            res.err(f"M3 {where}: page must be \"true\" or \"false\"")
        if sev in ("sev1", "sev2") and page != "true":
            res.err(f"M3 {where}: SEV1 and SEV2 alerts page the on-call")
        if sev == "notice" and page == "true":
            res.err(f"M3 {where}: a notice does not page")
        team = labels.get("team")
        if not team:
            res.err(f"M3 {where}: no team label")
        else:
            teams_used.add(team)
        aid = labels.get("alert_id", "")
        if not ALERT_ID_RE.match(aid):
            res.err(f"M3 {where}: alert_id must be ALR-01..ALR-19 or THY-MON-nn, got {aid!r}")
        if aid.startswith("ALR-"):
            alr_seen.add(aid)
        for k in ("summary", "description", "runbook_url"):
            if not ann.get(k):
                res.err(f"M3 {where}: annotation {k} is required")
        rb = ann.get("runbook_url")
        if isinstance(rb, str) and rb:
            m = re.fullmatch(r"docs/runbooks/([a-z0-9-]+\.md)", rb)
            if not m:
                res.err(f"M4 {where}: runbook_url must be docs/runbooks/<name>.md, got {rb!r}")
            else:
                runbooks_used.add(m.group(1))
                path = os.path.join(runbooks_dir, m.group(1))
                if not os.path.isfile(path):
                    res.err(f"M4 {where}: runbook {rb} does not exist")
                else:
                    with open(path, encoding="utf-8") as f:
                        text = f.read()
                    for s in RUNBOOK_SECTIONS:
                        if not re.search("^" + re.escape(s) + r"\b", text, re.M):
                            res.err(f"M4 {rb}: missing section '{s}'")
                    if name not in text:
                        res.err(f"M4 {rb}: does not name its alert {name}")
                    if aid and aid not in text:
                        res.err(f"M4 {rb}: does not give the alert id {aid}")
    if os.path.isdir(runbooks_dir):
        for fn in sorted(os.listdir(runbooks_dir)):
            if fn.endswith(".md") and fn not in RUNBOOK_NOT_ALERTS and fn not in runbooks_used:
                res.err(f"M4 docs/runbooks/{fn}: no alert links to this runbook")
        for fn in RUNBOOK_NOT_ALERTS:
            if not os.path.isfile(os.path.join(runbooks_dir, fn)):
                res.err(f"M4 docs/runbooks/{fn} is missing")
    else:
        res.err("M4 docs/runbooks does not exist")
    for aid in REQUIRED_ALR:
        if aid not in alr_seen:
            res.err(f"M7 specification 23 {aid} has no alert")

    # ---- metric names and labels
    for where, expr, is_alert, scope in exprs:
        used = metric_names(expr)
        national = False
        for n in sorted(used):
            if ":" in n:
                if n not in records:
                    res.err(f"M5 {where}: reads recording rule {n}, which no rule defines")
                continue
            b = base_metric(n, metrics)
            if b is None:
                res.err(f"M5 {where}: metric {n} is not listed in METRICS.md")
                continue
            if "national_environment" in metrics[b]["labels"]:
                national = True
        for labs in aggregation_label_sets(expr):
            if "deployment_id" not in labs:
                res.err(f"M6 {where}: an aggregation drops deployment_id: by ({', '.join(labs)})")
            elif national and scope != "deployment" and "national_environment" not in labs and labs != ["deployment_id"]:
                # "by (deployment_id)" alone is the per-deployment side of a
                # comparison (a worker count, an objective). An alert about the
                # deployment as a whole says so with the label scope: deployment.
                res.err(f"M6 {where}: an aggregation drops national_environment: by ({', '.join(labs)})")

    # ---- SLOs
    slo_path = os.path.join(mon, "slos", "slos.yaml")
    sdoc = load_yaml(slo_path, res)
    slo_count = 0
    if sdoc is not None:
        slos = sdoc.get("slos") if isinstance(sdoc, dict) else None
        if not isinstance(slos, list) or not slos:
            res.err("M8 slos.yaml: no slos list")
            slos = []
        ids = set()
        for s in slos:
            slo_count += 1
            sid = s.get("id") if isinstance(s, dict) else None
            if not isinstance(sid, str) or not re.fullmatch(r"[a-z0-9-]+", sid) or sid in ids:
                res.err(f"M8 slos.yaml: missing, bad or duplicate id {sid!r}")
                continue
            ids.add(sid)
            nfr = s.get("nfr")
            if not isinstance(nfr, list) or not nfr or not all(isinstance(x, str) and re.fullmatch(r"NFR-[A-Z]+-[0-9]{2}", x) for x in nfr):
                res.err(f"M8 slo {sid}: nfr must list NFR identifiers")
            obj = s.get("objective")
            if not isinstance(obj, (int, float)) or isinstance(obj, bool) or not 0 < obj <= 1:
                res.err(f"M8 slo {sid}: objective must be a ratio in (0, 1]")
            if not (isinstance(s.get("window"), str) and DURATION_RE.match(s["window"])):
                res.err(f"M8 slo {sid}: bad window")
            labs = s.get("labels")
            if not isinstance(labs, list) or "deployment_id" not in labs:
                res.err(f"M8 slo {sid}: labels must include deployment_id")
            sli = s.get("sli") or {}
            for rec in sli.get("records") or []:
                if rec not in records:
                    res.err(f"M8 slo {sid}: recording rule {rec} is not defined")
            al = s.get("alerts")
            if not isinstance(al, list) or not al:
                res.err(f"M8 slo {sid}: name the alerts that protect it")
            else:
                for a in al:
                    if a not in alerts:
                        res.err(f"M8 slo {sid}: alert {a} is not defined")
            for b in s.get("burn_rate_alerts") or []:
                if b.get("alert") not in alerts:
                    res.err(f"M8 slo {sid}: burn-rate alert {b.get('alert')} is not defined")

    # ---- Alertmanager
    am_path = os.path.join(mon, "alertmanager", "alertmanager.yaml")
    am = load_yaml(am_path, res)
    if am is not None:
        receivers = {r.get("name") for r in (am.get("receivers") or []) if isinstance(r, dict)}
        if not receivers:
            res.err("M9 alertmanager.yaml: no receivers")
        routed_teams = set()

        def walk(route, depth):
            if not isinstance(route, dict):
                res.err("M9 alertmanager.yaml: a route is not a mapping")
                return
            rcv = route.get("receiver")
            if depth == 0 and not rcv:
                res.err("M9 alertmanager.yaml: the root route needs a receiver")
            if rcv and rcv not in receivers:
                res.err(f"M9 alertmanager.yaml: route names unknown receiver {rcv}")
            for m in route.get("matchers") or []:
                mm = re.fullmatch(r'team="([a-z-]+)"', m) if isinstance(m, str) else None
                if mm:
                    routed_teams.add(mm.group(1))
            for sub in route.get("routes") or []:
                walk(sub, depth + 1)

        root_route = am.get("route") or {}
        walk(root_route, 0)
        gb = root_route.get("group_by") or []
        for need in ("deployment_id", "national_environment"):
            if need not in gb:
                res.err(f"M9 alertmanager.yaml: the root route must group by {need}")
        for t in sorted(teams_used - routed_teams):
            res.err(f"M9 alertmanager.yaml: team {t} is used by alerts but has no route")

        def secrets(node, path):
            if isinstance(node, dict):
                for k, v in node.items():
                    if k in SECRET_KEYS and v not in (None, ""):
                        res.err(f"M9 alertmanager.yaml: {path}{k} holds a value inline; use {k}_file")
                    secrets(v, f"{path}{k}.")
            elif isinstance(node, list):
                for i, v in enumerate(node):
                    secrets(v, f"{path}{i}.")

        secrets(am, "")
        for ti in am.get("time_intervals") or []:
            for spec in (ti.get("time_intervals") or []):
                if spec.get("location", "UTC") != "UTC":
                    res.err(f"M9 alertmanager.yaml: time interval {ti.get('name')} must use UTC")

    # ---- dashboards (M22)
    dash_dir = os.path.join(mon, "dashboards")
    uids = set()
    for fn in sorted(os.listdir(dash_dir)) if os.path.isdir(dash_dir) else []:
        if not fn.endswith(".json"):
            continue
        try:
            with open(os.path.join(dash_dir, fn), encoding="utf-8") as f:
                dash = json.load(f)
        except (OSError, ValueError) as e:
            res.err(f"M10 dashboards/{fn}: not valid JSON ({e})")
            continue
        uid = dash.get("uid")
        if not uid or uid in uids:
            res.err(f"M10 dashboards/{fn}: missing or duplicate uid {uid!r}")
        uids.add(uid)
        if dash.get("timezone") != "utc":
            res.err(f"M10 dashboards/{fn}: timezone must be utc")
        def queries(node):
            if isinstance(node, dict):
                for k, v in node.items():
                    if k == "expr" and isinstance(v, str):
                        yield v
                    else:
                        yield from queries(v)
            elif isinstance(node, list):
                for v in node:
                    yield from queries(v)
        for q in queries(dash.get("panels", [])):
            for name in metric_names(re.sub(r"\$__\w+", "5m", q)):
                if base_metric(name, metrics) is None and name not in records:
                    res.err(f"M10 dashboards/{fn}: metric {name} is not listed in METRICS.md")

    summary = {
        "groups": len(group_names), "alerts": len(alerts), "records": sum(len(v) for v in records.values()),
        "slos": slo_count, "runbooks": len(runbooks_used), "metrics": len(metrics),
        "to_be_emitted": sum(1 for m in metrics.values() if m["status"] == "to be emitted"),
    }
    return res, summary


def main(argv):
    root = DEFAULT_ROOT
    if len(argv) == 2 and argv[0] == "--root":
        root = os.path.abspath(argv[1])
    elif argv:
        print("usage: check_monitoring.py [--root DIR]", file=sys.stderr)
        return 2
    res, s = check(root)
    if res.errors:
        for e in res.errors:
            print(e)
        print(f"{len(res.errors)} monitoring problem(s)")
        return 1
    print(f"monitoring checks passed: {s['groups']} rule groups, {s['alerts']} alerts, {s['records']} recording rules, "
          f"{s['slos']} SLOs, {s['runbooks']} runbooks, {s['metrics']} metrics ({s['to_be_emitted']} to be emitted)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
