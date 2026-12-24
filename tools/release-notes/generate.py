#!/usr/bin/env python3
"""Release notes from changes (M22): changelog fragments and commit messages, in en, fr and ar.

  python3 -I tools/release-notes/generate.py --version 1.4.0 --from v1.3.0 [--to HEAD] [--out DIR]
                                             [--fragments changelog.d] [--check]

Sources, in this order:
  1. Changelog fragments (changelog.d/*.md, see changelog.d/README.md): what
     customers and operators should know, written for them, with a section
     (added, changed, fixed, security, operations) and an audience
     (customers, operators, staff). A fragment may carry its own reviewed
     French and Arabic text.
  2. Commit subjects between --from and --to, for every change no fragment
     covers, under "Other changes" (merge commits and subjects with
     [no-notes] are left out). Commit text is never sent anywhere.

French and Arabic: a fragment's own reviewed text is used as it is. Any
other text is translated through the AI gateway only when the deployment
configured it for release notes (THYRON_RELEASE_NOTES_AI_URL; its token in
THYRON_RELEASE_NOTES_AI_TOKEN, a secret) and is then marked "machine-assisted
translation, awaiting review"; nothing is published as reviewed until a
person has reviewed it (the fragment's fr/ar text). Without the gateway, the
French and Arabic notes say "translation pending" and keep the English text.
The gateway is called with {"task": "translation", "source_language": "en",
"target_language": "fr"|"ar", "text": ...} and answers {"text": ...}; only
fragment and commit text goes to it (no customer data exists here).

Writes DIR/<version>/{en,fr,ar}.md and notes.json (DIR defaults to
release-notes/). --check validates the fragments and prints the notes
without writing anything. Exit status 0 on success, 1 on an invalid
fragment, 2 on a usage error.
"""
import argparse
import json
import os
import re
import subprocess
import sys
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SECTIONS = ("security", "added", "changed", "fixed", "operations")
AUDIENCES = ("customers", "operators", "staff")
LANGS = ("en", "fr", "ar")
HEAD = {
    "en": {"title": "THYRON {v} release notes", "security": "Security", "added": "Added", "changed": "Changed", "fixed": "Fixed",
           "operations": "Operations", "other": "Other changes", "pending": "Translation pending: this text is in English until it is translated and reviewed.",
           "machine": "Machine-assisted translation, awaiting review.", "audience": "For"},
    "fr": {"title": "THYRON {v} : notes de version", "security": "Sécurité", "added": "Ajouts", "changed": "Modifications", "fixed": "Corrections",
           "operations": "Exploitation", "other": "Autres changements", "pending": "Traduction en attente : ce texte reste en anglais jusqu'à sa traduction et sa relecture.",
           "machine": "Traduction assistée par machine, en attente de relecture.", "audience": "Pour"},
    "ar": {"title": "ملاحظات إصدار THYRON {v}", "security": "الأمان", "added": "إضافات", "changed": "تغييرات", "fixed": "إصلاحات",
           "operations": "التشغيل", "other": "تغييرات أخرى", "pending": "الترجمة معلّقة: يبقى هذا النص بالإنجليزية إلى أن يُترجم ويُراجَع.",
           "machine": "ترجمة بمساعدة الآلة، بانتظار المراجعة.", "audience": "إلى"},
}
AUDIENCE_NAMES = {"en": {"customers": "customers", "operators": "operators", "staff": "THYRON staff"},
                  "fr": {"customers": "clients", "operators": "exploitants", "staff": "équipe THYRON"},
                  "ar": {"customers": "العملاء", "operators": "المشغّلون", "staff": "فريق THYRON"}}


class FragmentError(Exception):
    pass


def parse_fragment(path):
    """A fragment: a front matter of `key: value` lines between --- lines, then the English text; optional `fr:`/`ar:` blocks."""
    with open(path, encoding="utf-8") as f:
        text = f.read()
    m = re.match(r"^---\n(.*?)\n---\n(.*)$", text, re.S)
    if not m:
        raise FragmentError(f"{path}: starts with a --- front matter block")
    meta = {}
    for line in m.group(1).splitlines():
        if not line.strip():
            continue
        k, sep, v = line.partition(":")
        if not sep:
            raise FragmentError(f"{path}: front matter line {line!r} is not key: value")
        meta[k.strip()] = v.strip()
    body = m.group(2)
    parts = re.split(r"^(fr|ar):[ \t]*\n", body, flags=re.M)
    texts = {"en": parts[0].strip()}
    for i in range(1, len(parts) - 1, 2):
        texts[parts[i]] = parts[i + 1].strip()
    if meta.get("section") not in SECTIONS:
        raise FragmentError(f"{path}: section must be one of {', '.join(SECTIONS)}")
    audience = [a.strip() for a in meta.get("audience", "customers").split(",") if a.strip()]
    if not audience or any(a not in AUDIENCES for a in audience):
        raise FragmentError(f"{path}: audience must be some of {', '.join(AUDIENCES)}")
    if not texts["en"] or len(texts["en"]) > 2000:
        raise FragmentError(f"{path}: the English text is required, at most 2000 characters")
    reviewed = {l: texts[l] for l in ("fr", "ar") if texts.get(l)}
    if reviewed and meta.get("reviewed_by", "") == "":
        raise FragmentError(f"{path}: a French or Arabic text needs reviewed_by (who reviewed it)")
    return {"id": os.path.splitext(os.path.basename(path))[0], "section": meta["section"], "audience": audience, "text": texts["en"],
            "reviewed": reviewed, "reviewed_by": meta.get("reviewed_by") or None, "commits": [c for c in meta.get("commits", "").split(",") if c.strip()]}


def fragments(directory):
    if not os.path.isdir(directory):
        return []
    return [parse_fragment(os.path.join(directory, f)) for f in sorted(os.listdir(directory)) if f.endswith(".md") and f != "README.md"]


def commits(frm, to, run=subprocess.run):
    p = run(["git", "-C", ROOT, "log", "--no-merges", "--format=%h%x09%s", f"{frm}..{to}"], capture_output=True, text=True)
    if p.returncode != 0:
        raise FragmentError(f"git log {frm}..{to}: {(p.stderr or '').strip()[:200]}")
    out = []
    for line in p.stdout.splitlines():
        sha, _, subject = line.partition("\t")
        if "[no-notes]" in subject or not subject.strip():
            continue
        out.append({"sha": sha, "subject": subject.strip()})
    return out


class Translator:
    """The AI gateway, when configured; otherwise None translations."""

    def __init__(self, env, opener=None):
        self.url = env.get("THYRON_RELEASE_NOTES_AI_URL") or None
        self.token = env.get("THYRON_RELEASE_NOTES_AI_TOKEN") or None
        self.open = opener or self._open
        if self.url and not self.url.startswith("https://"):
            raise FragmentError("THYRON_RELEASE_NOTES_AI_URL must be an https:// URL")

    def _open(self, req):
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.read()

    def __call__(self, text, lang):
        if not self.url:
            return None
        body = json.dumps({"task": "translation", "source_language": "en", "target_language": lang, "text": text}).encode()
        headers = {"content-type": "application/json"}
        if self.token:
            headers["authorization"] = f"Bearer {self.token}"
        try:
            answer = json.loads(self.open(urllib.request.Request(self.url, data=body, headers=headers, method="POST")))
            t = answer.get("text")
            return t.strip() if isinstance(t, str) and t.strip() else None
        except Exception as e:  # noqa: BLE001 - a failed translation leaves it pending, never fails the notes
            print(f"warning: translation into {lang} failed ({type(e).__name__}); left pending", file=sys.stderr)
            return None


def build(version, frags, changes, translate):
    covered = {c for f in frags for c in f["commits"]}
    other = [c for c in changes if c["sha"] not in covered and not any(c["sha"].startswith(x) or x.startswith(c["sha"]) for x in covered)]
    entries = [dict(f, kind="fragment") for f in frags] + [{"id": c["sha"], "section": "other", "audience": ["operators"], "text": c["subject"],
                                                             "reviewed": {}, "kind": "commit"} for c in other]
    for e in entries:
        e["translations"] = {}
        for lang in ("fr", "ar"):
            if lang in e["reviewed"]:
                e["translations"][lang] = {"text": e["reviewed"][lang], "status": "reviewed"}
            else:
                t = translate(e["text"], lang)
                e["translations"][lang] = {"text": t, "status": "machine_assisted_awaiting_review"} if t else {"text": None, "status": "pending"}
    return {"version": version, "entries": entries}


def render(notes, lang):
    h = HEAD[lang]
    out = [f"# {h['title'].format(v=notes['version'])}", ""]
    statuses = {e["translations"][lang]["status"] for e in notes["entries"]} if lang != "en" else {"reviewed"}
    if "pending" in statuses:
        out += [f"> {h['pending']}", ""]
    if "machine_assisted_awaiting_review" in statuses:
        out += [f"> {h['machine']}", ""]
    for section in (*SECTIONS, "other"):
        es = [e for e in notes["entries"] if e["section"] == section]
        if not es:
            continue
        out += [f"## {h[section]}", ""]
        for e in es:
            if lang == "en":
                text, mark = e["text"], ""
            else:
                t = e["translations"][lang]
                text = t["text"] or e["text"]
                mark = {"reviewed": "", "machine_assisted_awaiting_review": " *(machine)*", "pending": " *(en)*"}[t["status"]]
            who = ", ".join(AUDIENCE_NAMES[lang][a] for a in e["audience"])
            first, *rest = text.splitlines() or [""]
            out.append(f"- {first}{mark} ({h['audience']} {who})")
            out += [f"  {r}" for r in rest]
        out.append("")
    return "\n".join(out).rstrip() + "\n"


def main(argv, env=None, run=subprocess.run, opener=None):
    ap = argparse.ArgumentParser(description="THYRON release notes")
    ap.add_argument("--version", required=True)
    ap.add_argument("--from", dest="frm", required=True, help="the previous release's tag or commit")
    ap.add_argument("--to", default="HEAD")
    ap.add_argument("--fragments", default=os.path.join(ROOT, "changelog.d"))
    ap.add_argument("--out", default=os.path.join(ROOT, "release-notes"))
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args(argv[1:])
    if not re.match(r"^[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$", a.version):
        print("--version must be a release version such as 1.4.0", file=sys.stderr)
        return 2
    env = os.environ if env is None else env
    try:
        frags = fragments(a.fragments)
        notes = build(a.version, frags, commits(a.frm, a.to, run), Translator(env, opener))
    except FragmentError as e:
        print(str(e), file=sys.stderr)
        return 1
    if a.check:
        print(render(notes, "en"))
        return 0
    d = os.path.join(a.out, a.version)
    os.makedirs(d, exist_ok=True)
    for lang in LANGS:
        with open(os.path.join(d, f"{lang}.md"), "w", encoding="utf-8") as f:
            f.write(render(notes, lang))
    with open(os.path.join(d, "notes.json"), "w", encoding="utf-8") as f:
        json.dump(notes, f, ensure_ascii=False, indent=2)
    pending = sum(1 for e in notes["entries"] for l in ("fr", "ar") if e["translations"][l]["status"] != "reviewed")
    print(f"release notes {a.version}: {len(notes['entries'])} entries in {d}; {pending} French or Arabic text(s) awaiting translation or review")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
