#!/usr/bin/env python3
"""Tests for the Contabo second boot stage (SSH simulated).

Run: python3 -I infra/tools/test_contabo_bootstrap.py
"""
import json
import os
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import contabo_bootstrap as b  # noqa: E402

TOKEN = "K10token-not-a-real-one::server:abc"
ENV = {
    "THYRON_DB_VOLUME_KEY": "volume-key-not-real-0123456789",
    "THYRON_DB_REPLICATION_PASSWORD": "replicationPasswordNotReal_0123",
    "THYRON_BACKUP_S3_ACCESS_KEY_ID": "AKIDNOTREAL",
    "THYRON_BACKUP_S3_SECRET_ACCESS_KEY": "s3-secret-not-real",
    "THYRON_BACKUP_CIPHER_PASS": "cipher-pass-not-real",
    "THYRON_REDIS_PASSWORD": "redis-password-not-real",
}


def server(name, n):
    return {"name": name, "public_ipv4": f"203.0.113.{n}", "private_ipv4": f"10.0.0.{n}"}


def inventory(role="writer", redis=True, upstream=None, prefix="thyron-cp-region-a"):
    return {
        "name": prefix, "region": "region-a", "database_role": role, "upstream": upstream, "volume_gb": 100,
        "k8s_servers": [server(f"{prefix}-k8s-{i}", 10 + i) for i in range(3)],
        "k8s_agents": [server(f"{prefix}-node-{i}", 20 + i) for i in range(3)],
        "postgres": [server(f"{prefix}-db-{i}", 30 + i) for i in range(2)],
        "redis": [server(f"{prefix}-redis-{i}", 40 + i) for i in range(2)] if redis else [],
    }


class FakeSsh:
    def __init__(self, fail_on=None):
        self.calls = []
        self.fail_on = fail_on

    def __call__(self, host, command, stdin=b""):
        self.calls.append((host, command, stdin))
        if self.fail_on and self.fail_on in " ".join(command):
            return 1, "", "something broke\n"
        if command[-1] == "/var/lib/rancher/k3s/server/token":
            return 0, TOKEN + "\n", ""
        return 0, "", ""


class BootstrapTest(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.tls = os.path.join(self.d, "tls")
        os.mkdir(self.tls)
        names = [s["name"] for k in ("postgres", "redis") for s in inventory()[k]] + \
                [s["name"] for s in inventory(prefix="thyron-cp-region-b")["postgres"]]
        with open(os.path.join(self.tls, "ca.crt"), "w") as f:
            f.write("-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----\n")
        for n in names:
            for ext in ("crt", "key"):
                with open(os.path.join(self.tls, f"{n}.{ext}"), "w") as f:
                    f.write(f"{n}.{ext}\n")

    def tearDown(self):
        shutil.rmtree(self.d)

    def write(self, name, inv):
        p = os.path.join(self.d, name)
        with open(p, "w") as f:
            json.dump(inv, f)
        return p

    def run_tool(self, argv, inv, ssh=None, env=None):
        lines = []
        ssh = ssh or FakeSsh()
        code = b.main(["--inventory", self.write("inv.json", inv)] + argv, run=ssh, out=lines.append, env=ENV if env is None else env)
        return code, "\n".join(lines), ssh

    def assert_no_secret_leaks(self, out, ssh):
        joined = out + " ".join(" ".join(c) for _, c, _ in ssh.calls)
        for v in list(ENV.values()) + [TOKEN]:
            self.assertNotIn(v, joined, "a secret reached a command line or the output")

    def test_dry_run_runs_nothing(self):
        code, out, ssh = self.run_tool(["--step", "all", "--db-tls-dir", self.tls, "--redis-tls-dir", self.tls], inventory())
        self.assertEqual(code, 0, out)
        self.assertEqual(ssh.calls, [])
        self.assertIn("dry run", out)

    def test_kubernetes_join_passes_the_token_on_stdin_only(self):
        code, out, ssh = self.run_tool(["--step", "kubernetes", "--execute"], inventory())
        self.assertEqual(code, 0, out)
        init = ssh.calls[0]
        self.assertEqual(init[1], ["sudo", "-n", "/usr/local/sbin/thyron-k3s-join", "init", "10.0.0.10"])
        joins = [c for c in ssh.calls if "thyron-k3s-join" in " ".join(c[1]) and c[1][3] != "init"]
        self.assertEqual(len(joins), 5)  # two servers, three agents
        for host, cmd, stdin in joins:
            self.assertEqual(stdin, TOKEN.encode())
            self.assertEqual(cmd[-1], "10.0.0.10")  # the first server's private address
        self.assert_no_secret_leaks(out, ssh)

    def test_writer_database_primary_then_standby_on_the_private_network(self):
        code, out, ssh = self.run_tool(["--step", "database", "--execute", "--db-tls-dir", self.tls], inventory())
        self.assertEqual(code, 0, out)
        cmds = [(h, c[3:]) for h, c, _ in ssh.calls]
        self.assertEqual(cmds[0], ("203.0.113.30", ["volume", "100"]))
        self.assertIn(("203.0.113.30", ["primary"]), cmds)
        self.assertIn(("203.0.113.30", ["slot", "thyron_cp_region_a_db_1"]), cmds)
        self.assertIn(("203.0.113.31", ["standby", "10.0.0.30", "thyron_cp_region_a_db_1"]), cmds)
        primary = next(s for h, c, s in ssh.calls if c[-1] == "primary")
        payload = json.loads(primary)
        self.assertEqual(payload["replication_password"], ENV["THYRON_DB_REPLICATION_PASSWORD"])
        self.assertIn("BEGIN CERTIFICATE", payload["tls_ca"])
        self.assert_no_secret_leaks(out, ssh)

    def test_replica_region_needs_the_writer_and_follows_it(self):
        inv = inventory(role="replica", upstream="203.0.113.130", prefix="thyron-cp-region-b")
        code, out, _ = self.run_tool(["--step", "database", "--execute", "--db-tls-dir", self.tls], inv)
        self.assertEqual(code, 1)
        self.assertIn("--writer-inventory", out)
        writer = inventory()
        writer["postgres"][0]["public_ipv4"] = "203.0.113.130"
        wp = self.write("writer.json", writer)
        code, out, ssh = self.run_tool(["--step", "database", "--execute", "--db-tls-dir", self.tls, "--writer-inventory", wp], inv)
        self.assertEqual(code, 0, out)
        cmds = [(h, c[3:]) for h, c, _ in ssh.calls]
        self.assertIn(("203.0.113.130", ["slot", "thyron_cp_region_b_db_0"]), cmds)
        self.assertIn(("203.0.113.30", ["standby", "203.0.113.130", "thyron_cp_region_b_db_0"]), cmds)
        self.assertIn(("203.0.113.31", ["standby", "10.0.0.30", "thyron_cp_region_b_db_1"]), cmds)
        self.assertNotIn(("203.0.113.30", ["primary"]), cmds)

    def test_a_writer_inventory_that_is_not_the_upstream_is_refused(self):
        inv = inventory(role="replica", upstream="203.0.113.130", prefix="thyron-cp-region-b")
        wp = self.write("writer.json", inventory())
        code, out, _ = self.run_tool(["--step", "database", "--execute", "--db-tls-dir", self.tls, "--writer-inventory", wp], inv)
        self.assertEqual(code, 1)
        self.assertIn("not the writer", out)

    def test_backup_and_redis_secrets_on_stdin(self):
        code, out, ssh = self.run_tool(["--step", "backup", "--execute"], inventory())
        self.assertEqual(code, 0, out)
        sent = [json.loads(s) for _, c, s in ssh.calls]
        self.assertEqual(len(sent), 2)
        self.assertEqual(sent[0]["repos"]["2"]["secret_access_key"], ENV["THYRON_BACKUP_S3_SECRET_ACCESS_KEY"])
        self.assert_no_secret_leaks(out, ssh)
        code, out, ssh = self.run_tool(["--step", "redis", "--execute", "--redis-tls-dir", self.tls], inventory())
        self.assertEqual(code, 0, out)
        self.assertEqual(ssh.calls[1][1][3:], ["replica", "10.0.0.41", "10.0.0.40"])
        self.assert_no_secret_leaks(out, ssh)

    def test_a_copy_at_another_provider_needs_its_own_keys(self):
        inv = dict(inventory(), backup_copy={"provider": "hetzner", "location": "loc1"})
        code, out, ssh = self.run_tool(["--step", "backup", "--execute"], inv)
        self.assertEqual(code, 1)
        self.assertIn("THYRON_BACKUP2_S3_ACCESS_KEY_ID", out)
        self.assertEqual(ssh.calls, [])
        env = dict(ENV, THYRON_BACKUP2_S3_ACCESS_KEY_ID="HETZNERKEYNOTREAL", THYRON_BACKUP2_S3_SECRET_ACCESS_KEY="hetzner-secret-not-real")
        code, out, ssh = self.run_tool(["--step", "backup", "--execute"], inv, env=env)
        self.assertEqual(code, 0, out)
        repos = [json.loads(s)["repos"] for _, c, s in ssh.calls]
        for r in repos:
            self.assertEqual(r["1"]["secret_access_key"], ENV["THYRON_BACKUP_S3_SECRET_ACCESS_KEY"])
            self.assertEqual(r["2"]["secret_access_key"], "hetzner-secret-not-real")
            self.assertNotEqual(r["2"]["access_key_id"], r["1"]["access_key_id"])
            self.assertEqual(r["2"]["cipher_pass"], ENV["THYRON_BACKUP_CIPHER_PASS"])
        self.assertNotIn("hetzner-secret-not-real", out)
        # A copy at Contabo keeps the fallback to the same keys.
        inv = dict(inventory(), backup_copy={"provider": "contabo", "location": "LOCATION-B"})
        code, out, ssh = self.run_tool(["--step", "backup", "--execute"], inv)
        self.assertEqual(code, 0, out)

    def test_missing_secrets_are_named_not_read(self):
        env = dict(ENV)
        del env["THYRON_BACKUP_CIPHER_PASS"]
        code, out, ssh = self.run_tool(["--step", "all"], inventory(), env=env)
        self.assertEqual(code, 1)
        self.assertIn("THYRON_BACKUP_CIPHER_PASS", out)
        self.assertEqual(ssh.calls, [])

    def test_a_failing_step_stops_and_reports(self):
        code, out, ssh = self.run_tool(["--step", "kubernetes", "--execute"], inventory(), ssh=FakeSsh(fail_on="server 10.0.0.11"))
        self.assertEqual(code, 1)
        self.assertIn("join as server failed: something broke", out)
        self.assertFalse(any("agent" in " ".join(c) for _, c, _ in ssh.calls))

    def test_unlock_one_server(self):
        code, out, ssh = self.run_tool(["--step", "unlock", "--execute", "--only-server", "thyron-cp-region-a-db-1"], inventory())
        self.assertEqual(code, 0, out)
        self.assertEqual([(h, c[3:]) for h, c, _ in ssh.calls], [("203.0.113.31", ["unlock"])])
        self.assertEqual(ssh.calls[0][2], ENV["THYRON_DB_VOLUME_KEY"].encode())

    def test_an_unapplied_stack_is_refused(self):
        inv = inventory()
        inv["postgres"][0]["private_ipv4"] = None
        code, out, _ = self.run_tool(["--step", "wait"], inv)
        self.assertEqual(code, 1)
        self.assertIn("no private_ipv4", out)

    def test_control_plane_has_no_redis_step(self):
        code, out, ssh = self.run_tool(["--step", "redis", "--execute"], inventory(redis=False), env={})
        self.assertEqual(code, 0, out)
        self.assertIn("no Redis servers", out)


if __name__ == "__main__":
    unittest.main(verbosity=1)
