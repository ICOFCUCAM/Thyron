#!/bin/bash
# Host firewall of a THYRON node on Contabo (written by cloud-init from
# infra/terraform/modules/contabo/templates/thyron-firewall.sh).
#
# Defence in depth behind the Contabo firewall: Contabo's firewall filters the
# public interface; this one also filters the private network. Inbound is
# denied unless listed in /etc/thyron/node.json:
#   admin_cidrs        SSH (port 22) on the public interface
#   public_tcp_ports   on the public interface, from anywhere (ingress nodes)
#   peer_cidrs/peer_tcp_ports  on the public interface, from the listed
#                      addresses only (e.g. another region's database servers)
#   private_tcp_ports/private_udp_ports  on the private network only
# Kubernetes nodes also accept their pod network and overlay interfaces.
# Only THYRON's own table is replaced, so rules that k3s or kube-router add
# (in their own tables) are never flushed.
set -euo pipefail
cfg=/etc/thyron/node.json
pub=$(ip -4 route show default | awk '{print $5; exit}')
[ -n "$pub" ] || { echo "thyron-firewall: no default route, refusing to guess the public interface" >&2; exit 1; }

set_of() { jq -r --arg k "$1" '(.[$k] // []) | map(tostring) | join(", ")' "$cfg"; }
admin=$(set_of admin_cidrs)
public_tcp=$(set_of public_tcp_ports)
peers=$(set_of peer_cidrs)
peer_tcp=$(set_of peer_tcp_ports)
private_tcp=$(set_of private_tcp_ports)
private_udp=$(set_of private_udp_ports)
pod_cidr=$(jq -r '.pod_cidr // empty' "$cfg")

rules="table inet thyron {
  chain input {
    type filter hook input priority filter; policy drop;
    ct state established,related accept
    ct state invalid drop
    iif lo accept
    ip protocol icmp icmp type { echo-request, destination-unreachable, time-exceeded } limit rate 20/second accept
    meta l4proto ipv6-icmp accept"
[ -n "$admin" ] && rules+="
    iifname \"$pub\" ip saddr { $admin } tcp dport 22 accept"
[ -n "$public_tcp" ] && rules+="
    iifname \"$pub\" tcp dport { $public_tcp } accept"
[ -n "$peers" ] && [ -n "$peer_tcp" ] && rules+="
    iifname \"$pub\" ip saddr { $peers } tcp dport { $peer_tcp } accept"
[ -n "$private_tcp" ] && rules+="
    iifname != \"$pub\" ip saddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 } tcp dport { $private_tcp } accept"
[ -n "$private_udp" ] && rules+="
    iifname != \"$pub\" ip saddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 } udp dport { $private_udp } accept"
[ -n "$pod_cidr" ] && rules+="
    iifname { \"cni0\", \"flannel*\" } accept
    iifname != \"$pub\" ip saddr $pod_cidr accept"
rules+="
  }
}"

nft list table inet thyron >/dev/null 2>&1 && nft delete table inet thyron
printf '%s\n' "$rules" | nft -f -
echo "thyron-firewall: inbound limited on $pub and the private network"
