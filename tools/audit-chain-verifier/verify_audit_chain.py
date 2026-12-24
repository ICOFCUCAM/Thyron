#!/usr/bin/env python3
"""THYRON audit-chain verifier (Python 3.8+, standard library only).

Checks an export of a customer's own audit-chain segment (format
thyron.audit-chain/1, see FORMAT.md) offline:

    python3 -I verify_audit_chain.py export.json [--expect-head <sha256>]

Exit 0: intact. Exit 1: tampered, incomplete or out of order (each problem
is printed). Exit 2: the file could not be read as an export. The
TypeScript verifier (src/verify-audit-chain.ts) performs the same checks.
"""
import hashlib
import json
import sys

FORMAT = 'thyron.audit-chain/1'
FIELDS = ['chain_id', 'seq', 'tenant_id', 'workspace_id', 'actor_type', 'actor_id', 'action', 'object_type', 'object_id', 'outcome',
          'reason', 'request_id', 'ip_address', 'details', 'occurred_at', 'prev_hash']
ZERO = '0' * 64


def sha256(s):
    return hashlib.sha256(s.encode('utf-8')).hexdigest()


def canonical(v):
    """Sorted keys, no whitespace, non-ASCII kept: the same bytes as the exporter's canonical JSON."""
    return json.dumps(v, sort_keys=True, separators=(',', ':'), ensure_ascii=False)


def row_hash(e):
    return sha256('|'.join(e[f] for f in FIELDS if e.get(f) is not None))


def verify(x, expect_head=None):
    if not isinstance(x, dict) or x.get('format') != FORMAT:
        return ['not a %s export' % FORMAT]
    out = []
    fields = (x.get('hash') or {}).get('fields')
    if fields is not None and list(fields) != FIELDS:
        out.append('the export lists other hashed fields than this verifier knows')
    rest = {k: v for k, v in x.items() if k != 'export_sha256'}
    if sha256(canonical(rest)) != x.get('export_sha256'):
        out.append('the document does not match its export_sha256 (changed after export)')
    seg = x['segment']
    expected = seg['from_seq']
    prev = ZERO if seg['from_seq'] == 1 else seg.get('anchor_prev_hash')
    for e in x['events']:
        if e.get('chain_id') != x['chain_id']:
            out.append('seq %s: belongs to another chain' % e.get('seq'))
        if int(e['seq']) != expected:
            out.append('seq %s: expected %d (a row is missing or out of order)' % (e['seq'], expected))
        if e.get('prev_hash') != prev:
            out.append('seq %s: does not follow the previous row' % e['seq'])
        if row_hash(e) != e.get('row_hash'):
            out.append('seq %s: its fields do not match its row_hash' % e['seq'])
        prev = e.get('row_hash')
        expected = int(e['seq']) + 1
    if len(x['events']) != seg['events']:
        out.append('the number of events differs from the segment')
    last = x['events'][-1] if x['events'] else None
    head = x.get('head') or {}
    if last and head.get('last_seq') is not None and int(last['seq']) == head['last_seq'] and last['row_hash'] != head.get('last_hash'):
        out.append('the last row does not match the chain head')
    if expect_head is not None and (not last or last['row_hash'] != expect_head):
        out.append('the last row is not the head you expected')
    return out


def main(argv):
    if not argv or argv[0].startswith('--'):
        sys.stderr.write('usage: verify_audit_chain.py export.json [--expect-head <sha256>]\n')
        return 2
    expect = argv[argv.index('--expect-head') + 1] if '--expect-head' in argv else None
    try:
        with open(argv[0], encoding='utf-8') as f:
            raw = json.load(f)
        doc = raw['data'] if isinstance(raw, dict) and isinstance(raw.get('data'), dict) and raw['data'].get('format') else raw
    except (OSError, ValueError, KeyError) as e:
        sys.stderr.write('cannot read %s: %s\n' % (argv[0], e))
        return 2
    try:
        problems = verify(doc, expect)
    except (KeyError, TypeError, ValueError) as e:
        sys.stderr.write('not a complete export: %s\n' % e)
        return 2
    if not problems:
        last = doc['events'][-1]['row_hash'] if doc['events'] else '-'
        print('intact: chain %s, events %s to %s (%d), last hash %s' % (doc['chain_id'], doc['segment']['from_seq'], doc['segment']['to_seq'], len(doc['events']), last))
        return 0
    for p in problems:
        print('problem: ' + p)
    return 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
