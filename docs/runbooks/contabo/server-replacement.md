# Replacing a server on Contabo

A server is replaced, never repaired in place, when it failed, may be
compromised, or needs another image, size (product), SSH keys or cloud-init.
Contabo reinstalls (erases) a server whose image, SSH keys, default user or
user data change, so Terraform ignores those changes; a replacement is
always this deliberate procedure. Replace one server at a time.

A compromised server: first follow the security incident procedure (spec 23
§6). Keep the server stopped, not cancelled, until the evidence is taken
(a Contabo snapshot, `contabo_instance_snapshot`, if the investigation
needs the disk).

## 1. Take it out of service

| Server | Before replacing |
|---|---|
| k3s server (`-k8s-N`) | the other two healthy; `kubectl drain`; then remove it from etcd: `kubectl delete node <node>` and, on another server, check `sudo k3s etcd-snapshot list` and `kubectl get --raw /readyz` |
| worker (`-node-N`) | `kubectl drain <node> --ignore-daemonsets --delete-emptydir-data`, `kubectl delete node <node>`; the edge's origin list without its address |
| database standby (`-db-1`, or a replica region's `-db-0`) | nothing serves from it; drop its replication slot on the upstream afterwards |
| database primary | never directly: [fail over](database-failover.md) first, so it is a standby |
| Redis replica | none; a Redis primary: make the replica primary first (`REPLICAOF NO ONE`, then point `REDIS_URL` at it) |

## 2. Replace it

```bash
terraform apply -replace='module.<stack module>...contabo_instance.this[<n>]'
```

for example in a control-plane region:
`-replace='module.control_plane.module.region.module.postgres.module.servers.contabo_instance.this[1]'`.
Terraform creates the new server with the current image, keys and
cloud-init, cancels the old one, updates the private network and the
firewall. Contabo may give it new addresses.

Then:

1. `terraform output -json bootstrap_inventory > inventory.json`.
2. `contabo_bootstrap.py --inventory inventory.json --step wait --execute`
   (check the new host key against Contabo's console output first;
   `--accept-new-host-keys` once it matches).
3. Bring it back:
   - k3s server: on it, `sudo thyron-k3s-join server <its private address> <k8s-0's private address>`
     with the token on stdin (as `contabo_bootstrap.py --step kubernetes`
     sends it; if it was `k8s-0` itself, join it to `k8s-1`);
   - worker: the same with `agent`;
   - database standby: `thyron-postgres volume`, then `slot` on the upstream
     and `standby` on it (`contabo_bootstrap.py --step database` does both
     for a new stack; for one server run the two commands as in
     [database failover](database-failover.md), section 4), then
     `contabo_bootstrap.py --step backup`;
   - Redis: `thyron-redis replica <its address> <primary address>`.
4. New addresses: the second-pass `peer_cidrs` of the other control-plane
   regions, the edge's origins (`ingress_ipv4`), DNS, and the overlay's
   `allow-database` (`data_subnet_cidrs`) when a database server changed.

## 3. Check

- `kubectl get nodes` all `Ready`; the workload spread over the workers.
- A database standby: `thyron-postgres status` with a small lag.
- The old server no longer listed in Contabo's panel (cancelled at the end
  of its contract period).
