#!/usr/bin/env python3
"""THYRON release-gate runner (specification 13, section 9).

Decides, for one release candidate and a set of launch jurisdictions, whether
every release gate has evidence that it passed, and writes a release-readiness
report (JSON and Markdown) that can be put into a signed release bundle.

    python3 -I tools/release-gates/release_gates.py \
        --release 1.0.0 --jurisdictions US,GH --platforms facebook,linkedin \
        [--scope scope.json] [--run all|none|SUITE,...] [--commit SHA] \
        [--evidence-dir release-evidence] [--out DIR] [--at ISO-TIME]

Gates and the evidence each needs are defined in gates.json next to this file.
Evidence is of three kinds:

  suite        an automated test suite. The runner can run it (--run) and
               records the result and the full log under
               <evidence-dir>/<release>/suites/; otherwise it reads a result
               recorded earlier. Pass or fail is decided again from the log.
  signoff      a manual sign-off record (who, role, date, reference, outcome)
  measurement  a record with measured values checked against thresholds
               (load test, disaster-recovery drill)
  findings register  the external penetration test findings register
               (<evidence-dir>/<release>/security/pentest-findings.json,
               pentest_register.py): failed while a critical or high finding
               is open past its SLA; missing while no independent test is
               recent enough

Signoff and measurement records are JSON files under
<evidence-dir>/<release>/records/ (format: release-evidence/README.md).

Every gate is reported as passed, failed or missing_evidence. A gate is never
passed without evidence: a requirement passes only with at least one evidence
file whose SHA-256 is in the report. Evidence that is invalid, incomplete or
stale (older than the candidate's commit date, or older than its maximum age)
counts as missing.

Exit status: 0 when every gate passed (ready), 1 when any gate did not, 2 on a
usage or configuration error. Python 3 standard library only.
"""
import argparse
import datetime as dt
import hashlib
import json
import os
import re
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
import pentest_register  # noqa: E402

PASSED, FAILED, MISSING = "passed", "failed", "missing_evidence"
RANK = {PASSED: 0, MISSING: 1, FAILED: 2}

RELEASE_RE = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z][0-9A-Za-z.-]{0,40})?$")
JURISDICTION_RE = re.compile(r"^[A-Z]{2}(-[A-Z0-9]{1,3})?$")       # ISO 3166-1 alpha-2, optional subdivision
PLATFORM_RE = re.compile(r"^[a-z][a-z0-9_-]{0,40}$")               # global.platforms.code, e.g. facebook, x
SUITE_ID_RE = re.compile(r"^[a-z][a-z0-9-]{1,40}$")
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
PER_VALUES = ("release", "jurisdiction", "platform_jurisdiction")
KINDS = ("signoff", "measurement")
OPS = {
    "==": lambda a, b: a == b,
    "<=": lambda a, b: a <= b,
    ">=": lambda a, b: a >= b,
    "<": lambda a, b: a < b,
    ">": lambda a, b: a > b,
}
EVIDENCE_FORMAT = "thyron.release-evidence/1"
SUITE_FORMAT = "thyron.suite-result/1"
REPORT_FORMAT = "thyron.release-readiness/1"


class ConfigError(Exception):
    pass


# ----------------------------------------------------------------- helpers
def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def parse_time(value):
    """An ISO 8601 date or date-time; a date means midnight UTC; naive times are UTC."""
    if not isinstance(value, str) or not value:
        return None
    try:
        if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
            return dt.datetime.strptime(value, "%Y-%m-%d").replace(tzinfo=dt.timezone.utc)
        t = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return t if t.tzinfo else t.replace(tzinfo=dt.timezone.utc)


def iso(t):
    return t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def is_number(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def read_json(path):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def inside(base, rel):
    """The absolute path of rel under base, or None if rel escapes base or is absolute."""
    if not isinstance(rel, str) or not rel or os.path.isabs(rel) or "\\" in rel:
        return None
    full = os.path.normpath(os.path.join(base, rel))
    if full != base and not full.startswith(base + os.sep):
        return None
    return full


# ----------------------------------------------------------------- configuration
def load_config(path):
    try:
        cfg = read_json(path)
    except (OSError, ValueError) as e:
        raise ConfigError(f"cannot read gate definitions {path}: {e}")
    errs = []
    if cfg.get("format") != "thyron.release-gates/1":
        errs.append("format must be thyron.release-gates/1")
    defaults = cfg.get("defaults") or {}
    roles = cfg.get("roles") or {}
    suites = cfg.get("suites") or {}
    evidence = cfg.get("evidence") or {}
    gates = cfg.get("gates") or []
    registers = cfg.get("findings_registers") or {}
    for fid, f in registers.items():
        where = f"findings register {fid}"
        if not isinstance(f.get("path"), str) or not f["path"] or os.path.isabs(f["path"]) or ".." in f["path"].split("/"):
            errs.append(f"{where}: path must be relative to the release folder")
        if not isinstance(f.get("title"), str) or not f["title"]:
            errs.append(f"{where}: title is required")
        sev = f.get("blocking_severities")
        if not isinstance(sev, list) or not sev or any(x not in pentest_register.SEVERITIES for x in sev):
            errs.append(f"{where}: blocking_severities must list severities")
        sla = f.get("sla_days")
        if not isinstance(sla, dict) or any(k not in pentest_register.SEVERITIES or not isinstance(v, int) or v < 1 for k, v in sla.items()) \
                or not all(x in sla for x in (sev or [])):
            errs.append(f"{where}: sla_days must give whole days for every blocking severity")
        for k in ("retest_days", "max_test_age_days"):
            if not isinstance(f.get(k), int) or f[k] < 1:
                errs.append(f"{where}: {k} must be a positive number of days")
    if not isinstance(defaults.get("max_age_days"), int) or defaults["max_age_days"] < 1:
        errs.append("defaults.max_age_days must be a positive integer")
    if not isinstance(defaults.get("must_postdate_commit"), bool):
        errs.append("defaults.must_postdate_commit must be true or false")
    for sid, s in suites.items():
        where = f"suite {sid}"
        if not SUITE_ID_RE.match(sid):
            errs.append(f"{where}: bad id")
        steps = s.get("steps")
        if not isinstance(steps, list) or not steps or not all(isinstance(x, list) and x and all(isinstance(a, str) for a in x) for x in steps):
            errs.append(f"{where}: steps must be a non-empty list of argument lists")
        count = s.get("count") or {}
        if not (("ok_line" in count) ^ ("ok_capture" in count)):
            errs.append(f"{where}: count needs exactly one of ok_line or ok_capture")
        for key in ("ok_line", "fail_line", "ok_capture", "fail_capture"):
            if key in count:
                _compile(count[key], f"{where} count.{key}", errs)
        if "success_marker" not in s:
            errs.append(f"{where}: success_marker is required")
        else:
            _compile(s["success_marker"], f"{where} success_marker", errs)
        for p in s.get("required_output", []):
            _compile(p, f"{where} required_output", errs)
        if not isinstance(s.get("min_ok"), int) or s["min_ok"] < 1:
            errs.append(f"{where}: min_ok must be at least 1 (a suite that ran nothing is not evidence)")
        for a in s.get("after", []):
            if a not in suites:
                errs.append(f"{where}: after names unknown suite {a}")
    for eid, e in evidence.items():
        where = f"evidence {eid}"
        if e.get("kind") not in KINDS:
            errs.append(f"{where}: kind must be one of {KINDS}")
        if e.get("per") not in PER_VALUES:
            errs.append(f"{where}: per must be one of {PER_VALUES}")
        ar = e.get("approver_roles")
        if not isinstance(ar, list) or not ar:
            errs.append(f"{where}: approver_roles must list at least one role")
        else:
            for r in ar:
                if r not in roles:
                    errs.append(f"{where}: unknown approver role {r}")
        for m in e.get("measurements", []):
            if not isinstance(m.get("name"), str) or m.get("op") not in OPS or "value" not in m:
                errs.append(f"{where}: measurement needs name, op ({', '.join(OPS)}) and value")
        if e.get("kind") == "measurement" and not e.get("measurements"):
            errs.append(f"{where}: a measurement needs at least one threshold")
    seen = []
    for g in gates:
        gid = g.get("id")
        where = f"gate {gid}"
        if not isinstance(gid, str) or not gid or gid in seen:
            errs.append(f"{where}: missing or duplicate id")
        if not g.get("title"):
            errs.append(f"{where}: title is required")
        reqs = g.get("requires")
        if not isinstance(reqs, list) or not reqs:
            errs.append(f"{where}: requires at least one piece of evidence (a gate cannot pass on nothing)")
            reqs = []
        for r in reqs:
            kinds = [k for k in ("suite", "evidence", "gate", "findings_register") if k in r]
            if len(kinds) != 1:
                errs.append(f"{where}: each requirement names exactly one suite, evidence, gate or findings register")
                continue
            k = kinds[0]
            if k == "findings_register" and r["findings_register"] not in registers:
                errs.append(f"{where}: unknown findings register {r['findings_register']}")
            if k == "suite" and r["suite"] not in suites:
                errs.append(f"{where}: unknown suite {r['suite']}")
            if k == "evidence" and r["evidence"] not in evidence:
                errs.append(f"{where}: unknown evidence {r['evidence']}")
            if k == "gate" and r["gate"] not in seen:
                errs.append(f"{where}: gate {r['gate']} must be defined before it")
            for p in r.get("require_output", []):
                _compile(p, f"{where} require_output", errs)
        seen.append(gid)
    if not gates:
        errs.append("no gates defined")
    if errs:
        raise ConfigError("invalid gate definitions:\n  " + "\n  ".join(errs))
    return cfg


def _compile(pattern, where, errs):
    try:
        return re.compile(pattern, re.M)
    except (re.error, TypeError) as e:
        errs.append(f"{where}: bad pattern {pattern!r}: {e}")
        return None


# ----------------------------------------------------------------- scope
def parse_scope(jurisdictions_arg, platforms_arg, scope_file):
    """Launch jurisdictions and the platforms offered in each."""
    scope = {}
    if scope_file:
        try:
            scope = read_json(scope_file)
        except (OSError, ValueError) as e:
            raise ConfigError(f"cannot read scope file {scope_file}: {e}")
    jur = [j.strip() for j in jurisdictions_arg.split(",") if j.strip()] if jurisdictions_arg else list(scope.get("jurisdictions") or [])
    if not jur:
        raise ConfigError("name the launch jurisdictions (--jurisdictions or the scope file): a release is evaluated for its target jurisdictions")
    for j in jur:
        if not isinstance(j, str) or not JURISDICTION_RE.match(j):
            raise ConfigError(f"bad jurisdiction code {j!r} (ISO 3166-1 alpha-2, optionally with a subdivision, e.g. GH or US-CA)")
    if len(set(jur)) != len(jur):
        raise ConfigError("a jurisdiction is listed twice")
    platforms = {}
    if platforms_arg:
        plist = [p.strip() for p in platforms_arg.split(",") if p.strip()]
        platforms = {j: list(plist) for j in jur}
    elif isinstance(scope.get("platforms"), dict):
        platforms = {j: list(scope["platforms"].get(j) or []) for j in jur}
        for j in scope["platforms"]:
            if j not in jur:
                raise ConfigError(f"the scope file lists platforms for {j}, which is not a launch jurisdiction")
    elif isinstance(scope.get("platforms"), list):
        platforms = {j: list(scope["platforms"]) for j in jur}
    else:
        platforms = {j: [] for j in jur}
    for j, plist in platforms.items():
        for p in plist:
            if not isinstance(p, str) or not PLATFORM_RE.match(p):
                raise ConfigError(f"bad platform code {p!r} for {j}")
        if len(set(plist)) != len(plist):
            raise ConfigError(f"a platform is listed twice for {j}")
    return jur, platforms


# ----------------------------------------------------------------- suites
def _counts(spec, text):
    count = spec["count"]
    if "ok_line" in count:
        ok = len(re.findall(count["ok_line"], text, re.M))
    else:
        ok = sum(int(x) for x in re.findall(count["ok_capture"], text, re.M))
    fail = 0
    if "fail_line" in count:
        fail = len(re.findall(count["fail_line"], text, re.M))
    if "fail_capture" in count:
        fail += sum(int(x) for x in re.findall(count["fail_capture"], text, re.M))
    return ok, fail


def run_suite(sid, spec, ctx):
    """Run a suite now; record its result and full log in the results directory."""
    os.makedirs(ctx.results_dir, exist_ok=True)
    log_path = os.path.join(ctx.results_dir, f"{sid}.log")
    env = dict(os.environ)
    for k, v in (spec.get("env_defaults") or {}).items():
        env.setdefault(k, v)
    started = dt.datetime.now(dt.timezone.utc)
    steps, exit_code, timed_out = [], 0, False
    deadline = time.monotonic() + int(spec.get("timeout_seconds", 3600))
    with open(log_path, "wb") as log:
        for argv in spec["steps"]:
            log.write(("$ " + " ".join(argv) + "\n").encode())
            log.flush()
            t0 = time.monotonic()
            remaining = max(1.0, deadline - time.monotonic())
            try:
                p = subprocess.run(argv, cwd=ctx.repo, env=env, stdout=log, stderr=subprocess.STDOUT, timeout=remaining)
                code = p.returncode
            except subprocess.TimeoutExpired:
                code, timed_out = 124, True
            except OSError as e:
                log.write(f"cannot start {argv[0]}: {e}\n".encode())
                code = 127
            steps.append({"argv": argv, "exit_code": code, "duration_seconds": round(time.monotonic() - t0, 1)})
            log.flush()
            if code != 0:
                exit_code = code
                break
    with open(log_path, "r", encoding="utf-8", errors="replace") as f:
        text = f.read()
    ok, fail = _counts(spec, text)
    result = {
        "format": SUITE_FORMAT,
        "suite": sid,
        "release": ctx.release,
        "commit": ctx.commit,
        "started_at": iso(started),
        "finished_at": iso(dt.datetime.now(dt.timezone.utc)),
        "steps": steps,
        "exit_code": exit_code,
        "timed_out": timed_out,
        "ok_count": ok,
        "failed_count": fail,
        "log_file": f"{sid}.log",
        "log_sha256": sha256_file(log_path),
    }
    with open(os.path.join(ctx.results_dir, f"{sid}.json"), "w", encoding="utf-8") as f:
        json.dump(result, f, indent=2, sort_keys=True)
        f.write("\n")
    return result


def evaluate_suite(sid, spec, ctx, require_output):
    """Decide a suite requirement from its recorded result and log."""
    out = {"type": "suite", "id": sid, "title": spec["title"], "status": MISSING, "reasons": [], "evidence_files": []}
    rpath = os.path.join(ctx.results_dir, f"{sid}.json")
    rel = os.path.relpath(rpath, ctx.release_dir)
    if not os.path.isfile(rpath):
        out["reasons"].append(f"no recorded result ({rel}); run the suite with --run {sid} or record its result")
        return out
    try:
        r = read_json(rpath)
    except (OSError, ValueError) as e:
        out["reasons"].append(f"result file unreadable: {e}")
        return out
    if r.get("format") != SUITE_FORMAT or r.get("suite") != sid:
        out["reasons"].append("result file is not a result of this suite")
        return out
    if r.get("release") != ctx.release:
        out["reasons"].append(f"result was recorded for release {r.get('release')!r}, not {ctx.release}")
        return out
    if r.get("commit") != ctx.commit:
        out["reasons"].append(f"stale: result was recorded for commit {r.get('commit')!r}, not the candidate {ctx.commit}")
        return out
    finished = parse_time(r.get("finished_at"))
    if finished is None:
        out["reasons"].append("result has no valid finished_at")
        return out
    if finished < ctx.commit_date:
        out["reasons"].append(f"stale: finished {iso(finished)}, before the candidate's commit date {iso(ctx.commit_date)}")
        return out
    max_age = ctx.max_age_days if ctx.max_age_days is not None else ctx.cfg["defaults"]["max_age_days"]
    if ctx.now - finished > dt.timedelta(days=max_age):
        out["reasons"].append(f"stale: finished {iso(finished)}, more than {max_age} days ago")
        return out
    if finished > ctx.now + dt.timedelta(minutes=5):
        out["reasons"].append(f"result is dated in the future ({iso(finished)})")
        return out
    log_name = r.get("log_file")
    log_path = inside(ctx.results_dir, log_name) if log_name else None
    if not log_path or not os.path.isfile(log_path):
        out["reasons"].append("the suite's log is missing")
        return out
    digest = sha256_file(log_path)
    if r.get("log_sha256") != digest:
        out["reasons"].append("the suite's log does not match the SHA-256 in its result")
        return out
    out["evidence_files"] = [
        {"path": os.path.relpath(rpath, ctx.release_dir), "sha256": sha256_file(rpath)},
        {"path": os.path.relpath(log_path, ctx.release_dir), "sha256": digest},
    ]
    with open(log_path, "r", encoding="utf-8", errors="replace") as f:
        text = f.read()
    ok, fail = _counts(spec, text)
    out["ok_count"], out["failed_count"] = ok, fail
    problems = []
    if r.get("exit_code") != 0:
        problems.append(f"exit status {r.get('exit_code')}")
    if r.get("timed_out"):
        problems.append("timed out")
    if fail:
        problems.append(f"{fail} failed check(s)")
    if not re.search(spec["success_marker"], text, re.M):
        problems.append("the success line is missing from the log")
    if ok < spec["min_ok"]:
        problems.append(f"{ok} passing checks, fewer than the {spec['min_ok']} expected")
    for p in list(spec.get("required_output", [])) + list(require_output or []):
        if not re.search(p, text, re.M):
            problems.append(f"expected output not found: {p}")
    if problems:
        out["status"] = FAILED
        out["reasons"] = problems
    else:
        out["status"] = PASSED
        out["reasons"] = [f"{ok} checks passed at commit {ctx.commit[:12]}"]
    return out


# ----------------------------------------------------------------- records
def load_records(ctx):
    """Every evidence record in <release>/records/, with parse problems reported."""
    records, problems = [], []
    rdir = os.path.join(ctx.release_dir, "records")
    if not os.path.isdir(rdir):
        return records, problems
    for name in sorted(os.listdir(rdir)):
        if not name.endswith(".json"):
            continue
        path = os.path.join(rdir, name)
        if os.path.islink(path) or not os.path.isfile(path):
            problems.append(f"records/{name}: not a regular file")
            continue
        try:
            rec = read_json(path)
        except (OSError, ValueError) as e:
            problems.append(f"records/{name}: unreadable: {e}")
            continue
        if not isinstance(rec, dict) or rec.get("format") != EVIDENCE_FORMAT:
            problems.append(f"records/{name}: not a {EVIDENCE_FORMAT} record")
            continue
        records.append((path, rec))
    return records, problems


def units_for(espec, ctx):
    per = espec["per"]
    if per == "release":
        return [("release", {})]
    if per == "jurisdiction":
        return [(j, {"jurisdiction": j}) for j in ctx.jurisdictions]
    units = []
    for j in ctx.jurisdictions:
        plist = ctx.platforms.get(j) or []
        if not plist:
            units.append((f"?:{j}", {"jurisdiction": j, "platform": None}))
        for p in plist:
            units.append((f"{p}:{j}", {"jurisdiction": j, "platform": p}))
    return units


def covers(rec, per, unit):
    scope = rec.get("scope") or {}
    if not isinstance(scope, dict):
        return False
    js = scope.get("jurisdictions")
    jlist = js if isinstance(js, list) else ([scope["jurisdiction"]] if isinstance(scope.get("jurisdiction"), str) else [])
    if per == "release":
        return True
    if per == "jurisdiction":
        return unit["jurisdiction"] in jlist
    return unit["platform"] is not None and scope.get("platform") == unit["platform"] and unit["jurisdiction"] in jlist


def evaluate_record(path, rec, eid, espec, ctx):
    """(status, reasons, evidence_files, date) for one record."""
    reasons, files = [], []
    rel = os.path.relpath(path, ctx.release_dir)
    files.append({"path": rel, "sha256": sha256_file(path)})
    invalid = []
    if rec.get("release") != ctx.release:
        invalid.append(f"recorded for release {rec.get('release')!r}, not {ctx.release}")
    date = parse_time(rec.get("date"))
    if date is None:
        invalid.append("no valid date")
    elif date > ctx.now + dt.timedelta(days=1):
        invalid.append(f"dated in the future ({rec.get('date')})")
    ref = rec.get("reference")
    if not isinstance(ref, str) or not ref.strip():
        invalid.append("no reference (report, ticket or document number)")
    approver = rec.get("approver")
    if not isinstance(approver, dict) or not isinstance(approver.get("name"), str) or not approver["name"].strip():
        invalid.append("no approver: a sign-off needs the name of the person who approved it")
    elif approver.get("role") not in espec["approver_roles"]:
        invalid.append(f"approver role {approver.get('role')!r} may not sign this; allowed: {', '.join(espec['approver_roles'])}")
    if espec.get("separate_preparer"):
        prep = rec.get("prepared_by")
        if not isinstance(prep, dict) or not isinstance(prep.get("name"), str) or not prep["name"].strip():
            invalid.append("no prepared_by: this evidence needs a preparer separate from the approver")
        elif isinstance(approver, dict) and isinstance(approver.get("name"), str) and prep["name"].strip().casefold() == approver["name"].strip().casefold():
            invalid.append("the approver also prepared the evidence; a second person must approve it")
    outcome = rec.get("outcome")
    if outcome not in (PASSED, FAILED):
        invalid.append("outcome must be passed or failed")
    docs = rec.get("documents") or []
    if not isinstance(docs, list):
        invalid.append("documents must be a list")
        docs = []
    for d in docs:
        p = inside(ctx.release_dir, d.get("path")) if isinstance(d, dict) else None
        if not p:
            invalid.append(f"document path {d!r} must be relative and inside the release folder")
            continue
        if not os.path.isfile(p) or os.path.islink(p):
            invalid.append(f"document {d.get('path')} is missing")
            continue
        digest = sha256_file(p)
        if not isinstance(d.get("sha256"), str) or d["sha256"].lower() != digest:
            invalid.append(f"document {d.get('path')} does not match its SHA-256")
            continue
        files.append({"path": os.path.relpath(p, ctx.release_dir), "sha256": digest})
    if len(docs) < espec.get("min_documents", 0):
        invalid.append(f"at least {espec['min_documents']} supporting document(s) required")
    measured = rec.get("measurements") or {}
    breaches = []
    if not isinstance(measured, dict):
        invalid.append("measurements must be an object")
        measured = {}
    for m in espec.get("measurements", []):
        name, op, want = m["name"], m["op"], m["value"]
        if name not in measured:
            invalid.append(f"measurement {name} is missing")
            continue
        got = measured[name]
        if isinstance(want, bool):
            if not isinstance(got, bool):
                invalid.append(f"measurement {name} must be true or false")
                continue
        elif not is_number(got):
            invalid.append(f"measurement {name} must be a number")
            continue
        if not OPS[op](got, want):
            breaches.append(f"{name} = {json.dumps(got)}, required {op} {json.dumps(want)}")
    if invalid:
        return MISSING, [f"{rel}: invalid: {x}" for x in invalid], files, date
    must_postdate = espec.get("must_postdate_commit", ctx.cfg["defaults"]["must_postdate_commit"])
    max_age = ctx.max_age_days if ctx.max_age_days is not None else espec.get("max_age_days", ctx.cfg["defaults"]["max_age_days"])
    if must_postdate and date < ctx.commit_date.replace(hour=0, minute=0, second=0, microsecond=0):
        return MISSING, [f"{rel}: stale: dated {rec.get('date')}, before the candidate's commit date {iso(ctx.commit_date)}"], files, date
    if ctx.now - date > dt.timedelta(days=max_age):
        return MISSING, [f"{rel}: stale: dated {rec.get('date')}, more than {max_age} days ago"], files, date
    if breaches:
        return FAILED, [f"{rel}: threshold not met: {b}" for b in breaches], files, date
    if outcome == FAILED:
        return FAILED, [f"{rel}: recorded outcome is failed ({ref})"], files, date
    who = approver["name"].strip()
    return PASSED, [f"{rel}: {outcome}, approved by {who} ({approver['role']}) on {rec.get('date')}, reference {ref}"], files, date


def evaluate_evidence(eid, espec, ctx):
    results = []
    for key, unit in units_for(espec, ctx):
        out = {"type": "evidence", "id": eid, "title": espec["title"], "unit": key, "status": MISSING, "reasons": [], "evidence_files": []}
        if espec["per"] == "platform_jurisdiction" and unit.get("platform") is None:
            out["reasons"].append(f"no platforms are declared for {unit['jurisdiction']}; declare the platforms offered there (--platforms or the scope file)")
            results.append(out)
            continue
        matching = [(p, r) for p, r in ctx.records if r.get("evidence") == eid and covers(r, espec["per"], unit)]
        if not matching:
            where = {"release": "this release", "jurisdiction": unit.get("jurisdiction"),
                     "platform_jurisdiction": f"platform {unit.get('platform')} in {unit.get('jurisdiction')}"}[espec["per"]]
            out["reasons"].append(f"no {espec['kind']} record for {where} under records/")
            results.append(out)
            continue
        evaluated = [evaluate_record(p, r, eid, espec, ctx) for p, r in matching]
        epoch = dt.datetime.min.replace(tzinfo=dt.timezone.utc)
        # The most recent record decides; on the same date, failed outranks missing outranks passed.
        evaluated.sort(key=lambda x: ((x[3] or epoch), RANK[x[0]]), reverse=True)
        status, reasons, files, _ = evaluated[0]
        out["status"], out["reasons"], out["evidence_files"] = status, list(reasons), files
        for st, rs, fs, _ in evaluated[1:]:
            out["reasons"].append(f"superseded by a more recent record: {fs[0]['path']} ({st})")
        results.append(out)
    return results


# ----------------------------------------------------------------- findings registers
def evaluate_findings_register(fid, spec, ctx):
    """The penetration test findings register: failed while a blocking finding is past its SLA."""
    out = {"type": "findings_register", "id": fid, "title": spec["title"], "status": MISSING, "reasons": [], "evidence_files": []}
    path = inside(ctx.release_dir, spec["path"])
    if not path or not os.path.isfile(path) or os.path.islink(path):
        out["reasons"].append(f"no findings register at {spec['path']} (format {pentest_register.FORMAT}; tools/release-gates/templates/pentest-findings.template.json)")
        return out
    out["evidence_files"].append({"path": os.path.relpath(path, ctx.release_dir), "sha256": sha256_file(path)})
    try:
        reg = read_json(path)
    except (OSError, ValueError) as e:
        out["reasons"].append(f"{spec['path']}: unreadable: {e}")
        return out
    policy = {k: spec[k] for k in ("blocking_severities", "sla_days", "retest_days", "max_test_age_days", "acceptance_roles", "max_acceptance_days") if k in spec}
    problems = pentest_register.check(reg, ctx.now, policy)
    if problems:
        out["reasons"] += [f"{spec['path']}: invalid: {p}" for p in problems]
        return out
    r = pentest_register.assess(reg, ctx.now, ctx.release, policy)
    if r["blocking"]:
        out["status"] = FAILED
        out["reasons"] += [f"{b['id']} ({b['severity']}) is {b['state'].replace('_', ' ')}: {b['note'] or 'due ' + str(b['due'])}" for b in r["blocking"]]
        return out
    if r["testing"]:
        out["reasons"] += r["testing"]
        return out
    open_ = [f for f in r["findings"] if f["state"] not in ("resolved",)]
    out["status"] = PASSED
    out["reasons"].append(f"latest independent test {r['latest_test']['id']} ended {r['latest_test']['ended_at']}; "
                          f"no {' or '.join(spec['blocking_severities'])} finding past its SLA ({len(open_)} finding(s) open within SLA or accepted)")
    return out


# ----------------------------------------------------------------- gates
def worst(statuses):
    if not statuses:
        return MISSING
    return max(statuses, key=lambda s: RANK[s])


def evaluate(ctx):
    cfg = ctx.cfg
    gate_status = {}
    report_gates = []
    for g in cfg["gates"]:
        reqs = []
        for r in g["requires"]:
            if "suite" in r:
                reqs.append(evaluate_suite(r["suite"], cfg["suites"][r["suite"]], ctx, r.get("require_output")))
            elif "evidence" in r:
                reqs.extend(evaluate_evidence(r["evidence"], cfg["evidence"][r["evidence"]], ctx))
            elif "findings_register" in r:
                reqs.append(evaluate_findings_register(r["findings_register"], cfg["findings_registers"][r["findings_register"]], ctx))
            else:
                dep = r["gate"]
                reqs.append({"type": "gate", "id": dep, "title": next(x["title"] for x in cfg["gates"] if x["id"] == dep),
                             "status": gate_status[dep], "reasons": [f"gate {dep} is {gate_status[dep]}"], "evidence_files": []})
        # Invariant: nothing passes without evidence (a gate dependency carries its own).
        for q in reqs:
            if q["status"] == PASSED and q["type"] != "gate" and not q["evidence_files"]:
                q["status"] = MISSING
                q["reasons"].append("no evidence file: not counted as passed")
        status = worst([q["status"] for q in reqs])
        gate_status[g["id"]] = status
        report_gates.append({"id": g["id"], "title": g["title"], "spec": g.get("spec", ""), "status": status, "requirements": reqs})
    counts = {s: sum(1 for g in report_gates if g["status"] == s) for s in (PASSED, FAILED, MISSING)}
    ready = counts[PASSED] == len(report_gates) and len(report_gates) > 0
    return {
        "format": REPORT_FORMAT,
        "product": "THYRON",
        "release": ctx.release,
        "commit": ctx.commit,
        "commit_date": iso(ctx.commit_date),
        "generated_at": iso(ctx.now),
        "jurisdictions": ctx.jurisdictions,
        "platforms": ctx.platforms,
        "gate_definitions": {"path": os.path.relpath(ctx.gates_path, ctx.repo) if ctx.gates_path.startswith(ctx.repo + os.sep) else os.path.basename(ctx.gates_path),
                             "sha256": sha256_file(ctx.gates_path)},
        "max_age_days_override": ctx.max_age_days,
        "record_problems": ctx.record_problems,
        "overall": "ready" if ready else "not_ready",
        "summary": counts,
        "gates": report_gates,
    }


LABEL = {PASSED: "passed", FAILED: "FAILED", MISSING: "missing evidence"}


def markdown(rep):
    md = []
    md.append(f"# THYRON release readiness: {rep['release']}")
    md.append("")
    md.append(f"- Overall: **{'ready' if rep['overall'] == 'ready' else 'not ready'}**")
    md.append(f"- Candidate commit: `{rep['commit']}` (committed {rep['commit_date']})")
    md.append(f"- Launch jurisdictions: {', '.join(rep['jurisdictions'])}")
    plat = "; ".join(f"{j}: {', '.join(p) if p else 'none declared'}" for j, p in rep["platforms"].items())
    md.append(f"- Platforms: {plat}")
    md.append(f"- Generated: {rep['generated_at']} (UTC)")
    md.append(f"- Gate definitions: `{rep['gate_definitions']['path']}` (SHA-256 `{rep['gate_definitions']['sha256']}`)")
    s = rep["summary"]
    md.append(f"- Gates: {s[PASSED]} passed, {s[FAILED]} failed, {s[MISSING]} missing evidence")
    md.append("")
    md.append("A gate is passed only when every piece of evidence it requires is present, valid, recent enough and passing.")
    md.append("")
    md.append("| Gate | Title | Status |")
    md.append("|---|---|---|")
    for g in rep["gates"]:
        md.append(f"| {g['id']} | {g['title']} | {LABEL[g['status']]} |")
    md.append("")
    for g in rep["gates"]:
        md.append(f"## {g['id']} {g['title']}: {LABEL[g['status']]}")
        md.append("")
        if g["spec"]:
            md.append(f"Specification: {g['spec']}")
            md.append("")
        for q in g["requirements"]:
            unit = f" [{q['unit']}]" if q.get("unit") and q["unit"] != "release" else ""
            md.append(f"- **{LABEL[q['status']]}**: {q['type']} `{q['id']}`{unit}: {q['title']}")
            for r in q["reasons"]:
                md.append(f"  - {r}")
            for f in q["evidence_files"]:
                md.append(f"  - evidence `{f['path']}` SHA-256 `{f['sha256']}`")
        md.append("")
    if rep["record_problems"]:
        md.append("## Records that could not be read")
        md.append("")
        for p in rep["record_problems"]:
            md.append(f"- {p}")
        md.append("")
    return "\n".join(md)


# ----------------------------------------------------------------- main
class Context:
    pass


def git(repo, *args):
    p = subprocess.run(["git", "-C", repo, *args], capture_output=True, text=True)
    if p.returncode != 0:
        raise ConfigError(f"git {' '.join(args)} failed: {p.stderr.strip()}")
    return p.stdout.strip()


def build_context(argv):
    ap = argparse.ArgumentParser(description="THYRON release-gate runner")
    ap.add_argument("--release", required=True, help="release version, e.g. 1.0.0 or 1.0.0-rc.1")
    ap.add_argument("--jurisdictions", help="launch jurisdictions, comma-separated ISO codes, e.g. US,GH")
    ap.add_argument("--platforms", help="platform codes offered in every launch jurisdiction, comma-separated")
    ap.add_argument("--scope", help="JSON file: {\"jurisdictions\": [...], \"platforms\": {\"<jurisdiction>\": [...]}}")
    ap.add_argument("--gates", default=os.path.join(HERE, "gates.json"))
    ap.add_argument("--repo", default=REPO)
    ap.add_argument("--evidence-dir", default=None, help="default: <repo>/release-evidence")
    ap.add_argument("--out", default=None, help="report directory; default: <evidence-dir>/<release>/report")
    ap.add_argument("--run", default="none", help="suites to run now: none, all, or a comma-separated list")
    ap.add_argument("--commit", help="candidate commit; default: HEAD of --repo")
    ap.add_argument("--commit-date", help="candidate commit date (ISO 8601); default: from git")
    ap.add_argument("--at", help="evaluation time (ISO 8601, UTC); default: now")
    ap.add_argument("--max-age-days", type=int, help="override every evidence item's maximum age")
    a = ap.parse_args(argv)
    ctx = Context()
    if not RELEASE_RE.match(a.release):
        raise ConfigError(f"bad release {a.release!r}: use semantic versioning, e.g. 1.0.0 or 1.0.0-rc.1")
    ctx.release = a.release
    ctx.repo = os.path.abspath(a.repo)
    ctx.gates_path = os.path.abspath(a.gates)
    ctx.cfg = load_config(ctx.gates_path)
    ctx.jurisdictions, ctx.platforms = parse_scope(a.jurisdictions, a.platforms, a.scope)
    evidence_root = os.path.abspath(a.evidence_dir or os.path.join(ctx.repo, "release-evidence"))
    ctx.release_dir = os.path.join(evidence_root, ctx.release)
    ctx.results_dir = os.path.join(ctx.release_dir, "suites")
    ctx.out_dir = os.path.abspath(a.out or os.path.join(ctx.release_dir, "report"))
    ctx.commit = a.commit or git(ctx.repo, "rev-parse", "HEAD")
    if not re.fullmatch(r"[0-9a-f]{40}", ctx.commit):
        raise ConfigError("the candidate commit must be a full 40-character commit id")
    cd = a.commit_date or git(ctx.repo, "show", "-s", "--format=%cI", ctx.commit)
    ctx.commit_date = parse_time(cd)
    if ctx.commit_date is None:
        raise ConfigError(f"bad commit date {cd!r}")
    ctx.now = parse_time(a.at) if a.at else dt.datetime.now(dt.timezone.utc).replace(microsecond=0)
    if ctx.now is None:
        raise ConfigError(f"bad --at time {a.at!r}")
    if a.max_age_days is not None and a.max_age_days < 1:
        raise ConfigError("--max-age-days must be at least 1")
    ctx.max_age_days = a.max_age_days
    suites = ctx.cfg["suites"]
    if a.run == "none":
        ctx.run = []
    elif a.run == "all":
        ctx.run = list(suites)
    else:
        ctx.run = [s.strip() for s in a.run.split(",") if s.strip()]
        for s in ctx.run:
            if s not in suites:
                raise ConfigError(f"unknown suite {s}; known: {', '.join(suites)}")
    return ctx


def order_suites(names, suites):
    """Run order: a suite runs after the suites it names in 'after', when they are also run."""
    done, out = set(), []

    def visit(n, stack):
        if n in done:
            return
        if n in stack:
            raise ConfigError(f"suites depend on each other in a cycle at {n}")
        for d in suites[n].get("after", []):
            if d in names:
                visit(d, stack | {n})
        done.add(n)
        out.append(n)

    for n in names:
        visit(n, set())
    return out


def main(argv=None):
    try:
        ctx = build_context(sys.argv[1:] if argv is None else argv)
        for sid in order_suites(ctx.run, ctx.cfg["suites"]):
            print(f"running suite {sid} ...", file=sys.stderr, flush=True)
            r = run_suite(sid, ctx.cfg["suites"][sid], ctx)
            print(f"suite {sid}: exit {r['exit_code']}, {r['ok_count']} ok, {r['failed_count']} failed", file=sys.stderr, flush=True)
        ctx.records, ctx.record_problems = load_records(ctx)
        rep = evaluate(ctx)
    except ConfigError as e:
        print(f"release-gates: {e}", file=sys.stderr)
        return 2
    os.makedirs(ctx.out_dir, exist_ok=True)
    jpath = os.path.join(ctx.out_dir, "release-readiness.json")
    mpath = os.path.join(ctx.out_dir, "release-readiness.md")
    with open(jpath, "w", encoding="utf-8") as f:
        json.dump(rep, f, indent=2, sort_keys=True, ensure_ascii=False)
        f.write("\n")
    with open(mpath, "w", encoding="utf-8") as f:
        f.write(markdown(rep) + "\n")
    for g in rep["gates"]:
        print(f"{g['id']:5} {LABEL[g['status']]:17} {g['title']}")
    print(f"overall: {rep['overall']} ({jpath})")
    return 0 if rep["overall"] == "ready" else 1


if __name__ == "__main__":
    sys.exit(main())
