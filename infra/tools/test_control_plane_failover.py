#!/usr/bin/env python3
"""Tests for the control-plane failover tool.

Run: python3 -I infra/tools/test_control_plane_failover.py
"""
import json
import os
import shutil
import stat
import sys
import tempfile
import textwrap
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import control_plane_failover as f  # noqa: E402

OVERLAYS = os.path.join(os.path.dirname(HERE), "k8s", "overlays")
WRITER_ARN = "arn:aws:rds:region-a:666666666666:db:thyron-cp-region-a"
SECRET_URL = "postgres://thyron_api:not-a-real-password@thyron-cp-region-a.example.invalid:5432/thyron?sslmode=verify-full"


class FakeProvider(f.Provider):
    def __init__(self, writer_up=False, target_role="replica", lag=2.0, source=WRITER_ARN):
        self.db = {
            "region-a": f.DbStatus(True, writer_up, "writer", None, "thyron-cp-region-a.example.invalid", WRITER_ARN),
            "region-b": f.DbStatus(True, True, target_role, source if target_role == "replica" else None,
                                   "thyron-cp-region-b.example.invalid", "arn:aws:rds:region-b:666666666666:db:thyron-cp-region-b", lag),
        }
        if not writer_up:
            self.db["region-a"] = f.DbStatus(False, reachable=False, endpoint=None)
            self.db["region-a"].endpoint = "thyron-cp-region-a.example.invalid"
            self.db["region-a"].reference = WRITER_ARN
        self.promoted = []
        self.secrets = {("region-a", "thyron/core-api"): None,
                        ("region-b", "thyron/core-api"): {"DATABASE_URL": SECRET_URL, "VAULT_TOKEN": "x"}}
        self.written = []

    def status(self, region, identifier):
        return self.db[region]

    def promote(self, region, identifier):
        self.promoted.append((region, identifier))
        d = self.db[region]
        self.db[region] = f.DbStatus(True, True, "writer", None, d.endpoint, d.reference)

    def read_secret(self, region, secret_id):
        v = self.secrets[(region, secret_id)]
        if v is None:
            raise RuntimeError("region unreachable")
        return json.loads(json.dumps(v))

    def write_secret(self, region, secret_id, value):
        self.written.append((region, secret_id, value))
        self.secrets[(region, secret_id)] = value


BASE = ["--regions", "region-a,region-b", "--writer", "region-a", "--to", "region-b"]


class Failover(unittest.TestCase):
    def run_tool(self, argv, provider):
        lines = []
        code = f.main(argv, provider=provider, out=lines.append, sleep=lambda s: None)
        return code, "\n".join(lines)

    def test_dry_run_changes_nothing(self):
        p = FakeProvider()
        code, out = self.run_tool(BASE, p)
        self.assertEqual(code, 0, out)
        self.assertIn("dry run", out)
        self.assertEqual(p.promoted, [])

    def test_region_list_checked_against_the_overlays(self):
        code, out = self.run_tool(BASE + ["--overlays", OVERLAYS], FakeProvider())
        self.assertEqual(code, 0, out)
        code, out = self.run_tool(["--regions", "region-a,region-c", "--writer", "region-a", "--to", "region-c", "--overlays", OVERLAYS],
                                  FakeProvider())
        self.assertEqual(code, 1)
        self.assertIn("CONTROL_PLANE_REGIONS", out)

    def test_refusals(self):
        cases = [
            (["--regions", "region-a", "--writer", "region-a", "--to", "region-a"], "at least two"),
            (["--regions", "region-a,region-b", "--writer", "region-a", "--to", "region-x"], "not a control-plane region"),
            (["--regions", "region-a,region-b", "--writer", "region-a", "--to", "region-a"], "already holds the writer"),
        ]
        for argv, msg in cases:
            code, out = self.run_tool(argv, FakeProvider())
            self.assertEqual(code, 1, argv)
            self.assertIn(msg, out)

    def test_target_must_be_a_replica_of_the_writer(self):
        code, out = self.run_tool(BASE, FakeProvider(target_role="writer"))
        self.assertEqual(code, 1)
        self.assertIn("not a replica", out)
        code, out = self.run_tool(BASE, FakeProvider(source="arn:aws:rds:region-c:666666666666:db:other"))
        self.assertEqual(code, 1)
        self.assertIn("replicates", out)

    def test_available_writer_needs_planned_and_no_lag(self):
        code, out = self.run_tool(BASE, FakeProvider(writer_up=True))
        self.assertEqual(code, 1)
        self.assertIn("--planned", out)
        code, out = self.run_tool(BASE + ["--planned", "--max-lag-seconds", "1"], FakeProvider(writer_up=True, lag=5))
        self.assertEqual(code, 1)
        self.assertIn("lags", out)
        code, out = self.run_tool(BASE + ["--planned", "--max-lag-seconds", "10"], FakeProvider(writer_up=True, lag=5))
        self.assertEqual(code, 0, out)

    def test_execute_needs_confirmation(self):
        p = FakeProvider()
        code, out = self.run_tool(BASE + ["--execute"], p)
        self.assertEqual(code, 1)
        self.assertIn("--confirm region-b", out)
        self.assertEqual(p.promoted, [])

    def test_execute_promotes_and_moves_the_writer_host_without_printing_secrets(self):
        p = FakeProvider()
        code, out = self.run_tool(BASE + ["--execute", "--confirm", "region-b", "--secret", "thyron/core-api:DATABASE_URL"], p)
        self.assertEqual(code, 0, out)
        self.assertEqual(p.promoted, [("region-b", "thyron-cp-region-b")])
        self.assertEqual(len(p.written), 1)
        url = p.written[0][2]["DATABASE_URL"]
        self.assertEqual(url, SECRET_URL.replace("thyron-cp-region-a.example.invalid", "thyron-cp-region-b.example.invalid"))
        self.assertEqual(p.written[0][2]["VAULT_TOKEN"], "x")
        self.assertNotIn("not-a-real-password", out)
        self.assertIn("secret not rewritten: region-a", out)
        self.assertIn('writer_region = "region-b"', out)

    def test_replace_host_keeps_user_port_and_path(self):
        self.assertEqual(f.replace_host("postgres://u:p@old.invalid:5432/db", "old.invalid", "new.invalid"), "postgres://u:p@new.invalid:5432/db")
        self.assertIsNone(f.replace_host("postgres://u:p@other.invalid/db", "old.invalid", "new.invalid"))


class AwsAdapter(unittest.TestCase):
    """The reference adapter's command lines, against a fake aws command."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.log = os.path.join(self.tmp, "calls.jsonl")
        self.aws = os.path.join(self.tmp, "aws")
        with open(self.aws, "w", encoding="utf-8") as fh:
            fh.write(textwrap.dedent(f"""\
                #!{sys.executable} -I
                import json, sys
                a = sys.argv[1:]
                rec = {{"argv": a}}
                if "--secret-string" in a:
                    rec["file_value"] = open(a[a.index("--secret-string") + 1][len("file://"):]).read()
                open({self.log!r}, "a").write(json.dumps(rec) + "\\n")
                if a[:2] == ["rds", "describe-db-instances"]:
                    ident = a[a.index("--db-instance-identifier") + 1]
                    region = a[a.index("--region") + 1]
                    db = {{"DBInstanceStatus": "available", "DBInstanceArn": "arn:aws:rds:%s:666666666666:db:%s" % (region, ident),
                           "Endpoint": {{"Address": ident + ".example.invalid"}}}}
                    if region == "region-b":
                        db["ReadReplicaSourceDBInstanceIdentifier"] = {WRITER_ARN!r}
                    print(json.dumps({{"DBInstances": [db]}}))
                elif a[:2] == ["cloudwatch", "get-metric-statistics"]:
                    print(json.dumps({{"Datapoints": [{{"Timestamp": "2026-01-01T00:00:00Z", "Maximum": 3.0}}]}}))
                elif a[:2] == ["secretsmanager", "get-secret-value"]:
                    print(json.dumps({{"SecretString": json.dumps({{"DATABASE_URL": {SECRET_URL!r}}})}}))
                else:
                    print("{{}}")
                """))
        os.chmod(self.aws, stat.S_IRWXU)

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def calls(self):
        with open(self.log, encoding="utf-8") as fh:
            return [json.loads(x) for x in fh]

    def test_status_promote_and_secret_write(self):
        a = f.AwsProvider(aws=self.aws)
        st = a.status("region-b", "thyron-cp-region-b")
        self.assertEqual((st.role, st.source, st.lag_seconds), ("replica", WRITER_ARN, 3.0))
        self.assertEqual(a.status("region-a", "thyron-cp-region-a").role, "writer")
        a.promote("region-b", "thyron-cp-region-b")
        a.write_secret("region-b", "thyron/core-api", {"DATABASE_URL": SECRET_URL})
        calls = self.calls()
        promote = [c["argv"] for c in calls if c["argv"][:2] == ["rds", "promote-read-replica"]]
        self.assertEqual(promote[0][:6], ["rds", "promote-read-replica", "--db-instance-identifier", "thyron-cp-region-b", "--region", "region-b"])
        put = [c for c in calls if c["argv"][:2] == ["secretsmanager", "put-secret-value"]][0]
        self.assertNotIn("not-a-real-password", " ".join(put["argv"]))
        self.assertIn("not-a-real-password", put["file_value"])
        self.assertFalse(os.path.exists(put["argv"][put["argv"].index("--secret-string") + 1][len("file://"):]))


class ContaboAdapter(unittest.TestCase):
    """The Contabo adapter against simulated database servers and secret stores."""

    def make(self, writer_up=False):
        servers = {
            "thyron-cp-region-a-db-0": {"in_recovery": False, "upstream": None, "lag_seconds": None, "public_ipv4": "192.0.2.10"},
            "thyron-cp-region-b-db-0": {"in_recovery": True, "upstream": "192.0.2.10", "lag_seconds": 1.5, "public_ipv4": "192.0.2.20"},
        }
        store = {"https://vault.region-b.example.invalid/v1/thyron/data/core-api": {"data": {"data": {
            "DATABASE_URL": "postgres://thyron_api:not-a-real-password@db.region-a.example.invalid:5432/thyron?sslmode=verify-full"}}}}
        calls = []

        def ssh(host, command):
            calls.append((host, command))
            if host == "thyron-cp-region-a-db-0" and not writer_up:
                raise RuntimeError("ssh: connect to host: Connection timed out")
            if command[-1] == "status":
                return json.dumps(servers[host]) + "\n"
            if command[-1] == "promote":
                servers[host].update(in_recovery=False, upstream=None, lag_seconds=None)
                return "promoted\n"
            raise AssertionError(command)

        def http(method, url, body=None, token=None):
            calls.append((method, url))
            self.assertEqual(token, "vault-token-not-real")
            if url.startswith("https://vault.region-a"):
                raise OSError("unreachable")
            if method == "GET":
                return store[url]
            store[url] = {"data": {"data": body["data"]}}
            return {}

        prov = f.ContaboProvider(ssh=ssh, http=http, endpoint_template="db.{region}.example.invalid",
                                 vault_addr_template="https://vault.{region}.example.invalid", env={"VAULT_TOKEN": "vault-token-not-real"})
        return prov, servers, store, calls

    ARGS = ["--regions", "region-a,region-b", "--writer", "region-a", "--to", "region-b", "--provider", "contabo",
            "--identifier-template", "thyron-cp-{region}-db-0"]

    def test_status_reads_the_server(self):
        prov, _, _, _ = self.make(writer_up=True)
        st = prov.status("region-b", "thyron-cp-region-b-db-0")
        self.assertEqual((st.role, st.source, st.endpoint, st.reference, st.lag_seconds),
                         ("replica", "192.0.2.10", "db.region-b.example.invalid", "192.0.2.20", 1.5))
        lost = self.make()[0].status("region-a", "thyron-cp-region-a-db-0")
        self.assertFalse(lost.exists)
        self.assertFalse(lost.reachable)

    def test_refused_while_the_writer_answers(self):
        prov, _, _, calls = self.make(writer_up=True)
        lines = []
        self.assertEqual(f.main(self.ARGS + ["--execute", "--confirm", "region-b"], provider=prov, out=lines.append), 1)
        self.assertFalse(any(c[-1] == "promote" for _, c in [x for x in calls if isinstance(x[1], list)]))

    def test_promotes_and_moves_the_secret_host(self):
        prov, servers, store, calls = self.make()
        lines = []
        code = f.main(self.ARGS + ["--secret", "thyron/core-api:DATABASE_URL", "--execute", "--confirm", "region-b"],
                      provider=prov, out=lines.append, sleep=lambda s: None)
        out = "\n".join(lines)
        self.assertEqual(code, 0, out)
        self.assertFalse(servers["thyron-cp-region-b-db-0"]["in_recovery"])
        url = store["https://vault.region-b.example.invalid/v1/thyron/data/core-api"]["data"]["data"]["DATABASE_URL"]
        self.assertIn("@db.region-b.example.invalid:5432/", url)
        self.assertNotIn("not-a-real-password", out)
        self.assertIn("docs/runbooks/contabo/database-failover.md", out)

    def test_the_secret_store_must_use_https(self):
        prov = f.ContaboProvider(ssh=lambda h, c: "", http=lambda *a, **k: {}, vault_addr_template="http://vault.{region}.invalid",
                                 env={"VAULT_TOKEN": "t"})
        with self.assertRaises(RuntimeError):
            prov.read_secret("region-b", "thyron/core-api")


if __name__ == "__main__":
    unittest.main(verbosity=1)
