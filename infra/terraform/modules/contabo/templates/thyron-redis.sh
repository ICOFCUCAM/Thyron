#!/bin/bash
# Redis on a THYRON data-plane server on Contabo (cloud-init; run by
# infra/tools/contabo_bootstrap.py over SSH).
#   thyron-redis primary NODE_IP           stdin: JSON {password, tls_cert, tls_key, tls_ca}
#   thyron-redis replica NODE_IP PRIMARY   stdin: the same JSON
# TLS only (no plain port), bound to the private network, password on stdin.
set -euo pipefail
role=${1:?primary or replica}; node_ip=${2:?node ip}; primary=${3:-}
json=$(head -c 65536)
for k in password tls_cert tls_key tls_ca; do
  [ -n "$(jq -r --arg k $k '.[$k] // empty' <<<"$json")" ] || { echo "missing $k" >&2; exit 2; }
done
install -d -o redis -g redis -m 0750 /etc/redis/tls
jq -r .tls_cert <<<"$json" > /etc/redis/tls/server.crt
jq -r .tls_ca <<<"$json" > /etc/redis/tls/ca.crt
( umask 077
  jq -r .tls_key <<<"$json" > /etc/redis/tls/server.key
  pw=$(jq -r .password <<<"$json")
  { echo "requirepass $pw"; echo "masterauth $pw"; } > /etc/redis/thyron-secrets.conf )
chown redis:redis /etc/redis/tls/* /etc/redis/thyron-secrets.conf
cat > /etc/redis/thyron.conf <<CONF
bind $node_ip
port 0
tls-port 6379
tls-cert-file /etc/redis/tls/server.crt
tls-key-file /etc/redis/tls/server.key
tls-ca-cert-file /etc/redis/tls/ca.crt
tls-auth-clients no
tls-replication yes
protected-mode yes
appendonly yes
include /etc/redis/thyron-secrets.conf
CONF
[ "$role" = replica ] && echo "replicaof ${primary:?primary address} 6379" >> /etc/redis/thyron.conf
grep -q '^include /etc/redis/thyron.conf' /etc/redis/redis.conf || echo 'include /etc/redis/thyron.conf' >> /etc/redis/redis.conf
systemctl enable redis-server
systemctl restart redis-server
echo "redis $role started on $node_ip"
