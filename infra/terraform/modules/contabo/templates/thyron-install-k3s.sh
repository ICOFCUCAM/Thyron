#!/bin/bash
# Installs the pinned k3s binary and refuses it unless its SHA-256 matches
# (cloud-init; values in /etc/thyron/node.json). Nothing is started here.
set -euo pipefail
cfg=/etc/thyron/node.json
version=$(jq -r .k3s_version "$cfg"); sum=$(jq -r .k3s_sha256 "$cfg")
tmp=$(mktemp)
curl -fsSL --retry 5 -o "$tmp" "https://github.com/k3s-io/k3s/releases/download/${version//+/%2B}/k3s"
if echo "$sum  $tmp" | sha256sum -c --quiet -; then
  install -m 0755 "$tmp" /usr/local/bin/k3s
  for l in kubectl crictl ctr; do ln -sf /usr/local/bin/k3s /usr/local/bin/$l; done
  echo "k3s $version installed"
else
  echo "k3s $version: checksum mismatch, not installed" >&2
  rm -f "$tmp"; exit 1
fi
rm -f "$tmp"
