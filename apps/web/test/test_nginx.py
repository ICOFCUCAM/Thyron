#!/usr/bin/env python3
"""Tests of the website's server configuration (apps/web/nginx): security
headers on EVERY kind of response (the add_header inheritance bug the
2026-12-23 audit found in the previous site), caching, content types, real
404s, compression and refused methods.

Two modes:
  python3 -I apps/web/test/test_nginx.py
      runs nginx/nginx.conf with the local nginx (scripts/serve-local.mjs) on dist/
  THYRON_WEB_IMAGE=thyron/web:test python3 -I apps/web/test/test_nginx.py
      runs the container image read-only, as user 101, and tests it the same way

Build the site first as a production build with a site URL (for sitemap.xml)
and a security contact (for security.txt), for example:
  THYRON_WEB_SITE_URL=http://127.0.0.1:18080 THYRON_WEB_DEPLOYMENT=production THYRON_WEB_SECURITY_CONTACT=mailto:security@thyron.example npm run build -w @thyron/web
Skips when nginx (local mode) or docker (image mode) is missing.
"""
import os
import shutil
import socket
import subprocess
import time
import unittest
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DIST = os.path.join(ROOT, "dist")
IMAGE = os.environ.get("THYRON_WEB_IMAGE")

EXPECTED = {
    "content-security-policy": "default-src 'none'; script-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; "
    "connect-src 'none'; manifest-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; "
    "frame-ancestors 'none'",
    "strict-transport-security": "max-age=63072000; includeSubDomains",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-resource-policy": "same-origin",
    "cross-origin-embedder-policy": "require-corp",
    "x-permitted-cross-domain-policies": "none",
}


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


OPENER = urllib.request.build_opener(NoRedirect)


def fetch(url, method="GET", headers=None):
    req = urllib.request.Request(url, method=method, headers=headers or {})
    try:
        with OPENER.open(req, timeout=5) as r:
            return r.status, {k.lower(): v for k, v in r.headers.items()}, r.read()
    except urllib.error.HTTPError as e:
        return e.code, {k.lower(): v for k, v in e.headers.items()}, e.read()


def find(sub):
    for d, _, files in os.walk(os.path.join(DIST, "assets")):
        for f in files:
            if f.startswith(sub) and not f.endswith(".gz"):
                return "/assets/" + f
    raise AssertionError(f"no {sub} asset in dist/assets")


HAVE = shutil.which("docker") if IMAGE else shutil.which("nginx")


@unittest.skipUnless(HAVE and os.path.exists(os.path.join(DIST, "index.html")),
                     "needs a built dist/ and nginx (or docker with THYRON_WEB_IMAGE)")
class SiteServer(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.port = free_port()
        cls.base = f"http://127.0.0.1:{cls.port}"
        if IMAGE:
            cls.name = f"thyron-web-test-{cls.port}"
            subprocess.run(["docker", "run", "-d", "--rm", "--name", cls.name, "--read-only", "--tmpfs", "/tmp",
                            "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "-p", f"127.0.0.1:{cls.port}:8080", IMAGE],
                           check=True, stdout=subprocess.DEVNULL)
            cls.proc = None
        else:
            cls.proc = subprocess.Popen(["node", os.path.join(ROOT, "scripts", "serve-local.mjs"), str(cls.port)],
                                        stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        deadline = time.time() + 20
        while time.time() < deadline:
            try:
                if fetch(cls.base + "/healthz")[0] == 200:
                    return
            except OSError:
                pass
            time.sleep(0.2)
        cls.tearDownClass()
        raise AssertionError("the server did not start")

    @classmethod
    def tearDownClass(cls):
        if IMAGE:
            subprocess.run(["docker", "rm", "-f", cls.name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        elif cls.proc:
            cls.proc.terminate()
            cls.proc.wait(5)

    def assert_headers(self, path, h):
        for k, v in EXPECTED.items():
            self.assertEqual(h.get(k), v, f"{path}: {k}")
        self.assertIn("permissions-policy", h, path)
        for feature in ("camera=()", "microphone=()", "geolocation=()", "payment=()", "browsing-topics=()"):
            self.assertIn(feature, h["permissions-policy"], path)
        self.assertEqual(h.get("server"), "nginx", f"{path}: the server version must not be shown")
        self.assertNotIn("set-cookie", h, f"{path}: the site sets no cookies")

    def test_every_kind_of_response_carries_every_security_header(self):
        css = find("site.")
        paths = {
            "/": 302, "/en/": 200, "/ar/legal/privacy/": 200, css: 200, find("plex-sans-latin-400."): 200,
            "/robots.txt": 200, "/sitemap.xml": 200, "/favicon.svg": 200, "/healthz": 200,
            "/fr/platform": 301, "/nope": 404, "/en/nope/": 404, "/.git/config": 404, "/assets/missing.css": 404,
        }
        if os.path.exists(os.path.join(DIST, ".well-known", "security.txt")):
            paths["/.well-known/security.txt"] = 200
        for path, status in paths.items():
            code, h, _ = fetch(self.base + path)
            self.assertEqual(code, status, path)
            self.assert_headers(path, h)
        # Gzip-compressed and HEAD responses too.
        for path in ("/en/", css):
            code, h, _ = fetch(self.base + path, headers={"Accept-Encoding": "gzip"})
            self.assertEqual(h.get("content-encoding"), "gzip", path)
            self.assert_headers(path, h)
            code, h, _ = fetch(self.base + path, method="HEAD")
            self.assertEqual(code, 200)
            self.assert_headers(path, h)

    def test_caching(self):
        self.assertEqual(fetch(self.base + find("site."))[1]["cache-control"], "public, max-age=31536000, immutable")
        self.assertEqual(fetch(self.base + find("plex-sans-arabic-400."))[1]["cache-control"], "public, max-age=31536000, immutable")
        self.assertEqual(fetch(self.base + "/en/")[1]["cache-control"], "no-cache")
        self.assertEqual(fetch(self.base + "/nope")[1]["cache-control"], "no-cache")
        self.assertEqual(fetch(self.base + "/robots.txt")[1]["cache-control"], "public, max-age=3600")

    def test_content_types_and_no_fallback_to_the_home_page(self):
        home = fetch(self.base + "/en/")[2]
        code, h, body = fetch(self.base + "/robots.txt")
        self.assertTrue(h["content-type"].startswith("text/plain"))
        self.assertTrue(body.startswith(b"User-agent: *"))
        code, h, body = fetch(self.base + "/sitemap.xml")
        if code == 200:
            self.assertTrue(h["content-type"].startswith("application/xml"))
            self.assertIn(b"<urlset", body)
        self.assertTrue(fetch(self.base + find("site."))[1]["content-type"].startswith("text/css"))
        self.assertEqual(fetch(self.base + find("plex-sans-latin-400."))[1]["content-type"], "font/woff2")
        self.assertTrue(fetch(self.base + "/en/")[1]["content-type"].startswith("text/html; charset=utf-8"))
        for path in ("/privacy", "/terms", "/robots.txt.bak", "/en/platform/x"):
            code, _, body = fetch(self.base + path)
            self.assertEqual(code, 404, path)
            self.assertNotEqual(body, home, path)
            self.assertIn(b"Page not found", body)

    def test_root_redirects_to_the_preferred_language(self):
        cases = {
            "": "/en/", "fr-CA,fr;q=0.9,en;q=0.8": "/fr/", "AR-EG": "/ar/", "de-DE,de;q=0.9,ar;q=0.4": "/ar/",
            "fr;q=0,en;q=0.5": "/en/", "de": "/en/", "*": "/en/",
        }
        for header, location in cases.items():
            code, h, _ = fetch(self.base + "/", headers={"Accept-Language": header} if header else {})
            self.assertEqual((code, h.get("location")), (302, location), header)
            self.assertIn("Accept-Language", h.get("vary", ""), header)
            self.assertEqual(h.get("cache-control"), "no-cache", header)
            self.assert_headers("/ " + header, h)

    def test_redirects_are_relative(self):
        code, h, _ = fetch(self.base + "/fr/platform")
        self.assertEqual((code, h["location"]), (301, "/fr/platform/"))

    def test_only_get_and_head(self):
        for method in ("POST", "PUT", "DELETE"):
            code, h, _ = fetch(self.base + "/en/", method=method)
            self.assertIn(code, (403, 405), method)
            self.assert_headers(method, h)
        code, h, _ = fetch(self.base + "/en/", method="OPTIONS")
        self.assertIn(code, (403, 405))


if __name__ == "__main__":
    unittest.main(verbosity=2)
