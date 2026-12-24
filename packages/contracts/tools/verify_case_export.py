#!/usr/bin/env python3
"""Verify a THYRON court export package (format thyron.case-export/1).

Usage: python3 -I verify_case_export.py PACKAGE.json [--extract DIR]

The package is the JSON returned by
GET /api/v1/intelligence/case-exports/{exportId}/package (its "data" member,
or the whole response). This script needs only the Python standard library
and no access to THYRON, so a court, a prosecutor or the defence can run it on
a clean machine. It checks:

  1. the manifest against its SHA-256 (canonical JSON: keys sorted, no
     whitespace, UTF-8);
  2. every evidence file against the SHA-256 recorded for it;
  3. every custody log: numbered from 1 without gaps, each row chained to the
     previous one, and each row's hash recomputed from its fields.

It prints one line per check and exits 0 only when everything verifies.

With --extract DIR it also writes the bundle's files into DIR (which must
not exist yet): manifest.json in canonical form, the evidence files, the
printable custody report (custody-report.pdf), VERIFY.txt and SHA256SUMS,
which can then be checked with `sha256sum -c SHA256SUMS` inside DIR (M21).
"""
import base64
import hashlib
import json
import os
import sys

FORMAT = 'thyron.case-export/1'


def sha256(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def canonical(v) -> str:
    return json.dumps(v, sort_keys=True, separators=(',', ':'), ensure_ascii=False)


def row_hash(tenant_id: str, evidence_id: str, r: dict) -> str:
    parts = [tenant_id, evidence_id, str(r['seq']), r['action'], r['actor_id'], r.get('from_custodian'), r.get('to_custodian'),
             r['observed_sha256'], r['reason'], r['occurred_at'], r['prev_hash']]
    return sha256('|'.join(p for p in parts if p is not None).encode('utf-8'))


def verify(pkg: dict) -> list:
    problems = []
    if pkg.get('format') != FORMAT:
        problems.append(f"unknown format {pkg.get('format')!r}")
        return problems
    manifest = pkg['manifest']
    got = sha256(canonical(manifest).encode('utf-8'))
    print(f"manifest            {'ok' if got == pkg['manifest_sha256'] else 'MISMATCH'}  {got}")
    if got != pkg['manifest_sha256']:
        problems.append('the manifest does not match its hash')
    tenant = manifest['tenant_id']
    for it in manifest['items']:
        data = pkg['files'].get(it['file'])
        if data is None:
            problems.append(f"{it['file']} is missing")
            print(f"{it['evidence_number']:<20}MISSING")
            continue
        file_ok = sha256(base64.b64decode(data)) == it['sha256']
        prev, broken = '0' * 64, None
        for i, r in enumerate(it['custody'], start=1):
            if r['seq'] != i or r['prev_hash'] != prev or row_hash(tenant, it['evidence_id'], r) != r['row_hash']:
                broken = i
                break
            prev = r['row_hash']
        if not file_ok:
            problems.append(f"{it['file']} does not match its hash")
        if broken is not None:
            problems.append(f"the custody chain of {it['evidence_number']} breaks at {broken}")
        print(f"{it['evidence_number']:<20}file {'ok' if file_ok else 'MISMATCH'}, custody "
              f"{'ok' if broken is None else f'BROKEN at {broken}'} ({len(it['custody'])} events)")
    return problems


def extract(pkg: dict, out: str) -> None:
    """Writes the files under out; a name that would leave the folder is refused."""
    os.makedirs(out)
    root = os.path.realpath(out)
    files = dict(pkg['files'])
    files['manifest.json'] = base64.b64encode(canonical(pkg['manifest']).encode('utf-8')).decode('ascii')
    for name, data in sorted(files.items()):
        target = os.path.realpath(os.path.join(root, name))
        if not target.startswith(root + os.sep) or name.startswith('/') or '..' in name.split('/'):
            raise SystemExit(f'refusing to write {name!r} outside {out}')
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, 'xb') as f:
            f.write(base64.b64decode(data))
    print(f"extracted {len(files)} files to {out}")


def main() -> int:
    args = sys.argv[1:]
    out = None
    if len(args) == 3 and args[1] == '--extract':
        out = args[2]
        args = args[:1]
    if len(args) != 1:
        print(__doc__.strip().splitlines()[2], file=sys.stderr)
        return 2
    with open(args[0], encoding='utf-8') as f:
        pkg = json.load(f)
    if 'data' in pkg and 'manifest' not in pkg:
        pkg = pkg['data']
    problems = verify(pkg)
    if out is not None and not problems:
        extract(pkg, out)
    print('VERIFIED' if not problems else 'NOT VERIFIED: ' + '; '.join(problems))
    return 0 if not problems else 1


if __name__ == '__main__':
    sys.exit(main())
