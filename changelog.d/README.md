# Changelog fragments

One file per change customers, operators or THYRON staff should know about,
named after the change (for example `m22-status-page.md`). The release
notes script (`tools/release-notes/generate.py`, run by
`.github/workflows/release-notes.yml`) turns them, and the commit subjects
no fragment covers, into the release notes in English, French and Arabic.

```markdown
---
section: added            # security | added | changed | fixed | operations
audience: customers       # customers, operators, staff (comma-separated)
commits: 1a2b3c4          # optional: commits this fragment covers (left out of "Other changes")
reviewed_by: Name         # required when fr: or ar: text is given
---
What changed, in plain words, for the reader.
fr:
Le texte français, relu.
ar:
النص العربي بعد المراجعة.
```

French and Arabic text in a fragment is published as reviewed. Without it,
the script translates through the AI gateway only if the deployment
configured it (marked "machine-assisted translation, awaiting review"), or
marks the text "translation pending". Remove fragments after the release
that published them.
