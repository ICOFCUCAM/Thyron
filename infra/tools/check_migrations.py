#!/usr/bin/env python3
"""Zero-downtime migration check (M22, expand/contract; specification 23).

Run from anywhere:  python3 -I infra/tools/check_migrations.py [MIGRATION ...]
With no arguments every migration in database/migrations after the baseline
is checked. Exit status 0 when nothing destructive is unmarked; 1 with one
line per finding; 2 on a usage error.

During a rolling update the previous release keeps running against the
migrated database, so a migration only *expands* the schema: it adds. A
statement that removes or rewrites what the running release still uses is a
*contract* step and belongs in a later release, once no running code needs
it. This check flags such statements:

  DROP TABLE | SCHEMA | VIEW | MATERIALIZED VIEW | TYPE | DOMAIN | SEQUENCE
  ALTER TABLE ... DROP COLUMN            ALTER TABLE ... RENAME (TO | COLUMN)
  ALTER [TABLE ...] ALTER COLUMN ... TYPE | SET DATA TYPE
  ALTER [TABLE ...] ALTER COLUMN ... SET NOT NULL
  ALTER TYPE ... RENAME VALUE            ALTER SCHEMA ... RENAME
  TRUNCATE                               DELETE FROM ... without WHERE

unless the statement carries the explicit marker, on its first line or on
the comment line directly above it:

  -- thyron:destructive <reason, at least ten characters>

for example "-- thyron:destructive contract step of 0061: no release since 1.4 reads column x".

Function and DO bodies (dollar-quoted) are not inspected: they run later, or
build statements this check cannot see; review them by hand. Policies,
indexes, triggers, functions and constraints may be dropped and recreated
without a marker: they hold no data and are replaced in the same migration.

Migrations up to and including BASELINE were applied before the check
existed and are not re-examined.
"""
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
MIGRATIONS = os.path.join(ROOT, "database", "migrations")
BASELINE = 56
MARKER = re.compile(r"--\s*thyron:destructive\b[ \t]*(.*)$", re.I)

RULES = [
    ("drop", re.compile(r"^\s*DROP\s+(TABLE|SCHEMA|VIEW|MATERIALIZED\s+VIEW|TYPE|DOMAIN|SEQUENCE)\b", re.I | re.S)),
    ("drop column", re.compile(r"^\s*ALTER\s+TABLE\b.*\bDROP\s+(COLUMN\s+)?(?!CONSTRAINT\b|DEFAULT\b|NOT\s+NULL\b|IDENTITY\b|EXPRESSION\b)\w", re.I | re.S)),
    ("rename", re.compile(r"^\s*ALTER\s+(TABLE|SCHEMA|VIEW|MATERIALIZED\s+VIEW|SEQUENCE)\b.*\bRENAME\b", re.I | re.S)),
    ("rename value", re.compile(r"^\s*ALTER\s+TYPE\b.*\bRENAME\s+VALUE\b", re.I | re.S)),
    ("column type", re.compile(r"^\s*ALTER\s+TABLE\b.*\bALTER\s+(COLUMN\s+)?\w+\s+(SET\s+DATA\s+)?TYPE\b", re.I | re.S)),
    ("set not null", re.compile(r"^\s*ALTER\s+TABLE\b.*\bALTER\s+(COLUMN\s+)?\w+\s+SET\s+NOT\s+NULL\b", re.I | re.S)),
    ("truncate", re.compile(r"^\s*TRUNCATE\b", re.I)),
]
DELETE = re.compile(r"^\s*DELETE\s+FROM\b", re.I)
WHERE = re.compile(r"\bWHERE\b", re.I)


def number_of(path):
    m = re.match(r"^(\d{4})_", os.path.basename(path))
    return int(m.group(1)) if m else None


def statements(text):
    """(first line number, statement text, the line before it) for each top-level statement; dollar-quoted bodies blanked."""
    out, buf, start, i, line = [], [], None, 0, 1
    n = len(text)
    quote = None
    while i < n:
        ch = text[i]
        if quote is None:
            if text.startswith("--", i):
                j = text.find("\n", i)
                j = n if j < 0 else j
                buf.append(text[i:j])
                i = j
                continue
            if text.startswith("/*", i):
                j = text.find("*/", i + 2)
                j = n if j < 0 else j + 2
                seg = text[i:j]
                line += seg.count("\n")
                buf.append(" " * len(seg.replace("\n", "")) + "\n" * seg.count("\n"))
                i = j
                continue
            m = re.match(r"\$[A-Za-z_]*\$", text[i:])
            if m:
                tag = m.group(0)
                j = text.find(tag, i + len(tag))
                j = n if j < 0 else j + len(tag)
                seg = text[i:j]
                line += seg.count("\n")
                buf.append(" $body$ " + "\n" * seg.count("\n"))
                if start is None:
                    start = line
                i = j
                continue
            if ch == "'":
                j = i + 1
                while j < n:
                    if text[j] == "'" and text.startswith("''", j):
                        j += 2
                        continue
                    if text[j] == "'":
                        break
                    j += 1
                seg = text[i:j + 1]
                line += seg.count("\n")
                buf.append(seg)
                if start is None:
                    start = line
                i = j + 1
                continue
            if ch == ";":
                stmt = "".join(buf)
                if stmt.strip():
                    out.append((start or line, stmt))
                buf, start = [], None
                i += 1
                continue
            if ch == "\n":
                line += 1
            elif not ch.isspace() and start is None:
                start = line
            buf.append(ch)
            i += 1
    if "".join(buf).strip():
        out.append((start or line, "".join(buf)))
    return out


def code_of(stmt):
    """The statement without its comment lines."""
    return "\n".join(re.sub(r"--.*$", "", l) for l in stmt.splitlines()).strip()


def check_file(path):
    with open(path, encoding="utf-8") as f:
        text = f.read()
    lines = text.splitlines()
    findings = []
    for first, stmt in statements(text):
        code = code_of(stmt)
        if not code:
            continue
        kinds = [k for k, rx in RULES if rx.search(code)]
        if DELETE.search(code) and not WHERE.search(code):
            kinds.append("delete without where")
        if not kinds:
            continue
        # The marker: on the statement's first line, or the comment line directly above it.
        here = lines[first - 1] if 0 < first <= len(lines) else ""
        above = lines[first - 2] if first >= 2 else ""
        m = MARKER.search(here) or (MARKER.search(above) if above.strip().startswith("--") else None)
        if m and len(m.group(1).strip()) >= 10:
            continue
        why = "marker without a reason (at least ten characters)" if m else "not marked"
        summary = re.sub(r"\s+", " ", code)[:90]
        findings.append(f"{os.path.relpath(path, ROOT)}:{first}: {', '.join(kinds)} ({why}): {summary}")
    return findings


def main(argv):
    args = argv[1:]
    if any(a.startswith("-") for a in args):
        print(__doc__.split("\n\n")[1], file=sys.stderr)
        return 2
    if args:
        files = args
    else:
        files = sorted(os.path.join(MIGRATIONS, f) for f in os.listdir(MIGRATIONS)
                       if f.endswith(".sql") and (number_of(f) or 0) > BASELINE)
    findings = []
    for f in files:
        if not os.path.isfile(f):
            print(f"no such migration: {f}", file=sys.stderr)
            return 2
        findings += check_file(f)
    for x in findings:
        print(x)
    if findings:
        print(f"{len(findings)} destructive statement(s) without the thyron:destructive marker: split into expand and contract releases, "
              "or mark the contract step with its reason")
        return 1
    print(f"migration check passed: {len(files)} migration(s) after {BASELINE:04d}, nothing destructive unmarked")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
