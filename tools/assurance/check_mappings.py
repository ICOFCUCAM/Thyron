#!/usr/bin/env python3
"""Checks the certification readiness mappings in docs/certification (M15).

    python3 -I tools/assurance/check_mappings.py [--repo DIR] [--json]

For each scheme mapping (ISO/IEC 27001:2022 Annex A; SOC 2 Trust Services
Criteria): every control or criterion of the scheme appears exactly once,
nothing else is listed, each row has a valid status and provider, and every
control id C-nn it cites exists in docs/legal-review/04-controls-evidence-index.md.
For every Markdown file under docs/certification: each relative link points to
a file that exists, and each #anchor to a heading in it. The control evidence
catalogue (global.control_catalogue, M22 migration 0061) names only controls
that the scheme's mapping lists, with the mapping's title.

Exit status: 0 all checks passed; 1 a check failed; 2 usage error.
Python 3 standard library only.
"""
import argparse
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
CONTROLS_INDEX = "docs/legal-review/04-controls-evidence-index.md"
CERT_DIR = "docs/certification"
STATUSES = ("Built", "Partial", "Specified", "Not covered")
PROVIDERS = ("THYRON", "customer", "partner", "hosting provider")


def _ids(prefix, counts):
    return [f"{prefix}{group}.{n}" for group, count in counts for n in range(1, count + 1)]


SCHEMES = {
    "iso-iec-27001-2022": {
        "file": "docs/certification/iso-iec-27001-2022/README.md",
        "title": "ISO/IEC 27001:2022 Annex A",
        "id": re.compile(r"^A\.[5-8]\.[0-9]+$"),
        # 37 organisational, 8 people, 14 physical, 34 technological controls: 93.
        "ids": _ids("A.", [(5, 37), (6, 8), (7, 14), (8, 34)]),
    },
    "aicpa-soc-2": {
        "file": "docs/certification/aicpa-soc-2/README.md",
        "title": "SOC 2 Trust Services Criteria (2017, points of focus 2022)",
        "id": re.compile(r"^(CC[1-9]|A1|C1|PI1|P[1-8])\.[0-9]+$"),
        "ids": _ids("CC", [(1, 5), (2, 3), (3, 4), (4, 2), (5, 3), (6, 8), (7, 5), (8, 1), (9, 2)])
        + _ids("A", [(1, 3)]) + _ids("C", [(1, 2)]) + _ids("PI", [(1, 5)])
        + _ids("P", [(1, 1), (2, 1), (3, 2), (4, 3), (5, 2), (6, 7), (7, 1), (8, 1)]),
    },
}

LINK = re.compile(r"(?<!!)\[[^\]]*\]\(([^)\s]+)\)")
CONTROL = re.compile(r"C-([0-9]{2})(?:\s*[–-]\s*C-([0-9]{2}))?")


def read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def slug(heading):
    """GitHub's heading anchor: lower case, punctuation removed, spaces to hyphens."""
    s = heading.strip().lower()
    s = re.sub(r"[^\w\- ]", "", s)
    return s.replace(" ", "-")


def anchors(text):
    out, seen = set(), {}
    in_code = False
    for line in text.splitlines():
        if line.startswith("```"):
            in_code = not in_code
        if in_code:
            continue
        m = re.match(r"^#{1,6}\s+(.*?)\s*#*\s*$", line)
        if m:
            base = slug(m.group(1))
            n = seen.get(base, 0)
            seen[base] = n + 1
            out.add(base if n == 0 else f"{base}-{n}")
    return out


def known_controls(repo):
    text = read(os.path.join(repo, CONTROLS_INDEX))
    return set(re.findall(r"^\| (C-[0-9]{2}) \|", text, re.M))


def cited_controls(cell):
    out = []
    for a, b in CONTROL.findall(cell):
        lo, hi = int(a), int(b or a)
        out += [f"C-{n:02d}" for n in range(lo, hi + 1)]
    return out


def check_scheme(repo, sid, spec, controls):
    problems = []
    path = os.path.join(repo, spec["file"])
    if not os.path.isfile(path):
        return [f"{spec['file']}: missing"], {}
    rows = {}
    counts = {s: 0 for s in STATUSES}
    section = None
    for n, line in enumerate(read(path).splitlines(), 1):
        if line.startswith("## "):
            section = line
        # Only the requirements section maps controls; the gaps table may repeat ids.
        if not line.startswith("| ") or not (section or "").startswith("## 3. Requirements"):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if not spec["id"].match(cells[0]):
            continue
        where = f"{spec['file']}:{n} {cells[0]}"
        if cells[0] in rows:
            problems.append(f"{where}: listed twice (first on line {rows[cells[0]]})")
            continue
        rows[cells[0]] = n
        if len(cells) != 7:
            problems.append(f"{where}: a row has 7 columns (requirement, title, controls, other evidence, provided by, status, notes)")
            continue
        _, title, ctrl, _, provided, status, _ = cells
        if not title:
            problems.append(f"{where}: no title")
        if status not in STATUSES:
            problems.append(f"{where}: status {status!r} is not one of {', '.join(STATUSES)}")
        else:
            counts[status] += 1
        providers = [p.strip() for p in provided.split(",")]
        if not provided or any(p not in PROVIDERS for p in providers):
            problems.append(f"{where}: provided by {provided!r}: use {', '.join(PROVIDERS)}")
        for c in cited_controls(ctrl):
            if c not in controls:
                problems.append(f"{where}: control {c} is not in {CONTROLS_INDEX}")
        if status == "Built" and ctrl in ("", "—") and not cells[3]:
            problems.append(f"{where}: Built needs a control or evidence")
    for missing in [i for i in spec["ids"] if i not in rows]:
        problems.append(f"{spec['file']}: {spec['title']} {missing} is not mapped")
    for extra in [i for i in rows if i not in spec["ids"]]:
        problems.append(f"{spec['file']}: {extra} is not a {spec['title']} id")
    return problems, {"mapped": len(rows), "expected": len(spec["ids"]), "status": counts}


def check_links(repo):
    problems, files = [], 0
    root = os.path.join(repo, CERT_DIR)
    cache = {}
    for d, _, names in sorted(os.walk(root)):
        for name in sorted(names):
            if not name.endswith(".md"):
                continue
            files += 1
            path = os.path.join(d, name)
            rel = os.path.relpath(path, repo)
            text = read(path)
            for target in LINK.findall(text):
                if re.match(r"^[a-z]+:", target):
                    continue
                file_part, _, anchor = target.partition("#")
                dest = os.path.normpath(os.path.join(d, file_part)) if file_part else path
                if not os.path.realpath(dest).startswith(os.path.realpath(repo) + os.sep):
                    problems.append(f"{rel}: link {target} leaves the repository")
                    continue
                if not os.path.exists(dest):
                    problems.append(f"{rel}: link {target}: {os.path.relpath(dest, repo)} does not exist")
                    continue
                if anchor and dest.endswith(".md"):
                    if dest not in cache:
                        cache[dest] = anchors(read(dest))
                    if anchor not in cache[dest]:
                        problems.append(f"{rel}: link {target}: no heading #{anchor} in {os.path.relpath(dest, repo)}")
    return problems, files


CATALOGUE_MIGRATION = "database/migrations/0061_control_evidence.sql"
CATALOGUE_SCHEME = {"iso27001_2022": "iso-iec-27001-2022", "soc2_tsc": "aicpa-soc-2"}
CATALOGUE_ROW = re.compile(r"\(\s*'(iso27001_2022|soc2_tsc)',\s*'([^']+)',\s*'((?:[^']|'')+)',\s*'([a-z_]+)'\s*\)")


def mapped_titles(repo, spec):
    """The requirements section's id -> title of one scheme mapping."""
    out, section = {}, None
    path = os.path.join(repo, spec["file"])
    if not os.path.isfile(path):
        return out
    for line in read(path).splitlines():
        if line.startswith("## "):
            section = line
        if line.startswith("| ") and (section or "").startswith("## 3. Requirements"):
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            if len(cells) > 1 and spec["id"].match(cells[0]):
                out.setdefault(cells[0], cells[1])
    return out


def check_catalogue(repo):
    """Each row of the control evidence catalogue names a mapped control with its mapped title."""
    path = os.path.join(repo, CATALOGUE_MIGRATION)
    if not os.path.isfile(path):
        return [], 0
    text = read(path)
    block = text[text.find("INSERT INTO global.control_catalogue"):]
    block = block[:block.find(";")]
    rows = CATALOGUE_ROW.findall(block)
    if not rows:
        return [f"{CATALOGUE_MIGRATION}: no control catalogue rows found"], 0
    titles = {fw: mapped_titles(repo, SCHEMES[sid]) for fw, sid in CATALOGUE_SCHEME.items()}
    problems = []
    for fw, cid, title, _ in rows:
        spec = SCHEMES[CATALOGUE_SCHEME[fw]]
        if cid not in titles[fw]:
            problems.append(f"{CATALOGUE_MIGRATION}: {fw} {cid} is not mapped in {spec['file']}")
        elif title.replace("''", "'") != titles[fw][cid]:
            problems.append(f"{CATALOGUE_MIGRATION}: {fw} {cid} title {title!r} differs from the mapping's {titles[fw][cid]!r}")
    return problems, len(rows)


def run(repo):
    controls = known_controls(repo)
    problems, schemes = [], {}
    for sid, spec in SCHEMES.items():
        p, summary = check_scheme(repo, sid, spec, controls)
        problems += p
        schemes[sid] = summary
    p, files = check_links(repo)
    problems += p
    p, catalogue = check_catalogue(repo)
    problems += p
    return {"problems": problems, "schemes": schemes, "markdown_files": files, "controls_known": len(controls), "catalogue_rows": catalogue}


def main(argv=None):
    ap = argparse.ArgumentParser(description="Check THYRON's certification readiness mappings")
    ap.add_argument("--repo", default=REPO)
    ap.add_argument("--json", action="store_true")
    try:
        a = ap.parse_args(sys.argv[1:] if argv is None else argv)
    except SystemExit as e:
        return 2 if e.code else 0
    r = run(os.path.abspath(a.repo))
    if a.json:
        print(json.dumps(r, indent=2, sort_keys=True))
    else:
        for p in r["problems"]:
            print(f"FAIL {p}")
        for sid, s in r["schemes"].items():
            if s:
                print(f"{sid}: {s['mapped']}/{s['expected']} mapped; " + ", ".join(f"{k} {v}" for k, v in s["status"].items()))
    if r["problems"]:
        return 1
    if not a.json:
        print(f"mapping checks passed: {len(r['schemes'])} schemes, {r['markdown_files']} certification documents, links resolved, "
              f"{r['catalogue_rows']} control evidence catalogue rows mapped")
    return 0


if __name__ == "__main__":
    sys.exit(main())
