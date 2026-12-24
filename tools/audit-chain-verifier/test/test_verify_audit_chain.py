"""Tests of the Python audit-chain verifier: python3 -I test/test_verify_audit_chain.py"""
import copy
import hashlib
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import verify_audit_chain as v  # noqa: E402


def sha(s):
    return hashlib.sha256(s.encode('utf-8')).hexdigest()


def sample(start=1, count=4):
    chain = 'a0000000-0000-0000-0000-000000000000'
    prev = v.ZERO if start == 1 else sha('the row before the segment')
    anchor = prev
    events = []
    for i in range(count):
        e = {'chain_id': chain, 'seq': str(start + i), 'tenant_id': chain, 'workspace_id': None, 'actor_type': 'user', 'actor_id': None,
             'action': 'test.action_%d' % i, 'object_type': 'case', 'object_id': None, 'outcome': 'success', 'reason': 'Raison: déjà vu' if i == 1 else None,
             'request_id': None, 'ip_address': None, 'details': '{"n": %d}' % i, 'occurred_at': '2026-12-24T10:0%d:00.000000' % i, 'prev_hash': prev}
        e['row_hash'] = v.row_hash(e)
        prev = e['row_hash']
        events.append(e)
    doc = {'format': v.FORMAT, 'chain_id': chain, 'exported_at': '2026-12-24T12:00:00.000Z',
           'segment': {'from_seq': start, 'to_seq': start + count - 1, 'anchor_prev_hash': anchor, 'events': count},
           'head': {'last_seq': start + count - 1, 'last_hash': prev},
           'hash': {'algorithm': 'sha256', 'encoding': 'utf-8', 'separator': '|', 'nulls': 'omitted', 'fields': list(v.FIELDS)}, 'events': events}
    return reseal(doc)


def reseal(doc):
    doc = {k: val for k, val in doc.items() if k != 'export_sha256'}
    doc['export_sha256'] = sha(v.canonical(doc))
    return doc


class VerifierTest(unittest.TestCase):
    def test_intact(self):
        self.assertEqual(v.verify(sample()), [])
        self.assertEqual(v.verify(sample(100, 3)), [])

    def test_changed_field(self):
        x = sample()
        x['events'][1]['reason'] = None
        self.assertIn('export_sha256', ' '.join(v.verify(x)))
        self.assertIn('seq 2: its fields do not match its row_hash', v.verify(reseal(x)))

    def test_removed_row(self):
        x = sample()
        del x['events'][2]
        x['segment']['events'] = 3
        self.assertTrue(any('expected 3' in p for p in v.verify(reseal(x))))

    def test_relinked_forgery_breaks_the_head(self):
        x = sample()
        head = x['head']['last_hash']
        y = copy.deepcopy(x)
        y['events'][3]['action'] = 'forged'
        y['events'][3]['row_hash'] = v.row_hash(y['events'][3])
        y['head']['last_hash'] = y['events'][3]['row_hash']
        y = reseal(y)
        self.assertEqual(v.verify(y), [])  # internally consistent, so the customer keeps the head they saw before
        self.assertIn('the last row is not the head you expected', v.verify(y, head))

    def test_not_an_export(self):
        self.assertEqual(v.verify({'format': 'other'}), ['not a thyron.audit-chain/1 export'])


if __name__ == '__main__':
    unittest.main()
