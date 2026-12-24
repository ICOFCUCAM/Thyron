#!/usr/bin/env python3
"""THYRON's security and privacy pack for procurement (M22 B, review item 209).

    python3 -I tools/assurance/security_pack.py build [--out DIR] [--deployment FILE]
    python3 -I tools/assurance/security_pack.py check [--pack DIR] [--deployment FILE]
    node tools/assurance/render_pack_pdf.mjs [DIR]      # the PDF, from the HTML

`build` writes the pack from the repository's specifications and
configuration: the Markdown (security-and-privacy-pack.md), the same pack as
HTML on the M20 brand (security-and-privacy-pack.html, which the PDF is
printed from), one SVG diagram per deployment model and for the data flows,
and MANIFEST.json (thyron.security-pack/1) with the SHA-256 of every file and
of every fragment it read. Nothing in it depends on the time or the machine,
so the same repository always gives the same bytes: `check` builds again in a
temporary folder and fails (exit 1) when the committed pack differs, which
means a source changed and the pack must be built again.

What it reads, so that the pack says only what the repository shows:
  infra/README.md                    technical modes, location kinds
  infra/k8s/overlays, infra/terraform/deployments, tools/sovereign-install
                                     each reference architecture's overlay and stack
                                     (the build fails if one is missing)
  database/migrations/0061_...sql    control mechanisms and the catalogue
  services/core-api/src/keys/keys.controller.ts
                                     what a customer's key protects and what stays readable
  apps/client-portal/src/messages/en.json
                                     the same lists' wording, as customers read it
  infra/monitoring/rules/*.yaml      security and continuity alerts with their runbooks
  docs/spec/20-non-functional-requirements.md
                                     the security NFRs (NFR-SE)

Sub-processors are those of a deployment's configuration (--deployment, a
thyron.security-pack-deployment/1 file); without one the pack says none is
configured, and never names one. The pack claims no certification, names no
customer and gives no figure that is not in the repository: it says
"evidence for" a control, never that a control is certified or met.

Python 3 standard library only. Exit status: 0 done or current; 1 failed or
out of date; 2 usage error.
"""
import argparse
import hashlib
import html
import json
import os
import re
import shutil
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
DEFAULT_OUT = "docs/security-pack"
FORMAT = "thyron.security-pack/1"
DEPLOYMENT_FORMAT = "thyron.security-pack-deployment/1"
MD_NAME = "security-and-privacy-pack.md"
HTML_NAME = "security-and-privacy-pack.html"
PDF_NAME = "security-and-privacy-pack.pdf"
MODELS = ("shared_regional", "dedicated", "sovereign_national", "air_gapped")
WORDS_NEVER = re.compile(r"\b(certified|certificate holder|compliant with ISO|SOC 2 report attached|guarantee[sd]?)\b", re.I)


class PackError(Exception):
    pass


def read(repo, rel):
    p = os.path.join(repo, rel)
    if not os.path.isfile(p):
        raise PackError(f"{rel}: missing")
    with open(p, encoding="utf-8") as f:
        return f.read()


def sha(b):
    return hashlib.sha256(b if isinstance(b, bytes) else b.encode("utf-8")).hexdigest()


# ---------------------------------------------------------------- sources


class Sources:
    """Each fragment the pack reads, with the hash of exactly what it used."""

    def __init__(self, repo):
        self.repo = repo
        self.used = {}

    def note(self, rel, what, fragment):
        self.used.setdefault(rel, {})[what] = sha(fragment)

    def exists(self, rel):
        if not os.path.exists(os.path.join(self.repo, rel)):
            raise PackError(f"{rel}: the pack refers to it and it does not exist")
        self.used.setdefault(rel, {})["exists"] = "yes"
        return rel


def md_table(text, heading):
    """The first table under a heading of a Markdown file, as rows of cells."""
    i = text.find(heading)
    if i < 0:
        raise PackError(f"no heading {heading!r}")
    rows = []
    for line in text[i:].splitlines()[1:]:
        if line.startswith("#"):
            break
        if line.startswith("|"):
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            if not all(re.fullmatch(r":?-+:?", c) for c in cells):
                rows.append(cells)
        elif rows:
            break
    if len(rows) < 2:
        raise PackError(f"no table under {heading!r}")
    return rows


def technical_modes(src):
    rel = "infra/README.md"
    rows = md_table(read(src.repo, rel), "## Technical modes")
    src.note(rel, "technical modes", json.dumps(rows))
    return rows


def location_kinds(src):
    rel = "infra/README.md"
    rows = md_table(read(src.repo, rel), "## Locations, keys and refusals")
    src.note(rel, "location kinds", json.dumps(rows))
    return rows


def sql_rows(text, table, ncols):
    start = text.find(f"INSERT INTO {table}")
    if start < 0:
        raise PackError(f"no rows for {table}")
    block = text[start:text.find(";\n", start)]
    cell = r"'((?:[^']|'')*)'|(\d+)"
    out = []
    for m in re.finditer(r"\(\s*((?:(?:'(?:[^']|'')*'|\d+)\s*,\s*)+(?:'(?:[^']|'')*'|\d+))\s*\)", block):
        vals = [(a.replace("''", "'") if b == "" else int(b)) for a, b in re.findall(cell, m.group(1))]
        if len(vals) == ncols:
            out.append(vals)
    return out


def control_evidence(src):
    rel = "database/migrations/0061_control_evidence.sql"
    text = read(src.repo, rel)
    mech = sql_rows(text, "global.control_mechanisms", 5)
    cat = sql_rows(text, "global.control_catalogue", 4)
    if not mech or not cat:
        raise PackError(f"{rel}: no mechanisms or catalogue")
    src.note(rel, "control mechanisms", json.dumps(mech))
    src.note(rel, "control catalogue", json.dumps(cat))
    return mech, cat


def key_scope(src):
    rel = "services/core-api/src/keys/keys.controller.ts"
    text = read(src.repo, rel)
    lists = {}
    for name in ("PROTECTED_STORES", "STAYS_READABLE"):
        m = re.search(name + r"\s*=\s*\[([^\]]*)\]", text)
        if not m:
            raise PackError(f"{rel}: no {name}")
        lists[name] = re.findall(r"'([a-z_]+)'", m.group(1))
    src.note(rel, "key protection scope", json.dumps(lists))
    mrel = "apps/client-portal/src/messages/en.json"
    msgs = json.loads(read(src.repo, mrel))
    words = {}
    for kind, prefix in (("PROTECTED_STORES", "app.cmk.store."), ("STAYS_READABLE", "app.cmk.readable.")):
        for code in lists[kind]:
            try:
                words[code] = (msgs[prefix + code].rstrip("."), msgs[prefix + code + ".detail"])
            except KeyError as e:
                raise PackError(f"{mrel}: no wording for {e.args[0]}")
    src.note(mrel, "key protection wording", json.dumps(words, sort_keys=True))
    return lists, words


def _field(chunk, key):
    m = re.search(r"^\s+" + key + r": \"?([^\"\n]*)\"?$", chunk, re.M)
    return m.group(1).strip() if m else ""


def security_alerts(src):
    rules = "infra/monitoring/rules"
    d = os.path.join(src.repo, rules)
    out = []
    for name in sorted(os.listdir(d)):
        if not name.endswith(".yaml"):
            continue
        text = read(src.repo, f"{rules}/{name}")
        for chunk in text.split("- alert: ")[1:]:
            alert = chunk.split("\n", 1)[0].strip()
            sev, team, notify, aid = (_field(chunk, k) for k in ("severity", "team", "notify", "alert_id"))
            summary, runbook = _field(chunk, "summary"), _field(chunk, "runbook_url")
            if not (sev and team and aid and runbook):
                raise PackError(f"{rules}/{name}: alert {alert} lacks severity, team, alert_id or runbook_url")
            if team == "security-on-call" or "security" in notify or name in ("integrity.yaml", "data-protection.yaml"):
                out.append([aid, alert, sev.upper() if sev.startswith("sev") else sev.capitalize(), team, re.sub(r"\{\{[^}]*\}\}", "…", summary), runbook])
    if not out:
        raise PackError(f"{rules}: no security alert found")
    out.sort(key=lambda r: (r[0].split("-")[0], int(r[0].rsplit("-", 1)[1])))
    src.note(rules, "security and continuity alerts", json.dumps(out))
    return out


def security_nfrs(src):
    rel = "docs/spec/20-non-functional-requirements.md"
    rows = []
    for line in read(src.repo, rel).splitlines():
        if line.startswith("| NFR-SE-"):
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            rows.append([cells[0], re.sub(r"\s*\(sources?[^)]*\)", "", cells[1]), cells[3] if len(cells) > 3 else ""])
    if not rows:
        raise PackError(f"{rel}: no NFR-SE rows")
    src.note(rel, "security NFRs", json.dumps(rows))
    return rows


def load_deployment(path):
    """A deployment's configuration for its edition of the pack. Nothing is invented: what is absent is said to be absent."""
    if path is None:
        return None
    with open(path, encoding="utf-8") as f:
        d = json.load(f)
    if not isinstance(d, dict) or d.get("format") != DEPLOYMENT_FORMAT:
        raise PackError(f"{path}: not a {DEPLOYMENT_FORMAT} file")
    allowed = {"format", "name", "model", "subprocessors", "security_contact"}
    extra = set(d) - allowed
    if extra:
        raise PackError(f"{path}: unknown fields {sorted(extra)}")
    if not isinstance(d.get("name"), str) or not d["name"].strip():
        raise PackError(f"{path}: name is required")
    if d.get("model") not in MODELS:
        raise PackError(f"{path}: model must be one of {', '.join(MODELS)}")
    subs = d.get("subprocessors", [])
    if not isinstance(subs, list):
        raise PackError(f"{path}: subprocessors is a list")
    for i, s in enumerate(subs):
        if not isinstance(s, dict) or set(s) - {"name", "purpose", "locations", "data"} or not all(isinstance(s.get(k), str) and s[k].strip() for k in ("name", "purpose")):
            raise PackError(f"{path}: subprocessors[{i}] needs name and purpose (and may give locations, data)")
        if "locations" in s and not (isinstance(s["locations"], list) and all(isinstance(x, str) and x for x in s["locations"])):
            raise PackError(f"{path}: subprocessors[{i}].locations is a list of location codes")
    contact = d.get("security_contact")
    if contact is not None and not (isinstance(contact, str) and re.fullmatch(r"(mailto:[^@\s]+@[^@\s]+|https://\S+)", contact)):
        raise PackError(f"{path}: security_contact is a mailto: or https: URI")
    return d


# ---------------------------------------------------------------- document model
# A pack is a list of blocks; Markdown and HTML are both rendered from it.


def H(level, text, anchor=None):
    return ("h", level, text, anchor)


def P(text):
    return ("p", text)


def UL(*items):
    return ("ul", list(items))


def T(caption, rows):
    return ("table", caption, rows)


def NOTE(text):
    return ("note", text)


def FIG(name, alt, caption):
    return ("fig", name, alt, caption)


INLINE = re.compile(r"`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)]+)\)")


def inline_html(s):
    out, pos = [], 0
    for m in INLINE.finditer(s):
        out.append(html.escape(s[pos:m.start()], quote=False))
        code, bold, text, href = m.groups()
        if code is not None:
            out.append(f'<code dir="ltr">{html.escape(code, quote=False)}</code>')
        elif bold is not None:
            out.append(f"<strong>{html.escape(bold, quote=False)}</strong>")
        else:
            label = re.sub(r"`([^`]+)`", lambda c: f'<code dir="ltr">{c.group(1)}</code>', html.escape(text, quote=False))
            out.append(f'<a href="{html.escape(href)}">{label}</a>')
        pos = m.end()
    out.append(html.escape(s[pos:], quote=False))
    return "".join(out)


def md_cell(s):
    return str(s).replace("|", "\\|").replace("\n", " ")


def render_md(blocks):
    out = []
    for b in blocks:
        k = b[0]
        if k == "h":
            out.append("#" * b[1] + " " + b[2])
        elif k == "p":
            out.append(b[1])
        elif k == "note":
            out.append("> " + b[1])
        elif k == "ul":
            out.append("\n".join("- " + i for i in b[1]))
        elif k == "table":
            rows = b[2]
            lines = [f"*{b[1]}*", "", "| " + " | ".join(md_cell(c) for c in rows[0]) + " |", "|" + "---|" * len(rows[0])]
            lines += ["| " + " | ".join(md_cell(c) for c in r) + " |" for r in rows[1:]]
            out.append("\n".join(lines))
        elif k == "fig":
            out.append(f"![{b[2]}](diagrams/{b[1]}.svg)\n\n*{b[3]}*")
    return "\n\n".join(out) + "\n"


def slug(text):
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


def render_html(blocks, brand, edition):
    body = []
    toc = []
    for b in blocks:
        k = b[0]
        if k == "h":
            a = b[3] or slug(b[2])
            if b[1] == 2:
                toc.append(f'<li><a href="#{a}">{html.escape(b[2])}</a></li>')
            body.append(f'<h{b[1]} id="{a}">{inline_html(b[2])}</h{b[1]}>')
        elif k == "p":
            body.append(f"<p>{inline_html(b[1])}</p>")
        elif k == "note":
            body.append(f'<p class="note" role="note">{inline_html(b[1])}</p>')
        elif k == "ul":
            body.append("<ul>" + "".join(f"<li>{inline_html(i)}</li>" for i in b[1]) + "</ul>")
        elif k == "table":
            rows = b[2]
            head = "".join(f'<th scope="col">{inline_html(str(c))}</th>' for c in rows[0])
            trs = "".join("<tr>" + "".join(f"<td>{inline_html(str(c))}</td>" for c in r) + "</tr>" for r in rows[1:])
            body.append(f"<table><caption>{inline_html(b[1])}</caption><thead><tr>{head}</tr></thead><tbody>{trs}</tbody></table>")
        elif k == "fig":
            body.append(f'<figure><img src="diagrams/{b[1]}.svg" alt="{html.escape(b[2])}"><figcaption>{inline_html(b[3])}</figcaption></figure>')
    p = brand
    css = f"""
:root {{ --ink: {p['ink']}; --text: {p['text']}; --muted: {p['muted']}; --line: {p['line']}; --panel: {p['panel']}; --accent: {p['accent']}; --link: {p['link']}; }}
@page {{ size: A4; margin: 18mm 16mm 20mm; }}
html {{ font-family: 'IBM Plex Sans', 'Noto Sans', system-ui, sans-serif; color: var(--text); font-size: 10.5pt; line-height: 1.5; }}
body {{ margin: 0 auto; max-width: 52rem; padding: 2rem 1.5rem; }}
code {{ font-family: 'IBM Plex Mono', ui-monospace, monospace; font-size: 0.92em; overflow-wrap: anywhere; }}
.cover {{ background: var(--ink); color: #fff; padding: 2.5rem 2rem; border-radius: 12px; margin-bottom: 2rem; break-after: page; }}
.cover h1 {{ font-size: 2rem; margin: 1.5rem 0 0.5rem; font-weight: 600; }}
.cover p {{ color: {p['muted_on_dark']}; margin: 0.25rem 0; }}
.cover .rule {{ inline-size: 4rem; block-size: 4px; background: var(--accent); border-radius: 2px; margin-top: 1.5rem; }}
h2 {{ font-size: 1.35rem; font-weight: 600; margin: 2.2rem 0 0.6rem; padding-block-end: 0.3rem; border-block-end: 2px solid var(--accent); break-after: avoid; }}
h3 {{ font-size: 1.08rem; font-weight: 600; margin: 1.4rem 0 0.4rem; break-after: avoid; }}
a {{ color: var(--link); }}
.note {{ background: var(--panel); border-inline-start: 4px solid var(--accent); padding: 0.75rem 1rem; border-radius: 4px; }}
table {{ border-collapse: collapse; inline-size: 100%; margin: 0.75rem 0 1.25rem; font-size: 0.92em; break-inside: auto; }}
caption {{ text-align: start; font-weight: 600; padding-block-end: 0.35rem; color: var(--muted); }}
th, td {{ border: 1px solid var(--line); padding: 0.35rem 0.5rem; text-align: start; vertical-align: top; }}
th {{ background: var(--panel); font-weight: 600; }}
tr {{ break-inside: avoid; }}
figure {{ margin: 1rem 0 1.5rem; break-inside: avoid; }}
figure img {{ inline-size: 100%; block-size: auto; border: 1px solid var(--line); border-radius: 8px; }}
figcaption {{ color: var(--muted); font-size: 0.9em; margin-top: 0.35rem; }}
nav ol {{ columns: 2; padding-inline-start: 1.2rem; }}
"""
    return f"""<!DOCTYPE html>
<html lang="en" dir="ltr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>THYRON security and privacy pack</title>
<style>{css}</style>
</head>
<body>
<header class="cover">
{brand['logo']}
<h1>Security and privacy pack</h1>
<p>How THYRON protects customers' data, generated from the platform's specifications and configuration.</p>
<p>Edition <code>{edition}</code></p>
<div class="rule"></div>
</header>
<nav aria-label="Contents"><h2 id="contents">Contents</h2><ol>{''.join(toc)}</ol></nav>
<main>
{chr(10).join(body)}
</main>
</body>
</html>
"""


def brand_of(repo, src):
    pal = json.loads(read(repo, "docs/brand/palette.json"))["palette"]
    src.note("docs/brand/palette.json", "palette", json.dumps(pal, sort_keys=True))
    logo = read(repo, "docs/brand/logo/thyron-lockup-on-dark.svg").strip()
    src.note("docs/brand/logo/thyron-lockup-on-dark.svg", "logo", logo)
    return {
        "ink": pal["ink"]["900"], "text": pal["ink"]["900"], "muted": pal["neutral"]["600"], "line": pal["neutral"]["200"],
        "panel": pal["neutral"]["25"], "accent": pal["aurum"]["400"], "link": pal["meridian"]["700"], "muted_on_dark": pal["neutral"]["muted-on-dark"],
        "meridian": pal["meridian"]["600"], "aurum_dark": pal["aurum"]["700"], "neutral100": pal["neutral"]["100"], "logo": logo,
    }


# ---------------------------------------------------------------- diagrams
# Plain SVG, drawn from the same facts as the text; no fonts are embedded and
# every box carries its words as text, so a screen reader and a search find them.


def svg(width, height, title, desc, parts, brand):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" width="{width}" height="{height}" role="img" aria-labelledby="t d">'
            f'<title id="t">{html.escape(title)}</title><desc id="d">{html.escape(desc)}</desc>'
            f'<rect width="{width}" height="{height}" fill="#FFFFFF"/>'
            f'<style>text{{font-family:"IBM Plex Sans","Noto Sans",sans-serif;font-size:13px;fill:{brand["ink"]}}} .h{{font-weight:600;font-size:14px}} .s{{font-size:11.5px;fill:{brand["muted"]}}}</style>'
            + "".join(parts) + "</svg>\n")


def box(x, y, w, h, title, lines, brand, fill=None, stroke=None, dash=False):
    parts = [f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="10" fill="{fill or brand["panel"]}" stroke="{stroke or brand["line"]}" stroke-width="1.5"'
             + (' stroke-dasharray="6 4"' if dash else "") + "/>",
             f'<text class="h" x="{x + 14}" y="{y + 24}">{html.escape(title)}</text>']
    for i, line in enumerate(lines):
        parts.append(f'<text class="s" x="{x + 14}" y="{y + 44 + i * 17}">{html.escape(line)}</text>')
    return "".join(parts)


def arrow(x1, y1, x2, y2, label, brand, both=False):
    mid_x, mid_y = (x1 + x2) / 2, (y1 + y2) / 2
    marker = f'marker-end="url(#a)"' + (' marker-start="url(#a)"' if both else "")
    return (f'<defs><marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">'
            f'<path d="M0 0L10 5L0 10z" fill="{brand["meridian"]}"/></marker></defs>'
            f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{brand["meridian"]}" stroke-width="2" {marker}/>'
            + (f'<text class="s" x="{mid_x + 6}" y="{mid_y - 6}">{html.escape(label)}</text>' if label else ""))


def diagrams(brand):
    b = brand
    out = {}

    def S(*a):
        return svg(*a, b)

    out["data-flows"] = S(900, 420, "Data flows", "Members use the web applications over TLS; the API in the tenant's home-region data plane reads the tenant's database under row-level security, stores files sealed in the evidence store, keeps connection secrets in the credential vault, and asks the key service to unwrap a tenant's data key; staff reach only the control plane, which holds no customer content.", [
        box(20, 30, 200, 90, "Customer members", ["Browsers, OIDC sign-in", "with their organisation"], b),
        box(20, 290, 200, 90, "THYRON staff", ["Staff console, staff IdP,", "just-in-time access only"], b),
        box(300, 20, 300, 260, "Home-region data plane", ["API and workers (one region)", "PostgreSQL: row-level security,", "hash-chained audit", "Evidence store: sealed objects", "Credential vault: sealed secrets", "Search and queues"], b, fill=b["neutral100"]),
        box(300, 300, 300, 90, "Global control plane", ["Countries, deployments, catalogue,", "licences: no customer content"], b),
        box(680, 30, 200, 100, "Key service", ["Customer's key (when chosen)", "wraps the tenant data key"], b, dash=True),
        box(680, 170, 200, 110, "Customer's systems", ["Signed webhooks, SCIM,", "social platforms the customer", "connects (official APIs)"], b),
        arrow(220, 75, 298, 75, "TLS", b, both=True),
        arrow(600, 80, 678, 80, "wrap / unwrap", b, both=True),
        arrow(600, 220, 678, 220, "TLS", b, both=True),
        arrow(220, 335, 298, 345, "TLS", b, both=True),
        arrow(450, 298, 450, 282, "", b),
    ])
    out["shared-regional"] = S(900, 380, "Shared regional deployment", "One THYRON-operated data plane per country region serves that country's tenants, isolated by row-level security; the control plane runs in at least two regions and holds no customer content.", [
        box(20, 30, 260, 130, "Global control plane", ["Two or more regions,", "one writer, replicas", "No customer content"], b),
        box(330, 30, 540, 320, "Country data plane (home region)", ["THYRON operates; one region per country", "Tenants share the cluster and database;", "row-level security isolates each tenant"], b, fill=b["neutral100"]),
        box(360, 150, 230, 90, "Tenant A", ["Rows, files, secrets", "THYRON-managed keys"], b),
        box(610, 150, 230, 90, "Tenant B", ["Rows, files, secrets", "own key if switched on"], b),
        box(360, 255, 480, 75, "Backups", ["Encrypted, to the registered backup location only"], b),
        box(20, 220, 260, 110, "Edge", ["Customers to their home region;", "421 for any other region,", "never retried elsewhere"], b),
        arrow(280, 95, 328, 95, "metadata only", b),
        arrow(280, 275, 328, 275, "", b),
    ])
    out["dedicated"] = S(900, 360, "Dedicated deployment", "THYRON operates an isolated data plane in an account for one customer, in the registered region, with dedicated keys or the customer's own key.", [
        box(20, 30, 260, 130, "Global control plane", ["Licences, catalogue,", "updates", "No customer content"], b),
        box(330, 30, 540, 300, "Dedicated data plane (one customer)", ["THYRON operates, in an account for the customer", "Own cluster, database, storage and vault", "Registered storage, processing, backup,", "access and AI locations, each checked", "against the contract's allowed lists"], b, fill=b["neutral100"]),
        box(360, 200, 230, 100, "Keys", ["THYRON-managed, or the", "customer's key service", "if contracted"], b, dash=True),
        box(610, 200, 230, 100, "Staff access", ["Just-in-time, approved,", "time-bound, audited"], b),
        arrow(280, 95, 328, 95, "licence, updates", b),
    ])
    out["sovereign-national"] = S(900, 380, "Sovereign national deployment", "The customer or a national operator runs the whole data plane in the country with its own keys; THYRON's control plane can reach it only through a one-way private link the customer opens, or not at all.", [
        box(20, 30, 260, 150, "THYRON control plane", ["Catalogue, licences, updates", "Cannot open a connection", "into the national plane"], b),
        box(330, 20, 550, 340, "National data centre or sovereign cloud", ["Operated by the customer or a national operator", "Full data plane: database, storage, vault,", "workers; in-country data, backups and access", "Customer's key service or HSM (required)"], b, fill=b["neutral100"]),
        box(360, 200, 230, 130, "Link agent", ["Opens the private link", "outbound, mutual TLS;", "no ingress"], b),
        box(610, 200, 240, 130, "In-country AI", ["Self-hosted models,", "or AI switched off"], b),
        arrow(358, 265, 282, 120, "outbound only", b),
    ])
    out["air-gapped"] = S(900, 380, "Air-gapped deployment", "No network path to THYRON: signed release bundles and licence files arrive by controlled transfer, are verified on site, and the site runs and is verified without calling home.", [
        box(20, 40, 260, 150, "THYRON release signing", ["Signed release bundles,", "signed licence files and", "cancellation lists"], b),
        box(20, 230, 260, 110, "Controlled transfer", ["Removable media or a", "one-way transfer the", "customer controls"], b, dash=True),
        box(330, 20, 550, 340, "Disconnected site", ["The customer operates everything on site", "Installer verifies every signature first", "Full stack, in-site registry, own keys", "Licence works offline (no call home)", "verify-site report for the customer"], b, fill=b["neutral100"]),
        box(360, 220, 230, 110, "Support", ["Only on site, granted", "and logged by the customer"], b),
        box(610, 220, 240, 110, "AI", ["Self-hosted model pack,", "or AI switched off"], b),
        arrow(150, 190, 150, 228, "", b),
        arrow(280, 285, 328, 285, "offline", b),
    ])
    return out


# ---------------------------------------------------------------- the pack


def build_blocks(src, deployment):
    modes = technical_modes(src)
    locs = location_kinds(src)
    mech, cat = control_evidence(src)
    scope, words = key_scope(src)
    alerts = security_alerts(src)
    nfrs = security_nfrs(src)
    ex = src.exists
    blocks = []
    add = blocks.extend

    add([
        H(1, "THYRON security and privacy pack"),
        NOTE("This pack describes how THYRON is built and run. It is not a certification: THYRON holds no ISO/IEC 27001 "
             "certificate and no SOC 2 report today, and an independent assessor decides whether a control is met. Where the "
             "pack lists evidence, it is evidence **for** a control. It names no customer, and every figure in it is a "
             "requirement or a setting from the repository, not a measurement."),
        P("Generated by `tools/assurance/security_pack.py` from the specifications and configuration it lists under Sources; "
          "`security_pack.py check` proves the committed pack matches them. Questions about a statement here are answered "
          "from the source it cites."),
    ])
    if deployment:
        add([H(2, "This edition"), P(f"Prepared for the deployment **{deployment['name']}** (model: {deployment['model'].replace('_', ' ')}). "
                                      "Sub-processors and the security contact below are those of its configuration.")])
    else:
        add([H(2, "This edition"), P("The general edition. A deployment's own edition is built from its configuration "
                                     "(`--deployment`), which adds its sub-processors and security contact; this edition names none.")])

    add([
        H(2, "Architecture"),
        P("THYRON has two kinds of plane ([specification 10 §2](../spec/10-deployment-infrastructure.md), "
          "[§4.1](../spec/10-deployment-infrastructure.md)):"),
        UL("**The global control plane** holds the registries of countries, national configurations, deployments, the module "
           "catalogue and licences, and the staff console. It holds no customer content and runs in at least two regions.",
           "**Data planes** hold customers' data. Each serves only the tenants whose national environment has its region as the "
           "data region; a request for any other tenant is refused (421) before any of that tenant's data is read.",
           "Inside a data plane: the API and workers, PostgreSQL with row-level security on every tenant-owned table, the "
           "evidence store (objects named by their SHA-256), the credential vault for connection secrets, search and queues."),
        P("Technical deployment modes, as the infrastructure code defines them ([`infra/README.md`](../../infra/README.md)):"),
        T("Technical modes", modes),
    ])

    add([
        H(2, "Data flows"),
        FIG("data-flows", "Data flows between members, staff, the data plane, the control plane, the key service and customers' systems",
            "Every connection is TLS. Staff reach the control plane; customer content stays in the home-region data plane."),
        UL("Members sign in through their organisation's identity provider (OIDC); THYRON staff through a separate staff identity provider.",
           "Customer content is read and written only in the tenant's home-region data plane, under the tenant's row-level security context.",
           "Files (evidence, media, collected content, exports) are stored as objects; with a customer's own key they are sealed "
           "with the tenant's data key before they are written.",
           "Connection secrets for social platforms and integrations stay server-side in the credential vault, never in the browser or in logs (NFR-SE-04).",
           "Outbound to customers' systems: signed webhooks, SCIM and the official APIs of platforms the customer connects. "
           "Nothing is sent to a platform the customer has not connected."),
    ])

    add([H(2, "Sub-processors")])
    subs = (deployment or {}).get("subprocessors", [])
    if subs:
        add([T("Sub-processors as configured for this deployment",
               [["Name", "Purpose", "Locations", "Data"]] + [[s["name"], s["purpose"], ", ".join(s.get("locations", [])) or "not stated", s.get("data", "not stated")] for s in subs]),
             P("Whether each party is a sub-processor or another kind of recipient in a jurisdiction is a question for counsel "
               "([legal review 03 §5](../legal-review/03-cross-jurisdiction-issues.md)).")])
    else:
        add([P("None is configured in this edition. Sub-processors depend on the deployment: its infrastructure provider, the AI "
               "provider if AI is switched on (AI is off by default), its key service and its identity providers. A deployment's "
               "edition lists them from its configuration, and the "
               "[system and data inventory](../legal-review/01-system-and-data-inventory.md) says how each is configured.")])

    add([
        H(2, "Encryption"),
        UL("In transit: TLS on every connection; endpoints that accept TLS below 1.2 are not allowed (NFR-SE-08).",
           "At rest: storage encryption of the database, object storage, backups and the credential vault "
           "([specification 22 §7](../spec/22-data-governance.md)).",
           "Evidence objects are named by the SHA-256 of their content, so integrity can be checked without reading them."),
        H(3, "Customer-managed keys"),
        P("Off by default. Switched on per national environment (`customer_managed_keys`), then enabled per tenant by two "
          "people, with every step audited ([specification 08 §8](../spec/08-security.md)). The key service sits behind an "
          "interface; Vault Transit is the first adapter, and no cloud vendor's key service is a default. The customer's key "
          "(the key-encryption key) wraps a data key per tenant; rotation re-wraps the data key without re-encrypting data. "
          "Revocation deletes the key in the customer's key service: protected data becomes unreadable to everyone, THYRON "
          "staff included, until the customer restores the key from its own backup and a restore is approved."),
        T("Unreadable while a customer's key is revoked", [["Store", "What it holds"]] + [[words[c][0], words[c][1]] for c in scope["PROTECTED_STORES"]]),
        T("Still readable while a customer's key is revoked", [["Data", "Why it stays readable"]] + [[words[c][0], words[c][1]] for c in scope["STAYS_READABLE"]]),
    ])

    add([
        H(2, "Access control"),
        UL("Tenant isolation at the database: row-level security, forced, on every tenant-owned table; application roles never own tables (NFR-SE-02, NFR-SE-03).",
           "Roles per tenant and workspace; every API operation names the roles that may call it ([specification 07](../spec/07-api-contracts.md)).",
           "THYRON staff have no standing access to customer data: just-in-time grants, approved by a second person, time-bound and logged (NFR-SE-09).",
           "Two-person rules for sensitive changes: staff access grants, national configuration changes, customer key operations.",
           "Every action is in a hash-chained audit log the customer can verify (NFR-SE-07)."),
        T("Security requirements (specification 20)", [["Id", "Requirement", "Target"]] + nfrs),
    ])

    add([
        H(2, "Data residency"),
        P("Every deployment records five kinds of location, and the infrastructure code refuses, before anything is created, a "
          "location outside the contract's allowed list ([`infra/README.md`](../../infra/README.md)). Cross-border transfers are "
          "prohibited unless the national environment allows them ([specification 22 §6](../spec/22-data-governance.md)). "
          "No country, region or default location is written in code."),
        T("Locations recorded per deployment", locs),
    ])

    add([
        H(2, "Incident response"),
        P("Incidents are graded SEV1 to SEV3 with response times in [specification 23 §5](../spec/23-operations.md). Each alert "
          "has a runbook. Security and continuity alerts:"),
        T("Security and continuity alerts", [["Alert", "Name", "Severity", "Team", "Summary", "Runbook"]] + [[a[0], a[1], a[2], a[3], a[4], f"[{os.path.basename(a[5])}](../../{a[5]})"] for a in alerts]),
        H(3, "Vulnerability disclosure"),
        P("The public policy is on the website (Trust centre → Vulnerability disclosure) in English, French and Arabic. "
          "`/.well-known/security.txt` is generated from the deployment's configuration: a production build needs a security "
          "contact and fails without one; a development build publishes none. Reports are recorded and triaged in the staff "
          "console, every change audited."),
    ])
    contact = (deployment or {}).get("security_contact")
    add([P(f"Security contact for this deployment: `{contact}`." if contact else
           "This edition names no security contact; the deployment's own security.txt gives it.")])

    add([
        H(2, "Business continuity"),
        UL("Backups, encrypted, to the registered backup location only; restore tests run with each release (`database/tests/restore_check.sh`).",
           "The control plane runs in at least two regions with one database writer; promoting a replica is an operator's decision "
           "([specification 10 §4.1](../spec/10-deployment-infrastructure.md)).",
           "Each country's data plane stays in its region: a regional loss is recovered in that region or under the contract, never by serving the tenant elsewhere.",
           "Exit: full export in open formats, then verified deletion ([specification 22 §9](../spec/22-data-governance.md))."),
    ])

    add([
        H(2, "AI controls"),
        UL("AI is off by default; a deployment names its provider, model and region in its configuration, and no model or provider is written in code.",
           "AI processing locations are recorded per deployment and checked against the national environment's allowed AI regions.",
           "Human approval before anything AI-drafted is published; per-workspace AI budgets (alert THY-MON-56); a kill switch (NFR-SE-12).",
           "A prompt version that fails its evaluation blocks the release (alert THY-MON-57).",
           f"Sovereign and air-gapped sites can run self-hosted models (`{ex('infra/k8s/components/self-hosted-inference')}`) or keep AI off "
           "([specification 03](../spec/03-ai-agent-system.md), [08 §6](../spec/08-security.md))."),
    ])

    mech_name = {m[0]: m[1] for m in mech}
    add([
        H(2, "Control evidence"),
        P("THYRON collects evidence automatically from its own records and release artefacts, timestamps and hashes each item "
          "in one chain, and exports it for auditors from the staff console. The mapping below says which mechanism gives "
          "evidence for which control; the full readiness maps are in [docs/certification](../certification/README.md)."),
        T("Evidence mechanisms", [["Mechanism", "Source", "Stale after"]] + [[m[1], m[3].replace("_", " "), f"{m[4]} hours"] for m in mech]),
        T("Controls the mechanisms give evidence for", [["Framework", "Control", "Title", "Mechanism"]] +
          [["ISO/IEC 27001:2022" if c[0] == "iso27001_2022" else "SOC 2", c[1], c[2], mech_name[c[3]]] for c in cat]),
    ])

    add([
        H(2, "Reference architectures"),
        P("Four ways THYRON is deployed. Each names the overlay and infrastructure stack that implement it; the generator "
          "refuses to build if one does not exist."),
        H(3, "Shared regional"),
        FIG("shared-regional", "Shared regional deployment: a THYRON-operated data plane per country region, tenants isolated by row-level security", "Shared regional deployment."),
        UL("THYRON operates one data plane per country in its home region; tenants share it and are isolated by row-level security.",
           "Keys: THYRON-managed; a tenant may use its own key where the country has switched customer-managed keys on.",
           f"Implemented by `{ex('infra/k8s/overlays/shared-cloud-prod')}`, `{ex('infra/terraform/deployments/shared_cloud')}` and `{ex('infra/terraform/national_data_plane')}`."),
        H(3, "Dedicated"),
        FIG("dedicated", "Dedicated deployment: an isolated THYRON-operated data plane for one customer", "Dedicated deployment."),
        UL("THYRON operates an isolated data plane for one customer, in an account for that customer, in the registered region.",
           "Keys: THYRON-managed dedicated keys, or the customer's key service if contracted.",
           f"Implemented by `{ex('infra/k8s/overlays/dedicated-cloud')}` and `{ex('infra/terraform/deployments/dedicated_cloud')}`."),
        H(3, "Sovereign national"),
        FIG("sovereign-national", "Sovereign national deployment: the customer or a national operator runs the data plane in country", "Sovereign national deployment."),
        UL("The customer or a national operator runs the whole data plane in the country, with its own key service or HSM.",
           "THYRON cannot open a connection into it: in the hybrid form the customer's link agent opens a private link outbound, with mutual TLS.",
           f"Implemented by `{ex('infra/k8s/overlays/private')}`, `{ex('infra/k8s/overlays/hybrid-plane-b')}`, "
           f"`{ex('infra/terraform/deployments/private')}` and `{ex('infra/terraform/deployments/hybrid')}`."),
        H(3, "Air-gapped"),
        FIG("air-gapped", "Air-gapped deployment: signed bundles by controlled transfer to a disconnected site", "Air-gapped deployment."),
        UL("No network path to THYRON. Signed release bundles and licence files arrive by a transfer the customer controls; "
           "the installer verifies every signature before it installs, and the licence works offline.",
           "Support only on site, granted and logged by the customer.",
           f"Implemented by `{ex('infra/k8s/overlays/on-premises')}` and the sovereign installation kit `{ex('tools/sovereign-install/sovereign_install.py')}`."),
    ])

    blocks.append(("sources",))
    return blocks


def build(repo, out, deployment_path=None):
    deployment = load_deployment(deployment_path)
    src = Sources(repo)
    brand = brand_of(repo, src)
    blocks = build_blocks(src, deployment)
    # The sources section lists exactly what was read.
    blocks.pop()
    rows = [["File", "What the pack read", "SHA-256 of what it read"]]
    for rel in sorted(src.used):
        for what, h in sorted(src.used[rel].items()):
            if what != "exists":
                rows.append([f"`{rel}`", what, f"`{h[:16]}…`"])
    refs = sorted(rel for rel, v in src.used.items() if "exists" in v)
    blocks += [H(2, "Sources"), T("Fragments read", rows), P("Paths the reference architectures name (each checked to exist): " + ", ".join(f"`{r}`" for r in refs) + ".")]
    for b in blocks:
        text = json.dumps(b)
        m = WORDS_NEVER.search(text)
        if m and "not a certification" not in text and "is not" not in text:
            raise PackError(f"the pack would claim {m.group(0)!r}")
    edition = sha(json.dumps({"sources": src.used, "deployment": deployment}, sort_keys=True))[:16]
    files = {MD_NAME: render_md(blocks), HTML_NAME: render_html(blocks, brand, edition)}
    for name, s in diagrams(brand).items():
        files[f"diagrams/{name}.svg"] = s
    os.makedirs(os.path.join(out, "diagrams"), exist_ok=True)
    for name, text in files.items():
        with open(os.path.join(out, name), "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
    manifest = {
        "format": FORMAT, "edition": edition, "deployment": deployment["name"] if deployment else None,
        "statement": "Describes how THYRON is built and run. Not a certification; evidence is evidence for a control.",
        "files": {name: sha(text) for name, text in sorted(files.items())},
        "sources": {rel: dict(sorted(v.items())) for rel, v in sorted(src.used.items())},
        "pdf": {"file": PDF_NAME, "from": HTML_NAME, "how": "node tools/assurance/render_pack_pdf.mjs; not byte-reproducible (the PDF carries its print date), so check compares the HTML it is printed from"},
    }
    with open(os.path.join(out, "MANIFEST.json"), "w", encoding="utf-8", newline="\n") as f:
        f.write(json.dumps(manifest, indent=2, sort_keys=True) + "\n")
    return manifest


def check(repo, pack, deployment_path=None):
    """Problems between the committed pack and a fresh build (empty when current)."""
    tmp = tempfile.mkdtemp(prefix="thyron-security-pack-")
    try:
        build(repo, tmp, deployment_path)
        problems = []
        for d, _, names in os.walk(tmp):
            for n in sorted(names):
                rel = os.path.relpath(os.path.join(d, n), tmp)
                theirs = os.path.join(pack, rel)
                if not os.path.isfile(theirs):
                    problems.append(f"{rel}: missing from the pack")
                    continue
                with open(os.path.join(d, n), "rb") as a, open(theirs, "rb") as b:
                    if a.read() != b.read():
                        problems.append(f"{rel}: differs from a fresh build")
        for d, _, names in os.walk(pack):
            for n in names:
                rel = os.path.relpath(os.path.join(d, n), pack)
                if rel != PDF_NAME and not os.path.exists(os.path.join(tmp, rel)):
                    problems.append(f"{rel}: not produced by the generator")
        return problems
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main(argv=None):
    ap = argparse.ArgumentParser(description="Build or check THYRON's security and privacy pack")
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build")
    b.add_argument("--out", default=None)
    b.add_argument("--deployment", default=None)
    b.add_argument("--repo", default=REPO)
    c = sub.add_parser("check")
    c.add_argument("--pack", default=None)
    c.add_argument("--deployment", default=None)
    c.add_argument("--repo", default=REPO)
    try:
        a = ap.parse_args(sys.argv[1:] if argv is None else argv)
    except SystemExit as e:
        return 2 if e.code else 0
    repo = os.path.abspath(a.repo)
    try:
        if a.cmd == "build":
            out = os.path.abspath(a.out or os.path.join(repo, DEFAULT_OUT))
            m = build(repo, out, a.deployment)
            print(f"security pack built: {out} (edition {m['edition']}, {len(m['files'])} files)")
            return 0
        pack = os.path.abspath(a.pack or os.path.join(repo, DEFAULT_OUT))
        problems = check(repo, pack, a.deployment)
        for p in problems:
            print(f"FAIL {p}")
        if problems:
            print("the security pack is out of date: python3 -I tools/assurance/security_pack.py build")
            return 1
        print(f"security pack current: {pack}")
        return 0
    except (PackError, OSError, ValueError) as e:
        print(f"security pack: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
