#!/usr/bin/env python3
"""Tests for the web application server (infra/web): runtime configuration,
security headers and caching, with the nginx and envsubst on this machine.

Run: python3 -I infra/web/test_web_server.py
Skips when nginx or envsubst is not installed (CI installs them).
"""
import gzip
import json
import os
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
START = os.path.join(HERE, "start.sh")
HAVE = shutil.which("nginx") and shutil.which("envsubst")

BASE_ENV = {
    "THYRON_API_BASE_URL": "https://api.eu-1.thyron.example/api/v1",
    "THYRON_OIDC_ISSUER": "https://id.customer.example/realms/ministry",
    "THYRON_OIDC_CLIENT_ID": "thyron-client-portal",
}


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Site:
    def __init__(self, extra_env=None, installable=True):
        self.dir = tempfile.mkdtemp(prefix="thyron-web-test-")
        os.chmod(self.dir, 0o755)
        self.root = os.path.join(self.dir, "root")
        os.makedirs(os.path.join(self.root, "assets"))
        with open(os.path.join(self.root, "index.html"), "w") as f:
            f.write('<!doctype html><html lang="en"><title>t</title><script type="module" src="/assets/app-3f2a9c.js"></script></html>')
        with open(os.path.join(self.root, "assets", "app-3f2a9c.js"), "w") as f:
            f.write("export {};\n")
        # A large chunk with the gzip copy the image makes at build time (Dockerfile).
        big = ("export const x = " + json.dumps(["thyron"] * 2000) + ";\n").encode()
        with open(os.path.join(self.root, "assets", "chunk-9b1c2d.js"), "wb") as f:
            f.write(big)
        with open(os.path.join(self.root, "assets", "chunk-9b1c2d.js.gz"), "wb") as f:
            f.write(gzip.compress(big, mtime=0))
        if installable:  # what the applications' build adds for mobile access (packages/web-core/pwa)
            os.makedirs(os.path.join(self.root, "icons"))
            with open(os.path.join(self.root, "manifest.webmanifest"), "w") as f:
                json.dump({"name": "THYRON", "start_url": "/", "display": "standalone"}, f)
            with open(os.path.join(self.root, "sw.js"), "w") as f:
                f.write('self.THYRON_SHELL = {"version":"v1","assets":["/assets/app-3f2a9c.js"]};\n')
            with open(os.path.join(self.root, "icons", "icon-192.png"), "wb") as f:
                f.write(b"\x89PNG\r\n\x1a\n")
            with open(os.path.join(self.root, "icons", "icon.svg"), "w") as f:
                f.write('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>')
        for d, _, files in os.walk(self.dir):
            os.chmod(d, 0o755)
            for name in files:
                os.chmod(os.path.join(d, name), 0o644)
        self.port = free_port()
        self.env = {"PATH": os.environ["PATH"], "THYRON_RUNTIME_DIR": os.path.join(self.dir, "run"), "THYRON_WEB_ROOT": self.root,
                    "THYRON_WEB_TEMPLATES": HERE, "THYRON_WEB_PORT": str(self.port), **BASE_ENV, **(extra_env or {})}
        self.proc = None

    def run_check(self):
        return subprocess.run(["sh", START, "--check"], env=self.env, capture_output=True, text=True)

    def start(self):
        os.makedirs(self.env["THYRON_RUNTIME_DIR"], mode=0o777, exist_ok=True)
        os.chmod(self.env["THYRON_RUNTIME_DIR"], 0o777)
        self.proc = subprocess.Popen(["sh", START], env=self.env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        for _ in range(50):
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{self.port}/healthz", timeout=1)
                return self
            except (urllib.error.URLError, ConnectionError):
                time.sleep(0.1)
        raise RuntimeError("web server did not start: " + self.proc.stderr.read().decode())

    def get(self, path, method="GET", headers=None):
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", method=method, headers=headers or {})
        try:
            with urllib.request.urlopen(req, timeout=2) as r:
                return r.status, dict(r.headers), r.read()
        except urllib.error.HTTPError as e:
            return e.code, dict(e.headers), e.read()

    def stop(self):
        if self.proc:
            self.proc.terminate()
            self.proc.wait(timeout=5)
        shutil.rmtree(self.dir, ignore_errors=True)


@unittest.skipUnless(HAVE, "nginx and envsubst are needed")
class WebServer(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.site = Site({"THYRON_OIDC_AUDIENCE": "thyron-api", "THYRON_OIDC_SCOPES": "profile email offline_access",
                         "THYRON_CSP_CONNECT_EXTRA": "https://login.idp.example"}).start()

    @classmethod
    def tearDownClass(cls):
        cls.site.stop()

    def test_runtime_config(self):
        status, headers, body = self.site.get("/config.json")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertIn("application/json", headers["Content-Type"])
        self.assertEqual(json.loads(body), {
            "apiBaseUrl": "https://api.eu-1.thyron.example/api/v1", "issuer": "https://id.customer.example/realms/ministry",
            "clientId": "thyron-client-portal", "audience": "thyron-api", "scopes": ["profile", "email", "offline_access"]})

    def test_strict_csp_and_security_headers(self):
        for path in ("/", "/config.json", "/assets/app-3f2a9c.js", "/healthz"):
            _, h, _ = self.site.get(path)
            csp = h["Content-Security-Policy"]
            self.assertIn("default-src 'self'", csp)
            self.assertIn("script-src 'self';", csp)
            self.assertNotIn("unsafe-inline", csp)
            self.assertNotIn("unsafe-eval", csp)
            self.assertIn("frame-ancestors 'none'", csp)
            self.assertIn("connect-src 'self' https://api.eu-1.thyron.example https://id.customer.example https://login.idp.example;", csp)
            self.assertIn("max-age=63072000", h["Strict-Transport-Security"])
            self.assertEqual(h["X-Content-Type-Options"], "nosniff")
            self.assertEqual(h["Referrer-Policy"], "no-referrer")
            self.assertIn("camera=()", h["Permissions-Policy"])
            self.assertNotIn("/", h.get("Server", ""), "no server version")

    def test_caching(self):
        status, h, body = self.site.get("/")
        self.assertEqual((status, h["Cache-Control"]), (200, "no-cache"))
        self.assertIn(b"<!doctype html>", body)
        status, h, _ = self.site.get("/workspaces/42/content")  # a client-side route
        self.assertEqual((status, h["Cache-Control"]), (200, "no-cache"))
        status, h, _ = self.site.get("/assets/app-3f2a9c.js")
        self.assertEqual((status, h["Cache-Control"]), (200, "public, max-age=31536000, immutable"))
        status, h, _ = self.site.get("/assets/missing-0000.js")
        self.assertEqual(status, 404, "a missing asset is not answered with the application shell")
        self.assertEqual(h["Cache-Control"], "no-store", "a missing asset is never cached for a year")

    def test_compressed_assets(self):
        # M22: the build-time gzip copy is served to browsers that accept it, with Vary, and the plain file otherwise.
        status, h, body = self.site.get("/assets/chunk-9b1c2d.js", headers={"Accept-Encoding": "gzip"})
        self.assertEqual((status, h.get("Content-Encoding")), (200, "gzip"))
        self.assertEqual(h["Vary"], "Accept-Encoding")
        self.assertEqual(h["Cache-Control"], "public, max-age=31536000, immutable")
        self.assertTrue(gzip.decompress(body).startswith(b"export const x"))
        status, h, body = self.site.get("/assets/chunk-9b1c2d.js")
        self.assertEqual((status, h.get("Content-Encoding")), (200, None))
        self.assertTrue(body.startswith(b"export const x"))
        # An unchanged asset revalidated by its ETag keeps the year-long caching.
        etag = self.site.get("/assets/chunk-9b1c2d.js")[1]["ETag"]
        status, h, _ = self.site.get("/assets/chunk-9b1c2d.js", headers={"If-None-Match": etag})
        self.assertEqual((status, h["Cache-Control"]), (304, "public, max-age=31536000, immutable"))

    def test_installable_application(self):
        # Mobile access: the manifest, the shell service worker and the icons, each with its type and caching.
        status, h, body = self.site.get("/manifest.webmanifest")
        self.assertEqual((status, h["Content-Type"], h["Cache-Control"]), (200, "application/manifest+json", "no-cache"))
        self.assertEqual(json.loads(body)["name"], "THYRON")
        status, h, body = self.site.get("/sw.js")
        self.assertEqual((status, h["Cache-Control"]), (200, "no-cache"))
        self.assertTrue(h["Content-Type"].startswith("text/javascript"), h["Content-Type"])
        self.assertIn(b"THYRON_SHELL", body)
        status, h, _ = self.site.get("/icons/icon-192.png")
        self.assertEqual((status, h["Content-Type"], h["Cache-Control"]), (200, "image/png", "public, max-age=86400"))
        status, h, _ = self.site.get("/icons/icon.svg")
        self.assertEqual((status, h["Content-Type"]), (200, "image/svg+xml"))
        # Missing files are 404, never the application shell (a worker or manifest must not be HTML).
        self.assertEqual(self.site.get("/icons/missing.png")[0], 404)
        self.assertEqual(self.site.get("/icons/.hidden")[0], 404)
        for path in ("/manifest.webmanifest", "/sw.js", "/icons/icon-192.png"):
            _, h, _ = self.site.get(path)
            csp = h["Content-Security-Policy"]
            self.assertIn("manifest-src 'self'", csp)
            self.assertIn("worker-src 'self'", csp)
            self.assertNotIn("unsafe-inline", csp)
            self.assertEqual(h["X-Content-Type-Options"], "nosniff")
            self.assertEqual(self.site.get(path, method="POST")[0], 403)
        # The runtime configuration stays uncached, whatever the worker does.
        self.assertEqual(self.site.get("/config.json")[1]["Cache-Control"], "no-store")

    def test_refuses_writes_and_hidden_files(self):
        self.assertEqual(self.site.get("/", method="POST")[0], 403)
        self.assertEqual(self.site.get("/.env")[0], 404)


@unittest.skipUnless(HAVE, "nginx and envsubst are needed")
class NotInstallable(unittest.TestCase):
    """An application built without the manifest and worker: their addresses are 404, not the shell."""

    def test_missing_manifest_and_worker_are_not_found(self):
        site = Site(installable=False).start()
        try:
            for path in ("/manifest.webmanifest", "/sw.js", "/icons/icon-192.png"):
                self.assertEqual(site.get(path)[0], 404, path)
        finally:
            site.stop()


@unittest.skipUnless(HAVE, "nginx and envsubst are needed")
class StartupRefusals(unittest.TestCase):
    def refused(self, env, pattern):
        site = Site(env)
        try:
            r = site.run_check()
            self.assertNotEqual(r.returncode, 0, r.stderr)
            self.assertRegex(r.stderr, pattern)
        finally:
            site.stop()

    def test_valid_configuration_passes(self):
        site = Site()
        try:
            r = site.run_check()
            self.assertEqual(r.returncode, 0, r.stderr)
        finally:
            site.stop()

    def test_missing_settings(self):
        for k in BASE_ENV:
            self.refused({k: ""}, k)

    def test_plain_http_outside_loopback(self):
        self.refused({"THYRON_API_BASE_URL": "http://api.example/api/v1"}, "THYRON_API_BASE_URL")
        self.refused({"THYRON_OIDC_ISSUER": "http://id.example"}, "THYRON_OIDC_ISSUER")

    def test_injection_is_refused(self):
        self.refused({"THYRON_API_BASE_URL": 'https://api.example/"; add_header X 1; "'}, "THYRON_API_BASE_URL")
        self.refused({"THYRON_OIDC_CLIENT_ID": 'a","x":"y'}, "THYRON_OIDC_CLIENT_ID")
        self.refused({"THYRON_CSP_CONNECT_EXTRA": "https://ok.example 'unsafe-inline'"}, "THYRON_CSP_CONNECT_EXTRA")
        self.refused({"THYRON_OIDC_ISSUER": "https://user:pw@id.example"}, "THYRON_OIDC_ISSUER")

    def test_audience_length_and_characters(self):
        self.refused({"THYRON_OIDC_AUDIENCE": "a" * 257}, "THYRON_OIDC_AUDIENCE")
        self.refused({"THYRON_OIDC_AUDIENCE": 'api","x":"y'}, "THYRON_OIDC_AUDIENCE")
        site = Site({"THYRON_OIDC_AUDIENCE": "a" * 256})
        try:
            r = site.run_check()
            self.assertEqual(r.returncode, 0, r.stderr)
        finally:
            site.stop()

    def test_page_speed_beacon_switch(self):
        # M22: off unless THYRON_RUM_ENABLED=true; anything else is refused.
        self.refused({"THYRON_RUM_ENABLED": "yes"}, "THYRON_RUM_ENABLED")
        for value, expected in (("", None), ("false", None), ("true", True)):
            site = Site({"THYRON_RUM_ENABLED": value} if value else None)
            try:
                self.assertEqual(site.run_check().returncode, 0)
                with open(os.path.join(site.env["THYRON_RUNTIME_DIR"], "config.json")) as f:
                    self.assertEqual(json.load(f).get("rum"), expected, value)
            finally:
                site.stop()

    def test_loopback_http_for_local_development(self):
        site = Site({"THYRON_API_BASE_URL": "http://127.0.0.1:8080/api/v1", "THYRON_OIDC_ISSUER": "http://127.0.0.1:9410"})
        try:
            self.assertEqual(site.run_check().returncode, 0)
        finally:
            site.stop()


if __name__ == "__main__":
    unittest.main()
