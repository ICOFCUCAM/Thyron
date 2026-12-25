#!/usr/bin/env python3
"""Second boot stage of a THYRON stack on Contabo (M19): join, database, backups.

cloud-init installs and hardens every server but holds no secret (user data
is kept in Terraform state and by Contabo). This tool then does what needs a
secret, over SSH, passing each secret on the remote command's stdin: never
on a command line, never in Terraform state, never printed.

    terraform output -json bootstrap_inventory > inventory.json
    python3 -I infra/tools/contabo_bootstrap.py --inventory inventory.json \\
        --step wait|kubernetes|database|backup|redis|unlock|all \\
        [--db-tls-dir DIR] [--redis-tls-dir DIR] [--writer-inventory FILE] \\
        [--only-server NAME] [--accept-new-host-keys] [--ssh-user admin] \\
        [--execute]

Without --execute it prints what it would do (a dry run) and checks that the
secrets it needs are present, without reading them out.

Steps:
  wait        every server has finished cloud-init (and k3s is installed on cluster nodes)
  kubernetes  the first server creates the cluster; the others join with its
              token, read from it over SSH (it never leaves the two SSH sessions)
  database    opens the encrypted volume on both database servers, then:
              writer region: db-0 primary, db-1 its standby (replication slot);
              replica region: db-0 a standby of the writer (slot on the writer,
              --writer-inventory), db-1 a standby cascading from db-0
  backup      pgBackRest keys and cipher passphrase to both database servers;
              the primary creates the stanza and checks WAL archiving
  redis       data planes: primary and replica, TLS, password
  unlock      after a reboot: opens the encrypted volume and starts PostgreSQL
              (with --only-server for one server)
  all         wait, kubernetes, database, backup, redis

Secrets come from the environment (fill it from the secret store, e.g.
`read -rs` or the store's own CLI; never put them in a file in the repository):
  THYRON_DB_VOLUME_KEY             key of the database servers' encrypted volume
  THYRON_DB_REPLICATION_PASSWORD   the replication login (24+ URL-safe characters;
                                   the same in every region of the control plane)
  THYRON_BACKUP_S3_ACCESS_KEY_ID, THYRON_BACKUP_S3_SECRET_ACCESS_KEY
                                   object storage keys (Contabo user management);
                                   THYRON_BACKUP2_S3_* for the backup location if different,
                                   and always when the inventory's backup_copy is at another
                                   provider (e.g. Hetzner, D-48): its own keys, never Contabo's
  THYRON_BACKUP_CIPHER_PASS        pgBackRest's encryption passphrase (losing it loses the backups)
  THYRON_REDIS_PASSWORD            Redis's password
Certificates (public certificate and private key per server, and the CA):
  --db-tls-dir DIR     ca.crt, <server-name>.crt, <server-name>.key
  --redis-tls-dir DIR  the same for the Redis servers

Exit status 0 on success or a clean dry run, 1 when a step fails or a
secret is missing, 2 on a usage error.
"""
import argparse
import json
import os
import re
import subprocess
import sys

NAME = re.compile(r"^[a-z][a-z0-9-]{2,60}$")
IPV4 = re.compile(r"^[0-9]{1,3}(\.[0-9]{1,3}){3}$")
STEPS = ["wait", "kubernetes", "database", "backup", "redis"]
SECRETS = {
    "database": ["THYRON_DB_VOLUME_KEY", "THYRON_DB_REPLICATION_PASSWORD"],
    "backup": ["THYRON_BACKUP_S3_ACCESS_KEY_ID", "THYRON_BACKUP_S3_SECRET_ACCESS_KEY", "THYRON_BACKUP_CIPHER_PASS"],
    "redis": ["THYRON_REDIS_PASSWORD"],
    "unlock": ["THYRON_DB_VOLUME_KEY"],
}
SECOND_PROVIDER_SECRETS = ["THYRON_BACKUP2_S3_ACCESS_KEY_ID", "THYRON_BACKUP2_S3_SECRET_ACCESS_KEY"]


class Failed(Exception):
    pass


def ssh_runner(user, accept_new):
    def run(host, command, stdin=b""):
        opts = ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=" + ("accept-new" if accept_new else "yes"),
                "-o", "ConnectTimeout=20"]
        p = subprocess.run(["ssh"] + opts + [f"{user}@{host}", "--"] + command, input=stdin, capture_output=True)
        return p.returncode, p.stdout.decode(errors="replace"), p.stderr.decode(errors="replace")
    return run


def load_inventory(path):
    with open(path, encoding="utf-8") as f:
        inv = json.load(f)
    if isinstance(inv, dict) and "value" in inv and "name" not in inv:
        inv = inv["value"]  # terraform output -json without the output name
    for k in ("name", "region", "database_role", "k8s_servers", "k8s_agents", "postgres", "redis"):
        if k not in inv:
            raise Failed(f"inventory has no {k}: give terraform output -json bootstrap_inventory")
    for group in ("k8s_servers", "k8s_agents", "postgres", "redis"):
        for s in inv[group]:
            if not NAME.match(s.get("name") or ""):
                raise Failed(f"inventory: bad server name {s.get('name')!r}")
            for a in ("public_ipv4", "private_ipv4"):
                if not IPV4.match(s.get(a) or ""):
                    raise Failed(f"inventory: {s['name']} has no {a} (has the stack been applied?)")
    if inv["database_role"] not in ("writer", "replica"):
        raise Failed("inventory: database_role must be writer or replica")
    if inv["database_role"] == "replica" and not IPV4.match(inv.get("upstream") or ""):
        raise Failed("inventory: a replica region names its writer's address (upstream)")
    return inv


class Bootstrap:
    def __init__(self, args, inv, run, out, env):
        self.a, self.inv, self.run, self.out, self.env = args, inv, run, out, env

    def secret(self, name):
        v = self.env.get(name, "")
        if not v:
            raise Failed(f"{name} is not set")
        return v

    def remote(self, server, command, stdin=b"", what=None):
        label = what or " ".join(command[:3])
        if not self.a.execute:
            self.out(f"would run on {server['name']}: {label}" + (" (secret on stdin)" if stdin else ""))
            return ""
        rc, stdout, stderr = self.run(server["public_ipv4"], ["sudo", "-n"] + command, stdin)
        if rc != 0:
            last = (stderr.strip().splitlines() or [f"exit {rc}"])[-1][:200]
            raise Failed(f"{server['name']}: {label} failed: {last}")
        self.out(f"{server['name']}: {label}: ok")
        return stdout

    def copy_elsewhere(self):
        """The second backup copy is at another provider than Contabo (inventory backup_copy)."""
        return ((self.inv.get("backup_copy") or {}).get("provider") or "contabo") != "contabo"

    def check_secrets(self, steps):
        needed = {n for s in steps for n in SECRETS.get(s, [])}
        if "backup" in steps and self.copy_elsewhere():
            needed |= set(SECOND_PROVIDER_SECRETS)
        missing = sorted(n for n in needed if not self.env.get(n))
        if missing:
            raise Failed("missing in the environment: " + ", ".join(missing))

    def tls(self, directory, server):
        if not directory:
            raise Failed("--db-tls-dir / --redis-tls-dir is required for this step")
        files = {"tls_ca": "ca.crt", "tls_cert": f"{server['name']}.crt", "tls_key": f"{server['name']}.key"}
        out = {}
        for k, fn in files.items():
            p = os.path.join(directory, fn)
            if not os.path.isfile(p):
                raise Failed(f"{p} is missing")
            with open(p, encoding="utf-8") as f:
                out[k] = f.read()
        return out

    # --- steps -----------------------------------------------------------

    def wait(self):
        for group in ("k8s_servers", "k8s_agents", "postgres", "redis"):
            for s in self.inv[group]:
                self.remote(s, ["cloud-init", "status", "--wait"], what="cloud-init finished")
                if group.startswith("k8s"):
                    self.remote(s, ["test", "-x", "/usr/local/bin/k3s"], what="k3s installed (checksum verified)")

    def kubernetes(self):
        first, *others = self.inv["k8s_servers"]
        self.remote(first, ["/usr/local/sbin/thyron-k3s-join", "init", first["private_ipv4"]], what="create the cluster")
        token = self.remote(first, ["cat", "/var/lib/rancher/k3s/server/token"], what="read the join token").strip()
        if self.a.execute and not token:
            raise Failed(f"{first['name']}: no join token")
        token_b = token.encode() if self.a.execute else b"x"
        for s in others:
            self.remote(s, ["/usr/local/sbin/thyron-k3s-join", "server", s["private_ipv4"], first["private_ipv4"]], token_b, "join as server")
        for s in self.inv["k8s_agents"]:
            self.remote(s, ["/usr/local/sbin/thyron-k3s-join", "agent", s["private_ipv4"], first["private_ipv4"]], token_b, "join as agent")
        del token, token_b

    def database(self):
        db0, db1 = self.inv["postgres"][:2]
        key = self.secret("THYRON_DB_VOLUME_KEY").encode()
        size = str(int(self.inv.get("volume_gb") or 0))
        if size == "0":
            raise Failed("inventory has no volume_gb")
        for s in (db0, db1):
            self.remote(s, ["/usr/local/sbin/thyron-postgres", "volume", size], key, "create and open the encrypted volume")
        pw = self.secret("THYRON_DB_REPLICATION_PASSWORD")
        if not re.match(r"^[A-Za-z0-9_-]{24,}$", pw):
            raise Failed("THYRON_DB_REPLICATION_PASSWORD must be 24 or more URL-safe characters")
        payload = lambda s: json.dumps(dict(self.tls(self.a.db_tls_dir, s), replication_password=pw)).encode()  # noqa: E731
        slot1 = db1["name"].replace("-", "_")
        if self.inv["database_role"] == "writer":
            self.remote(db0, ["/usr/local/sbin/thyron-postgres", "primary"], payload(db0), "create the primary")
        else:
            if not self.a.writer_inventory:
                raise Failed("a replica region needs --writer-inventory, to create its replication slot on the writer")
            writer = load_inventory(self.a.writer_inventory)
            if writer["database_role"] != "writer" or writer["postgres"][0]["public_ipv4"] != self.inv["upstream"]:
                raise Failed("--writer-inventory is not the writer this region follows (upstream)")
            slot0 = db0["name"].replace("-", "_")
            self.remote(writer["postgres"][0], ["/usr/local/sbin/thyron-postgres", "slot", slot0], what=f"replication slot {slot0} on the writer")
            self.remote(db0, ["/usr/local/sbin/thyron-postgres", "standby", self.inv["upstream"], slot0], payload(db0),
                        "follow the writer (cross-region standby)")
        self.remote(db0, ["/usr/local/sbin/thyron-postgres", "slot", slot1], what=f"replication slot {slot1}")
        self.remote(db1, ["/usr/local/sbin/thyron-postgres", "standby", db0["private_ipv4"], slot1], payload(db1), "follow db-0 (standby)")
        del key, pw

    def backup(self):
        repo1 = {"access_key_id": self.secret("THYRON_BACKUP_S3_ACCESS_KEY_ID"),
                 "secret_access_key": self.secret("THYRON_BACKUP_S3_SECRET_ACCESS_KEY"),
                 "cipher_pass": self.secret("THYRON_BACKUP_CIPHER_PASS")}
        if self.copy_elsewhere():
            # Another provider's store never receives Contabo's keys (D-48).
            repo2 = {"access_key_id": self.secret("THYRON_BACKUP2_S3_ACCESS_KEY_ID"),
                     "secret_access_key": self.secret("THYRON_BACKUP2_S3_SECRET_ACCESS_KEY"),
                     "cipher_pass": repo1["cipher_pass"]}
        else:
            repo2 = {"access_key_id": self.env.get("THYRON_BACKUP2_S3_ACCESS_KEY_ID") or repo1["access_key_id"],
                     "secret_access_key": self.env.get("THYRON_BACKUP2_S3_SECRET_ACCESS_KEY") or repo1["secret_access_key"],
                     "cipher_pass": repo1["cipher_pass"]}
        payload = json.dumps({"repos": {"1": repo1, "2": repo2}}).encode()
        for s in self.inv["postgres"]:
            self.remote(s, ["/usr/local/sbin/thyron-postgres", "backup"], payload, "backup settings")
        del payload, repo1, repo2

    def redis(self):
        if not self.inv["redis"]:
            self.out("no Redis servers in this stack (the control plane has none)")
            return
        pw = self.secret("THYRON_REDIS_PASSWORD")
        r0, *rest = self.inv["redis"]
        body = lambda s: json.dumps(dict(self.tls(self.a.redis_tls_dir, s), password=pw)).encode()  # noqa: E731
        self.remote(r0, ["/usr/local/sbin/thyron-redis", "primary", r0["private_ipv4"]], body(r0), "Redis primary")
        for s in rest:
            self.remote(s, ["/usr/local/sbin/thyron-redis", "replica", s["private_ipv4"], r0["private_ipv4"]], body(s), "Redis replica")
        del pw

    def unlock(self):
        key = self.secret("THYRON_DB_VOLUME_KEY").encode()
        targets = [s for s in self.inv["postgres"] if not self.a.only_server or s["name"] == self.a.only_server]
        if not targets:
            raise Failed(f"no database server named {self.a.only_server}")
        for s in targets:
            self.remote(s, ["/usr/local/sbin/thyron-postgres", "unlock"], key, "open the encrypted volume and start PostgreSQL")
        del key


def main(argv, run=None, out=print, env=None):
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--inventory", required=True)
    p.add_argument("--step", required=True, choices=STEPS + ["unlock", "all"])
    p.add_argument("--db-tls-dir")
    p.add_argument("--redis-tls-dir")
    p.add_argument("--writer-inventory")
    p.add_argument("--only-server")
    p.add_argument("--ssh-user", default="admin")
    p.add_argument("--accept-new-host-keys", action="store_true",
                   help="trust a server's host key on first contact (compare it with the console's cloud-init output first)")
    p.add_argument("--execute", action="store_true")
    try:
        args = p.parse_args(argv)
    except SystemExit as e:
        return 2 if e.code else 0
    env = os.environ if env is None else env
    steps = STEPS if args.step == "all" else [args.step]
    try:
        inv = load_inventory(args.inventory)
        b = Bootstrap(args, inv, run or ssh_runner(args.ssh_user, args.accept_new_host_keys), out, env)
        b.check_secrets([s for s in steps if s != "redis" or inv["redis"]])
        out(f"stack {inv['name']} in {inv['region']} ({inv['database_role']} database): {', '.join(steps)}"
            + ("" if args.execute else " (dry run)"))
        for s in steps:
            getattr(b, s)()
        if not args.execute:
            out("dry run: nothing changed (add --execute)")
        return 0
    except (Failed, OSError, ValueError) as e:
        out(f"failed: {e}")
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
