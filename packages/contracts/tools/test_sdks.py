"""Tests of the generated public API SDKs (M21): reproducible, the Python client against a local stub, the TypeScript client type-checks.

    python3 -I packages/contracts/tools/test_sdks.py
"""
import json, os, subprocess, sys, threading, unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
REPO = os.path.dirname(os.path.dirname(ROOT))
sys.path.insert(0, os.path.join(ROOT, 'sdk', 'python'))
import thyron_public_api as sdk  # noqa: E402

KEY = 'thyk_' + 'T' * 43   # a placeholder, not a key


class Stub(BaseHTTPRequestHandler):
    seen = []

    def log_message(self, *a):
        pass

    def do_GET(self):
        Stub.seen.append((self.path, self.headers.get('Authorization')))
        if self.headers.get('Authorization') != 'Bearer ' + KEY:
            return self.answer(401, {'code': 'auth.token_invalid', 'title': 'The access token is not valid', 'request_id': 'r1'})
        if self.path.startswith('/api/v1/public/incidents'):
            return self.answer(429, {'code': 'request.rate_limited', 'title': 'Too many requests', 'request_id': 'r2'}, {'Retry-After': '7'})
        if self.path == '/api/v1/public/alerts?status=open':
            return self.answer(200, {'data': [{'id': 'a1'}], 'meta': {'request_id': 'r3', 'next_cursor': 'c2', 'has_more': True}})
        if self.path == '/api/v1/public/alerts?cursor=c2':
            return self.answer(200, {'data': [{'id': 'a2'}], 'meta': {'request_id': 'r4', 'next_cursor': None, 'has_more': False}})
        return self.answer(404, {'code': 'request.not_found', 'title': 'Not found', 'request_id': 'r5'})

    def answer(self, status, body, headers=None):
        raw = json.dumps(body).encode()
        self.send_response(status)
        self.send_header('content-type', 'application/json')
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.send_header('content-length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


class SdkTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(('127.0.0.1', 0), Stub)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.base = f'http://127.0.0.1:{cls.server.server_address[1]}/api/v1/'

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def test_generation_is_reproducible(self):
        r = subprocess.run([sys.executable, '-I', os.path.join(HERE, 'generate_sdks.py'), '--check'], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

    def test_the_sdks_cover_every_public_operation(self):
        import yaml
        doc = yaml.safe_load(open(os.path.join(ROOT, 'openapi', 'thyron-public-api-v1.yaml')))
        ids = [o['operationId'] for p in doc['paths'].values() for o in p.values()]
        ts = open(os.path.join(ROOT, 'sdk', 'typescript', 'src', 'index.ts')).read()
        for i in ids:
            name = i[len('public'):]
            self.assertIn(name[0].lower() + name[1:] + '(', ts)
            self.assertTrue(hasattr(sdk.ThyronPublicApi, ''.join('_' + c.lower() if c.isupper() else c for c in name).lstrip('_')))
        self.assertEqual(doc['info']['version'], sdk.API_VERSION)

    def test_python_lists_with_the_key_and_follows_cursors(self):
        api = sdk.ThyronPublicApi(self.base, KEY)
        first = api.list_alerts(status='open')
        self.assertEqual(first['data'], [{'id': 'a1'}])
        items = list(sdk.ThyronPublicApi.all(lambda c: api.list_alerts(cursor=c) if c else api.list_alerts(status='open')))
        self.assertEqual([i['id'] for i in items], ['a1', 'a2'])
        self.assertTrue(all(a == 'Bearer ' + KEY for _, a in Stub.seen))

    def test_python_raises_problems_with_their_code_and_retry_after(self):
        api = sdk.ThyronPublicApi(self.base, KEY)
        with self.assertRaises(sdk.ThyronApiError) as e:
            api.list_incidents()
        self.assertEqual((e.exception.status, e.exception.code, e.exception.retry_after, e.exception.request_id), (429, 'request.rate_limited', 7, 'r2'))
        with self.assertRaises(sdk.ThyronApiError) as e:
            sdk.ThyronPublicApi(self.base, 'thyk_wrong').list_cases()
        self.assertEqual(e.exception.code, 'auth.token_invalid')

    def test_typescript_type_checks(self):
        tsc = os.path.join(REPO, 'node_modules', '.bin', 'tsc')
        if not os.path.exists(tsc):
            self.skipTest('TypeScript is not installed (npm ci at the repository root)')
        r = subprocess.run([tsc, '-p', os.path.join(ROOT, 'sdk', 'typescript', 'tsconfig.json'), '--noEmit'], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)


if __name__ == '__main__':
    unittest.main()
