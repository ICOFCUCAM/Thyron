#!/usr/bin/env python3
"""Promote a replica of the global control plane's database (M16).

The global control plane runs active in every region of CONTROL_PLANE_REGIONS,
with one database writer and a cross-region replica in each other region
(infra/terraform/deployments/control_plane). When the writer's region is lost,
this tool promotes the replica of a healthy region and moves the writer
endpoint to it. Runbook: docs/runbooks/control-plane-region-down.md.

    python3 -I infra/tools/control_plane_failover.py \\
        --regions region-a,region-b --writer region-a --to region-b \\
        [--overlays infra/k8s/overlays] [--provider aws] \\
        [--identifier-template thyron-cp-{region}] \\
        [--secret thyron/core-api:DATABASE_URL --secret thyron/control-plane:PLATFORM_DATABASE_URL] \\
        [--planned --max-lag-seconds 0] \\
        [--execute --confirm region-b]

Without --execute it only checks and prints the plan (a dry run). It refuses:
  - a region list with fewer than two regions, repeats, or one that differs
    from the control-plane overlays' CONTROL_PLANE_REGIONS (--overlays);
  - a target that is not a control-plane region, is the writer, or is not an
    available replica of the writer;
  - a writer that is still available, unless --planned (a switchover after
    staff writes were stopped), and then a replica lagging more than
    --max-lag-seconds;
  - --execute without --confirm naming the target region.
It never prints a secret: with --secret it rewrites only the host of the named
URL properties in each region's secret store, from the old writer's endpoint
to the new one, and reports which properties changed.

The provider is an adapter (class Provider); AwsProvider, using the aws
command line, is the reference implementation, matching
infra/terraform/modules/aws/control-plane-region. ContaboProvider (M19,
--provider contabo) matches infra/terraform/modules/contabo/control-plane-region:
PostgreSQL on servers it reaches over SSH by the database server's name
(--identifier-template, e.g. thyron-cp-{region}-db-0, resolved by the
operator's SSH configuration), promotion with pg_promote, and the regions'
Vault-compatible secret stores (--vault-addr-template, VAULT_TOKEN in the
environment). Exit status 0 on success or a clean dry run, 1 when refused,
2 on a usage error.
"""
import argparse
import datetime
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
REGION_CODE = re.compile(r"^[a-z0-9][a-z0-9-]{1,40}$")


class Refused(Exception):
    pass


class DbStatus:
    """What a provider reports about one region's control-plane database."""

    def __init__(self, exists, available=False, role=None, source=None, endpoint=None, reference=None, lag_seconds=None,
                 reachable=True):
        self.exists = exists
        self.available = available
        self.role = role  # "writer" or "replica"
        self.source = source  # provider reference of the writer it replicates
        self.endpoint = endpoint
        self.reference = reference
        self.lag_seconds = lag_seconds
        self.reachable = reachable


class Provider:
    """Interface every provider adapter implements."""

    def status(self, region, identifier):
        raise NotImplementedError

    def promote(self, region, identifier):
        raise NotImplementedError

    def read_secret(self, region, secret_id):
        """The secret's JSON object (never printed)."""
        raise NotImplementedError

    def write_secret(self, region, secret_id, value):
        raise NotImplementedError


class AwsProvider(Provider):
    """Reference adapter: Amazon RDS cross-region read replicas, Secrets Manager."""

    def __init__(self, aws="aws"):
        self.aws = aws

    def _run(self, args, stdin=None):
        p = subprocess.run([self.aws] + args + ["--output", "json"], input=stdin, capture_output=True, text=True)
        if p.returncode != 0:
            raise RuntimeError(p.stderr.strip().splitlines()[-1] if p.stderr.strip() else f"aws exited {p.returncode}")
        return json.loads(p.stdout) if p.stdout.strip() else {}

    def status(self, region, identifier):
        try:
            out = self._run(["rds", "describe-db-instances", "--db-instance-identifier", identifier, "--region", region])
        except RuntimeError as e:
            if "DBInstanceNotFound" in str(e):
                return DbStatus(exists=False)
            return DbStatus(exists=False, reachable=False)
        db = (out.get("DBInstances") or [{}])[0]
        source = db.get("ReadReplicaSourceDBInstanceIdentifier")
        st = DbStatus(exists=True, available=db.get("DBInstanceStatus") == "available",
                      role="replica" if source else "writer", source=source,
                      endpoint=(db.get("Endpoint") or {}).get("Address"), reference=db.get("DBInstanceArn"))
        if source:
            now = datetime.datetime.now(datetime.timezone.utc)
            try:
                m = self._run(["cloudwatch", "get-metric-statistics", "--namespace", "AWS/RDS", "--metric-name", "ReplicaLag",
                               "--dimensions", f"Name=DBInstanceIdentifier,Value={identifier}",
                               "--start-time", (now - datetime.timedelta(minutes=10)).strftime("%Y-%m-%dT%H:%M:%SZ"),
                               "--end-time", now.strftime("%Y-%m-%dT%H:%M:%SZ"),
                               "--period", "60", "--statistics", "Maximum", "--region", region])
                points = sorted(m.get("Datapoints") or [], key=lambda p: p.get("Timestamp", ""))
                if points:
                    st.lag_seconds = float(points[-1]["Maximum"])
            except RuntimeError:
                pass
        return st

    def promote(self, region, identifier):
        self._run(["rds", "promote-read-replica", "--db-instance-identifier", identifier, "--region", region])

    def read_secret(self, region, secret_id):
        out = self._run(["secretsmanager", "get-secret-value", "--secret-id", secret_id, "--region", region])
        return json.loads(out["SecretString"])

    def write_secret(self, region, secret_id, value):
        # The value goes through a private temporary file, never the command line.
        d = tempfile.mkdtemp(prefix="thyron-failover-")
        try:
            os.chmod(d, 0o700)
            path = os.path.join(d, "secret.json")
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(value, f)
            self._run(["secretsmanager", "put-secret-value", "--secret-id", secret_id, "--secret-string", f"file://{path}",
                       "--region", region])
        finally:
            shutil.rmtree(d, ignore_errors=True)


class ContaboProvider(Provider):
    """Contabo adapter: self-run PostgreSQL 16 (thyron-postgres on each database
    server, over SSH) and a Vault-compatible KV v2 secret store per region."""

    def __init__(self, ssh=None, http=None, endpoint_template=None, vault_addr_template=None, env=None, ssh_user="admin"):
        self.ssh = ssh or self._ssh
        self.http = http or self._http
        self.endpoint_template = endpoint_template
        self.vault_addr_template = vault_addr_template
        self.env = os.environ if env is None else env
        self.ssh_user = ssh_user

    def _ssh(self, host, command):
        p = subprocess.run(["ssh", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=20",
                            f"{self.ssh_user}@{host}", "--"] + command, capture_output=True, text=True)
        if p.returncode != 0:
            raise RuntimeError(p.stderr.strip().splitlines()[-1] if p.stderr.strip() else f"ssh exited {p.returncode}")
        return p.stdout

    def _http(self, method, url, body=None, token=None):
        import urllib.request
        req = urllib.request.Request(url, method=method, data=json.dumps(body).encode() if body is not None else None,
                                     headers={"X-Vault-Token": token or "", "Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=30) as r:  # noqa: S310 (https only, checked below)
            return json.loads(r.read() or b"{}")

    def status(self, region, identifier):
        # The host name is configuration, so it is known even for a lost server.
        endpoint = self.endpoint_template.format(region=region) if self.endpoint_template else identifier
        try:
            st = json.loads(self.ssh(identifier, ["sudo", "-n", "/usr/local/sbin/thyron-postgres", "status"]).strip() or "{}")
        except (RuntimeError, ValueError):
            return DbStatus(exists=False, reachable=False, endpoint=endpoint)
        replica = bool(st.get("in_recovery"))
        return DbStatus(exists=True, available=True, role="replica" if replica else "writer",
                        source=st.get("upstream") if replica else None, endpoint=endpoint,
                        reference=st.get("public_ipv4"), lag_seconds=st.get("lag_seconds"))

    def promote(self, region, identifier):
        self.ssh(identifier, ["sudo", "-n", "/usr/local/sbin/thyron-postgres", "promote"])

    def _kv_url(self, region, secret_id):
        if not self.vault_addr_template:
            raise RuntimeError("--vault-addr-template is required to rewrite secrets on Contabo")
        addr = self.vault_addr_template.format(region=region).rstrip("/")
        if not addr.startswith("https://"):
            raise RuntimeError("the secret store must be reached over https")
        mount, _, path = secret_id.partition("/")
        if not mount or not path:
            raise RuntimeError(f"secret id {secret_id} must be <mount>/<path>")
        return f"{addr}/v1/{mount}/data/{path}"

    def read_secret(self, region, secret_id):
        token = self.env.get("VAULT_TOKEN")
        if not token:
            raise RuntimeError("VAULT_TOKEN is not set")
        return self.http("GET", self._kv_url(region, secret_id), token=token)["data"]["data"]

    def write_secret(self, region, secret_id, value):
        token = self.env.get("VAULT_TOKEN")
        if not token:
            raise RuntimeError("VAULT_TOKEN is not set")
        self.http("POST", self._kv_url(region, secret_id), body={"data": value}, token=token)


PROVIDERS = {"aws": AwsProvider, "contabo": ContaboProvider}


def split_regions(value):
    return [x.strip() for x in str(value or "").split(",") if x.strip()]


def overlay_regions(overlays_dir):
    """CONTROL_PLANE_REGIONS of every control-plane overlay, as {overlay: (region, [regions])}."""
    sys.path.insert(0, HERE)
    import render_kustomize  # noqa: E402
    found = {}
    for o in sorted(os.listdir(overlays_dir)):
        path = os.path.join(overlays_dir, o)
        if not os.path.isdir(path):
            continue
        docs = render_kustomize.render(path)
        cfg = next((d.get("data") or {} for d in docs if d.get("kind") == "ConfigMap" and d["metadata"].get("name") == "core-api-config"), {})
        if cfg.get("THYRON_PLANE") == "control":
            found[o] = (cfg.get("THYRON_REGION"), split_regions(cfg.get("CONTROL_PLANE_REGIONS")))
    return found


def replace_host(url, old_host, new_host):
    """The URL with its host changed from old_host to new_host, or None if it does not name old_host."""
    try:
        u = urllib.parse.urlsplit(url)
    except ValueError:
        return None
    if u.hostname != old_host:
        return None
    netloc = u.netloc
    at = netloc.rfind("@")
    userinfo, hostport = (netloc[:at + 1], netloc[at + 1:]) if at >= 0 else ("", netloc)
    port = hostport[len(old_host):] if hostport.startswith(old_host) else ""
    return urllib.parse.urlunsplit((u.scheme, userinfo + new_host + port, u.path, u.query, u.fragment))


def plan(args, provider, out):
    regions = split_regions(args.regions)
    if len(regions) < 2 or len(set(regions)) != len(regions) or not all(REGION_CODE.match(r) for r in regions):
        raise Refused("--regions must list at least two distinct region codes (CONTROL_PLANE_REGIONS)")
    if args.writer not in regions:
        raise Refused(f"the writer region {args.writer} is not one of {','.join(regions)}")
    if args.to not in regions:
        raise Refused(f"{args.to} is not a control-plane region ({','.join(regions)}): only the control plane fails over, never a data plane")
    if args.to == args.writer:
        raise Refused(f"{args.to} already holds the writer")
    if args.overlays:
        found = overlay_regions(args.overlays)
        if not found:
            raise Refused(f"no control-plane overlay in {args.overlays}")
        for o, (_, listed) in found.items():
            if set(listed) != set(regions):
                raise Refused(f"overlay {o} lists CONTROL_PLANE_REGIONS {','.join(listed)}, not {','.join(regions)}")
    ident = lambda r: args.identifier_template.format(region=r)  # noqa: E731
    writer = provider.status(args.writer, ident(args.writer))
    target = provider.status(args.to, ident(args.to))
    if not target.exists or not target.available:
        raise Refused(f"the database {ident(args.to)} in {args.to} is not available")
    if target.role != "replica":
        raise Refused(f"the database {ident(args.to)} in {args.to} is not a replica")
    if writer.reference and target.source and target.source not in (writer.reference, ident(args.writer)):
        raise Refused(f"the database in {args.to} replicates {target.source}, not the writer in {args.writer}")
    writer_up = writer.exists and writer.available and writer.role == "writer"
    if writer_up and not args.planned:
        raise Refused(f"the writer in {args.writer} is available: promote only when it is lost, or use --planned "
                      "for a switchover once staff writes are stopped")
    if args.planned:
        if not writer_up:
            raise Refused("--planned is a switchover from an available writer; the writer is not available")
        if target.lag_seconds is None or target.lag_seconds > args.max_lag_seconds:
            raise Refused(f"the replica in {args.to} lags {target.lag_seconds} s, more than --max-lag-seconds {args.max_lag_seconds}")
    out(f"control plane regions: {','.join(regions)}")
    out(f"writer: {args.writer} ({'available' if writer_up else 'lost or unavailable'})")
    out(f"promote: {ident(args.to)} in {args.to} (replica lag {target.lag_seconds if target.lag_seconds is not None else 'unknown'} s)")
    if not writer_up:
        out("writes the lost writer took after the replica's last applied change are lost (RPO: the lag above)")
    return regions, writer, target, ident


def rewrite_secrets(args, provider, regions, old_host, new_host, out):
    changed, failed = [], []
    for region in regions:
        for spec in args.secret:
            secret_id, _, prop = spec.partition(":")
            try:
                value = provider.read_secret(region, secret_id)
            except Exception as e:  # a lost region's store may not answer; report and go on
                failed.append(f"{region} {secret_id}: {str(e)[:120]}")
                continue
            new = replace_host(value.get(prop, ""), old_host, new_host) if isinstance(value, dict) else None
            if new is None:
                out(f"secret {secret_id} in {region}: {prop} does not name the old writer; left as it is")
                continue
            value[prop] = new
            provider.write_secret(region, secret_id, value)
            changed.append(f"{region} {secret_id} {prop}")
            out(f"secret {secret_id} in {region}: {prop} now names the new writer")
    return changed, failed


def main(argv, provider=None, out=print, sleep=time.sleep):
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--regions", required=True, help="CONTROL_PLANE_REGIONS, comma-separated")
    p.add_argument("--writer", required=True, help="region that holds (held) the writer")
    p.add_argument("--to", required=True, help="region whose replica becomes the writer")
    p.add_argument("--provider", default="aws", choices=sorted(PROVIDERS))
    p.add_argument("--identifier-template", default="thyron-cp-{region}", help="database name per region at the provider")
    p.add_argument("--overlays", help="check the region list against these Kubernetes overlays")
    p.add_argument("--secret", action="append", default=[], metavar="SECRET_ID:PROPERTY",
                   help="URL property whose host is moved to the new writer in each region's secret store")
    p.add_argument("--planned", action="store_true", help="switchover from an available writer (staff writes stopped)")
    p.add_argument("--max-lag-seconds", type=float, default=0.0)
    p.add_argument("--execute", action="store_true")
    p.add_argument("--confirm", help="the target region again, required with --execute")
    p.add_argument("--wait-seconds", type=int, default=1800)
    p.add_argument("--endpoint-template", help="contabo: the database host name per region, e.g. db.{region}.example (DATABASE_URL's host)")
    p.add_argument("--vault-addr-template", help="contabo: the region's secret store, e.g. https://vault.{region}.example")
    try:
        args = p.parse_args(argv)
    except SystemExit as e:
        return 2 if e.code else 0
    if provider is None:
        provider = (ContaboProvider(endpoint_template=args.endpoint_template, vault_addr_template=args.vault_addr_template)
                    if args.provider == "contabo" else PROVIDERS[args.provider]())
    try:
        regions, writer, target, ident = plan(args, provider, out)
        if not args.execute:
            out("dry run: nothing changed (add --execute --confirm <region> to promote)")
            return 0
        if args.confirm != args.to:
            raise Refused(f"--execute needs --confirm {args.to}")
        provider.promote(args.to, ident(args.to))
        deadline = time.monotonic() + args.wait_seconds
        while True:
            st = provider.status(args.to, ident(args.to))
            if st.exists and st.available and st.role == "writer":
                break
            if time.monotonic() > deadline:
                raise Refused(f"{ident(args.to)} is not an available writer after {args.wait_seconds} s; check the provider console")
            sleep(15)
        out(f"promoted: {ident(args.to)} in {args.to} is the writer ({st.endpoint})")
        if args.secret:
            if not writer.endpoint:
                out("the old writer's endpoint is unknown: move the host in the secret stores by hand")
            else:
                _, failed = rewrite_secrets(args, provider, regions, writer.endpoint, st.endpoint, out)
                for f in failed:
                    out(f"secret not rewritten: {f} (do it when the region's store answers)")
        out("next:")
        out("  1. in every reachable region: kubectl -n thyron annotate externalsecret core-api force-sync=$(date +%s) --overwrite,")
        out("     then kubectl -n thyron rollout restart deployment/core-api deployment/global-admin")
        out(f"  2. in every region's Terraform root: writer_region = \"{args.to}\", and writer_database_reference = "
            f"\"{st.reference}\" in each other region; apply {args.to} first")
        if args.provider == "contabo":
            out(f"  3. every other region's database still follows the lost writer: rebuild each as a standby of {args.to} "
                "(docs/runbooks/contabo/database-failover.md, \"Rebuild the other regions\")")
        else:
            out(f"  3. every other region's replica still follows the lost writer: rebuild each as a replica of {args.to} "
                "(terraform apply -replace=module.control_plane.module.region.aws_db_instance.control_plane)")
        out(f"  4. when {args.writer} returns: snapshot its old database, then rebuild it as a replica the same way; never merge it back")
        return 0
    except Refused as e:
        out(f"refused: {e}")
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
