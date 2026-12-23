#!/usr/bin/env python3
"""Builds an evidence pack for an ISO/IEC 27001 or SOC 2 readiness review (M15).

    python3 -I tools/assurance/evidence_pack.py build --out DIR [--release V]
        [--evidence-dir release-evidence] [--bundle DIR --trusted-keys FILE --thyron-release CMD]
        [--checks policies,monitoring,mappings] [--at ISO-TIME] [--commit SHA]
    python3 -I tools/assurance/evidence_pack.py verify --pack DIR

`build` writes DIR/thyron-evidence-pack-<release or date>/ with:

  checks/<name>.log        output of each repository check, re-run now
  certification/...        the scheme mappings and the controls evidence index they cite
  release/...              for --release: the release-readiness report, the penetration test
                           findings register and its assessment, as recorded in the evidence folder
  images/verify.log        for --bundle: `thyron-release images verify --bundle` (signed images,
                           digests, SBOM and provenance)
  FOR-PEOPLE.md            what no repository check can prove: every mapped requirement whose
                           status is Partial, Specified or Not covered, with who must provide it
  MANIFEST.json            format thyron.evidence-pack/1: commit, time, each check's exit status,
                           and the SHA-256 and size of every file in the pack

Nothing is marked as met: the pack is evidence for an assessor, who decides.
Missing evidence is recorded as missing, never left out. `verify` recomputes
every hash in the manifest and lists files added, removed or changed.

Exit status: 0 built (checks may have failed: see the manifest) or verified;
1 verification failed; 2 usage error. Python 3 standard library only.
"""
import argparse
import datetime as dt
import hashlib
import json
import os
import re
import shlex
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(REPO, "tools", "release-gates"))
import check_mappings  # noqa: E402
import pentest_register  # noqa: E402

FORMAT = "thyron.evidence-pack/1"
PY = [sys.executable, "-I"]
CHECKS = {
    "policies": {"title": "Infrastructure policy rules K1-K20, T1-T10", "argv": PY + ["infra/tools/check_policies.py"]},
    "monitoring": {"title": "Monitoring configuration (alerts, runbooks, SLOs)", "argv": PY + ["infra/monitoring/check_monitoring.py"]},
    "mappings": {"title": "Certification readiness mappings", "argv": PY + ["tools/assurance/check_mappings.py"]},
}
DEFAULT_CHECKS = ("policies", "monitoring", "mappings")
REGISTER = "security/pentest-findings.json"
SEMVER = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z][0-9A-Za-z.-]*)?$")


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def copy(src, dst):
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    shutil.copyfile(src, dst)


def run_check(argv, repo, log):
    try:
        p = subprocess.run(argv, cwd=repo, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=900)
        out, code = p.stdout.decode("utf-8", "replace"), p.returncode
    except (OSError, subprocess.TimeoutExpired) as e:
        out, code = f"could not run: {e}\n", None
    write(log, f"$ {' '.join(shlex.quote(a) for a in argv)}\n{out}")
    return code


def git_commit(repo):
    try:
        p = subprocess.run(["git", "rev-parse", "HEAD"], cwd=repo, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=30)
        sha = p.stdout.decode().strip()
        return sha if re.fullmatch(r"[0-9a-f]{40}", sha) else None
    except OSError:
        return None


def for_people(repo):
    """Every mapped requirement not Built, per scheme, with who provides it."""
    lines = ["# What people must provide", "",
             "Requirements the repository does not prove, from the readiness mappings in",
             "`docs/certification`. *Partial* rows name their gap in the mapping. This list is",
             "generated; the mappings are the source.", ""]
    for sid, spec in check_mappings.SCHEMES.items():
        path = os.path.join(repo, spec["file"])
        if not os.path.isfile(path):
            continue
        rows, section = [], None
        with open(path, encoding="utf-8") as f:
            for line in f:
                if line.startswith("## "):
                    section = line
                if not line.startswith("| ") or not (section or "").startswith("## 3. Requirements"):
                    continue
                c = [x.strip() for x in line.strip().strip("|").split("|")]
                if len(c) == 7 and spec["id"].match(c[0]) and c[5] != "Built":
                    rows.append(c)
        lines += [f"## {spec['title']}", "", "| Requirement | Title | Provided by | Status | Notes |", "|---|---|---|---|---|"]
        lines += [f"| {c[0]} | {c[1]} | {c[4]} | {c[5]} | {c[6]} |" for c in rows]
        lines.append("")
    return "\n".join(lines)


def build(a):
    repo = os.path.abspath(a.repo)
    at = pentest_register.parse_time(a.at) if a.at else dt.datetime.now(dt.timezone.utc).replace(microsecond=0)
    if at is None:
        print("bad --at time", file=sys.stderr)
        return 2
    if a.release and not SEMVER.match(a.release):
        print("--release must be a semantic version", file=sys.stderr)
        return 2
    names = [n for n in (a.checks.split(",") if a.checks is not None else DEFAULT_CHECKS) if n]
    unknown = [n for n in names if n not in CHECKS]
    if unknown:
        print(f"unknown checks: {', '.join(unknown)} (known: {', '.join(CHECKS)})", file=sys.stderr)
        return 2
    if bool(a.bundle) != bool(a.trusted_keys):
        print("--bundle and --trusted-keys go together", file=sys.stderr)
        return 2
    pack = os.path.join(os.path.abspath(a.out), f"thyron-evidence-pack-{a.release or at.strftime('%Y-%m-%d')}")
    if os.path.exists(pack):
        print(f"{pack} exists; choose another --out", file=sys.stderr)
        return 2
    os.makedirs(pack)
    manifest = {"format": FORMAT, "product": "THYRON", "created_at": at.strftime("%Y-%m-%dT%H:%M:%SZ"),
                "commit": a.commit or git_commit(repo), "release": a.release,
                "notice": "Evidence for an assessor. Nothing in this pack states that a control or scheme is met.",
                "checks": [], "missing": [], "files": []}

    for n in names:
        code = run_check(CHECKS[n]["argv"], repo, os.path.join(pack, "checks", f"{n}.log"))
        manifest["checks"].append({"name": n, "title": CHECKS[n]["title"], "exit_code": code,
                                   "result": "passed" if code == 0 else "failed", "log": f"checks/{n}.log"})

    copy(os.path.join(repo, check_mappings.CONTROLS_INDEX), os.path.join(pack, "certification", "04-controls-evidence-index.md"))
    cert = os.path.join(repo, check_mappings.CERT_DIR)
    for d, _, files in os.walk(cert):
        for f in files:
            if f.endswith(".md"):
                src = os.path.join(d, f)
                copy(src, os.path.join(pack, "certification", os.path.relpath(src, cert)))
    mapping = check_mappings.run(repo)
    manifest["mappings"] = mapping["schemes"]

    if a.release:
        rel = os.path.join(os.path.abspath(a.evidence_dir), a.release)
        for name in ("release-readiness.json", "release-readiness.md"):
            src = os.path.join(rel, "report", name)
            if os.path.isfile(src):
                copy(src, os.path.join(pack, "release", name))
            else:
                manifest["missing"].append(f"release-readiness report report/{name} for {a.release} (run tools/release-gates)")
        reg_path = os.path.join(rel, REGISTER)
        if os.path.isfile(reg_path) and not os.path.islink(reg_path):
            copy(reg_path, os.path.join(pack, "release", "pentest-findings.json"))
            try:
                with open(reg_path, encoding="utf-8") as f:
                    reg = json.load(f)
                problems = pentest_register.check(reg, at)
                result = {"valid": not problems, "problems": problems}
                if not problems:
                    result.update(pentest_register.assess(reg, at, a.release))
            except (OSError, ValueError) as e:
                result = {"valid": False, "problems": [f"unreadable: {e}"]}
            write(os.path.join(pack, "release", "pentest-assessment.json"), json.dumps(result, indent=2, sort_keys=True) + "\n")
        else:
            manifest["missing"].append(f"penetration test findings register {REGISTER} for {a.release}")

    if a.bundle:
        argv = shlex.split(a.thyron_release) + ["images", "verify", "--bundle", os.path.abspath(a.bundle), "--trusted-keys", os.path.abspath(a.trusted_keys)]
        code = run_check(argv, repo, os.path.join(pack, "images", "verify.log"))
        manifest["checks"].append({"name": "images", "title": "Signed images in the release bundle (digest, signature, SBOM, provenance)",
                                   "exit_code": code, "result": "passed" if code == 0 else "failed", "log": "images/verify.log"})
    else:
        manifest["missing"].append("signed image verification of a release bundle (give --bundle and --trusted-keys)")

    write(os.path.join(pack, "FOR-PEOPLE.md"), for_people(repo))
    for d, _, files in os.walk(pack):
        for f in sorted(files):
            p = os.path.join(d, f)
            manifest["files"].append({"path": os.path.relpath(p, pack).replace(os.sep, "/"), "sha256": sha256_file(p), "size": os.path.getsize(p)})
    manifest["files"].sort(key=lambda x: x["path"])
    write(os.path.join(pack, "MANIFEST.json"), json.dumps(manifest, indent=2, sort_keys=True) + "\n")
    failed = [c["name"] for c in manifest["checks"] if c["result"] != "passed"]
    print(f"evidence pack written: {pack}")
    print(f"  {len(manifest['files'])} files; checks passed: {len(manifest['checks']) - len(failed)}/{len(manifest['checks'])}"
          + (f"; failed: {', '.join(failed)}" if failed else ""))
    for m in manifest["missing"]:
        print(f"  missing: {m}")
    return 0


def verify(a):
    pack = os.path.abspath(a.pack)
    try:
        with open(os.path.join(pack, "MANIFEST.json"), encoding="utf-8") as f:
            manifest = json.load(f)
    except (OSError, ValueError) as e:
        print(f"INVALID: cannot read MANIFEST.json: {e}")
        return 1
    if manifest.get("format") != FORMAT:
        print(f"INVALID: not a {FORMAT} pack")
        return 1
    problems, listed = [], set()
    for e in manifest.get("files", []):
        listed.add(e["path"])
        p = os.path.join(pack, e["path"])
        if not os.path.isfile(p):
            problems.append(f"{e['path']}: missing")
        elif sha256_file(p) != e["sha256"]:
            problems.append(f"{e['path']}: changed")
    for d, _, files in os.walk(pack):
        for f in files:
            rel = os.path.relpath(os.path.join(d, f), pack).replace(os.sep, "/")
            if rel != "MANIFEST.json" and rel not in listed:
                problems.append(f"{rel}: not in the manifest")
    if problems:
        print("INVALID evidence pack:\n  - " + "\n  - ".join(sorted(problems)))
        return 1
    print(f"VALID evidence pack: {len(listed)} files, commit {manifest.get('commit') or 'unknown'}, created {manifest.get('created_at')}")
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description="THYRON assurance evidence pack")
    sub = ap.add_subparsers(dest="cmd")
    b = sub.add_parser("build")
    b.add_argument("--out", required=True)
    b.add_argument("--repo", default=REPO)
    b.add_argument("--release")
    b.add_argument("--evidence-dir", default=os.path.join(REPO, "release-evidence"))
    b.add_argument("--bundle")
    b.add_argument("--trusted-keys")
    b.add_argument("--thyron-release", default="node packages/release-tools/dist/cli.js",
                   help="command that runs thyron-release (default: the built CLI in this repository)")
    b.add_argument("--checks", help=f"comma-separated subset of {', '.join(CHECKS)}; default all")
    b.add_argument("--at")
    b.add_argument("--commit")
    v = sub.add_parser("verify")
    v.add_argument("--pack", required=True)
    try:
        a = ap.parse_args(sys.argv[1:] if argv is None else argv)
    except SystemExit as e:
        return 2 if e.code else 0
    if a.cmd == "build":
        return build(a)
    if a.cmd == "verify":
        return verify(a)
    ap.print_usage(sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
