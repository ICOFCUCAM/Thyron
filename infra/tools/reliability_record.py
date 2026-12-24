#!/usr/bin/env python3
"""Records one reliability run (M22, migration 0066) in operations.reliability_runs.

  python3 -I infra/tools/reliability_record.py KIND CHECK ENVIRONMENT RESULT STARTED FINISHED [--measure name=number ...]
                                              [--detail TEXT] [--source NAME] [--release VERSION] [--deployment CODE]

Used by the canary analysis, the chaos experiments, the restore test and the
synthetic journeys. The run goes through operations.record_reliability_run
on the reliability login (a member of thyron_reliability only), whose address
and password come from THYRON_RELIABILITY_DATABASE_URL, a secret of the
environment that runs the check: never a literal, never logged. Without it the
run is printed as JSON and not recorded (exit 0), so a check works on a
laptop. Values go to psql as variables, quoted by psql: never interpolated
into the SQL.
"""
import datetime
import json
import os
import re
import subprocess
import sys

KINDS = ("restore_test", "chaos", "synthetic", "canary")
RESULTS = ("passed", "failed", "aborted")
ENVIRONMENTS = ("development", "staging", "production")
SQL = ("SELECT operations.record_reliability_run(:'kind', :'check', :'environment', NULLIF(:'deployment', ''), :'result', "
       ":'started'::timestamptz, :'finished'::timestamptz, :'measurements'::jsonb, NULLIF(:'detail', ''), :'source', NULLIF(:'release', '')) AS id;\n")


class RecordError(Exception):
    pass


# Connection-string parameters and the libpq environment variable each one maps to.
LIBPQ_PARAMS = {"sslmode": "PGSSLMODE", "sslrootcert": "PGSSLROOTCERT", "sslcert": "PGSSLCERT", "sslkey": "PGSSLKEY", "host": "PGHOST",
                "port": "PGPORT", "application_name": "PGAPPNAME", "connect_timeout": "PGCONNECT_TIMEOUT", "options": "PGOPTIONS"}


def libpq_env(url):
    """postgres://user:password@host:port/db?sslmode=... as libpq environment variables."""
    from urllib.parse import parse_qsl, unquote, urlsplit
    u = urlsplit(url)
    if u.scheme not in ("postgres", "postgresql"):
        raise RecordError("THYRON_RELIABILITY_DATABASE_URL must be a postgres:// URL")
    out = {}
    if u.hostname:
        out["PGHOST"] = unquote(u.hostname)
    if u.port:
        out["PGPORT"] = str(u.port)
    if u.username:
        out["PGUSER"] = unquote(u.username)
    if u.password:
        out["PGPASSWORD"] = unquote(u.password)
    if u.path.strip("/"):
        out["PGDATABASE"] = unquote(u.path.lstrip("/"))
    for k, v in parse_qsl(u.query):
        if k not in LIBPQ_PARAMS:
            raise RecordError(f"THYRON_RELIABILITY_DATABASE_URL: unsupported parameter {k}")
        out[LIBPQ_PARAMS[k]] = v
    return out


def iso(t):
    if isinstance(t, (int, float)):
        t = datetime.datetime.fromtimestamp(t, datetime.timezone.utc)
    return t.astimezone(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def record(kind, check, environment, result, started, finished, measurements=None, detail=None, source="infra-tools",
           release=None, deployment=None, env=None, run=subprocess.run):
    """Records the run; returns its id, or None when no database is configured (the run is printed instead)."""
    env = os.environ if env is None else env
    if kind not in KINDS or result not in RESULTS or environment not in ENVIRONMENTS:
        raise RecordError(f"unknown kind, result or environment: {kind} {result} {environment}")
    if not re.match(r"^[a-z][a-z_]{1,40}$", check or ""):
        raise RecordError(f"check name {check!r} is not valid")
    m = {}
    for k, v in (measurements or {}).items():
        if not re.match(r"^[a-z][a-z0-9_]{0,39}$", k) or isinstance(v, bool) or not isinstance(v, (int, float)):
            raise RecordError(f"measurement {k!r} must be a short name with a number")
        m[k] = v
    run_doc = {"kind": kind, "check": check, "environment": environment, "result": result, "started": iso(started), "finished": iso(finished),
               "measurements": m, "detail": (detail or "")[:1000], "source": source, "release": release or "", "deployment": deployment or ""}
    url = env.get("THYRON_RELIABILITY_DATABASE_URL")
    if not url:
        print(json.dumps({"recorded": False, "reason": "THYRON_RELIABILITY_DATABASE_URL is not set", "run": run_doc}))
        return None
    args = ["psql", "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1"]
    for k, v in run_doc.items():
        args += ["-v", f"{k}={json.dumps(v) if k == 'measurements' else v}"]
    # The connection goes to psql in libpq's environment variables only, never on its command line.
    child = {k: v for k, v in env.items() if not k.startswith("PG") and k != "THYRON_RELIABILITY_DATABASE_URL"}
    child.update(libpq_env(url))
    p = run(args, input=SQL, capture_output=True, text=True, env=child)
    if p.returncode != 0:
        # psql's message, without the connection string.
        raise RecordError("recording failed: " + (p.stderr or "").replace(url, "<database>").strip()[:500])
    return (p.stdout or "").strip() or None


def main(argv):
    import argparse
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("kind", choices=KINDS)
    ap.add_argument("check")
    ap.add_argument("environment", choices=ENVIRONMENTS)
    ap.add_argument("result", choices=RESULTS)
    ap.add_argument("started", type=float, help="Unix seconds")
    ap.add_argument("finished", type=float, help="Unix seconds")
    ap.add_argument("--measure", action="append", default=[], metavar="NAME=NUMBER")
    ap.add_argument("--detail")
    ap.add_argument("--source", default="infra-tools")
    ap.add_argument("--release")
    ap.add_argument("--deployment")
    a = ap.parse_args(argv[1:])
    measures = {}
    for x in a.measure:
        k, _, v = x.partition("=")
        try:
            measures[k] = float(v) if "." in v else int(v)
        except ValueError:
            print(f"--measure {x}: not a number", file=sys.stderr)
            return 2
    try:
        rid = record(a.kind, a.check, a.environment, a.result, a.started, a.finished, measures, a.detail, a.source, a.release, a.deployment)
    except RecordError as e:
        print(str(e), file=sys.stderr)
        return 1
    if rid:
        print(rid)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
