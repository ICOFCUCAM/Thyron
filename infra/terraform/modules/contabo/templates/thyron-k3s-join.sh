#!/bin/bash
# Starts k3s on this node (written by cloud-init; run by
# infra/tools/contabo_bootstrap.py over SSH, never by cloud-init itself).
#
#   thyron-k3s-join init   NODE_IP              first server: creates the cluster (embedded etcd)
#   thyron-k3s-join server NODE_IP SERVER_IP    another server; the join token on stdin
#   thyron-k3s-join agent  NODE_IP SERVER_IP    a worker;       the join token on stdin
#
# The token is read from stdin into a root-only file and never appears on a
# command line, in cloud-init or in Terraform state. NODE_IP is the node's
# address on the private network: the API, etcd, the kubelet and the pod
# network (WireGuard) use only that network.
set -euo pipefail
mode=${1:?mode}; node_ip=${2:?node ip}; server_ip=${3:-}
cfg=/etc/thyron/node.json
iface=$(ip -4 -o addr show | awk -v ip="$node_ip" '{split($4,a,"/"); if (a[1]==ip) print $2}')
[ -n "$iface" ] || { echo "no interface has $node_ip: is the node on the private network yet?" >&2; exit 1; }
[ -x /usr/local/bin/k3s ] || { echo "k3s is not installed (cloud-init has not finished or its checksum failed)" >&2; exit 1; }

install -d -m 0700 /etc/rancher/k3s /etc/rancher/k3s/config.yaml.d
if [ "$mode" != init ]; then
  [ -n "$server_ip" ] || { echo "SERVER_IP is required for $mode" >&2; exit 2; }
  umask 077; head -c 4096 > /etc/rancher/k3s/join-token
  [ -s /etc/rancher/k3s/join-token ] || { echo "no token on stdin" >&2; exit 2; }
fi

{
  echo "node-ip: $node_ip"
  echo "flannel-iface: $iface"
  echo "node-name: $(jq -r .node_name "$cfg")"
  echo "node-label:"
  echo "  - topology.kubernetes.io/region=$(jq -r .region "$cfg")"
  echo "  - thyron.io/node-role=$(jq -r .role "$cfg")"
  case "$mode" in
    init)   echo "cluster-init: true"; echo "advertise-address: $node_ip"; echo "tls-san: [\"$node_ip\"]" ;;
    server) echo "server: https://$server_ip:6443"; echo "token-file: /etc/rancher/k3s/join-token"; echo "advertise-address: $node_ip"; echo "tls-san: [\"$node_ip\"]" ;;
    agent)  echo "server: https://$server_ip:6443"; echo "token-file: /etc/rancher/k3s/join-token" ;;
    *) echo "unknown mode $mode" >&2; exit 2 ;;
  esac
} > /etc/rancher/k3s/config.yaml.d/20-node.yaml
chmod 0600 /etc/rancher/k3s/config.yaml.d/20-node.yaml

if [ "$mode" = agent ]; then unit=k3s-agent; exec_args="agent"; else unit=k3s; exec_args="server"; fi
cat > /etc/systemd/system/$unit.service <<UNIT
[Unit]
Description=Lightweight Kubernetes ($exec_args)
Wants=network-online.target thyron-firewall.service
After=network-online.target thyron-firewall.service

[Service]
Type=notify
KillMode=process
Delegate=yes
LimitNOFILE=1048576
LimitNPROC=infinity
LimitCORE=infinity
TasksMax=infinity
TimeoutStartSec=0
Restart=always
RestartSec=5s
ExecStartPre=-/sbin/modprobe br_netfilter
ExecStartPre=-/sbin/modprobe overlay
ExecStart=/usr/local/bin/k3s $exec_args

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now "$unit"
echo "k3s $exec_args started on $node_ip ($iface)"
