# Kubernetes cluster upgrade on Contabo (k3s)

Contabo runs no managed Kubernetes; each stack runs k3s with embedded etcd
on three servers (`<name>-k8s-0..2`) and at least three workers
(`<name>-node-*`). Upgrades are rolling, one server at a time, servers
before workers, never skipping a Kubernetes minor version.

## Before

1. Read the k3s and Kubernetes release notes for removed APIs; render the
   overlays and check them against the new version
   (`kubeconform -kubernetes-version <new>`, as CI does).
2. Take an etcd snapshot on a server:
   `sudo k3s etcd-snapshot save --name pre-upgrade-$(date -u +%Y%m%dT%H%M%SZ)`
   (scheduled snapshots run every 6 hours and are kept 28 times).
3. Check the cluster is healthy: all nodes `Ready`, no PodDisruptionBudget
   at its limit (`kubectl get pdb -A`), the database primaries healthy.
4. Fetch the new release's SHA-256 of `k3s` (amd64) from the release's
   `sha256sum-amd64.txt`, from the k3s project's release page; a second
   operator checks it.

## Upgrade each node

For each server, then each worker, one at a time:

```bash
kubectl drain <node> --ignore-daemonsets --delete-emptydir-data --timeout=15m
ssh admin@<node>                       # through the operators' addresses
  sudo -i
  v='v1.32.1+k3s1'; sum='<sha256>'     # the new release and its checksum
  curl -fsSL -o /tmp/k3s "https://github.com/k3s-io/k3s/releases/download/${v//+/%2B}/k3s"
  echo "$sum  /tmp/k3s" | sha256sum -c - && install -m 0755 /tmp/k3s /usr/local/bin/k3s
  systemctl restart k3s        # k3s-agent on a worker
exit
kubectl get node <node> -o wide        # Ready, new version
kubectl uncordon <node>
```

Wait until the node's pods are running again before the next node. On a
server, also wait until `sudo k3s etcd-snapshot list` and
`kubectl get --raw /readyz?verbose` answer, so etcd has its quorum back.

Then set `k3s_version` and `k3s_sha256` in the stack's inputs and apply:
only the recorded settings change (user data changes are ignored; a server
replaced later installs the new version).

## Operating-system updates and reboots

Security updates install daily; reboots are never automatic. When
`/var/run/reboot-required` exists, reboot one node at a time the same way
(drain, `sudo reboot`, wait for `Ready`, uncordon). For database servers,
reboot the standby first; the encrypted volume stays closed after a reboot,
so open it: `contabo_bootstrap.py --step unlock --only-server <name> --execute`.
Then switch over only if the primary itself needs the reboot: promote the
standby by the [failover procedure](database-failover.md) during a quiet
period, then rebuild the old primary as a standby.

## If an upgrade fails

- A node that does not come back: put the old binary back (`k3s` of the old
  version, checked the same way) and restart; if the node is broken,
  [replace it](server-replacement.md).
- etcd lost its quorum (two servers down): restore the snapshot on one server
  (`k3s server --cluster-reset --cluster-reset-restore-path=<snapshot>`), then
  rejoin the others as in [server replacement](server-replacement.md).
