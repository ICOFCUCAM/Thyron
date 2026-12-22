#!/usr/bin/env python3
"""Check that render_kustomize.py and `kubectl kustomize` agree.

  python3 -I infra/tools/compare_renders.py <kubectl-dir> <python-dir>

Each directory holds one <overlay>.yaml per overlay. Documents are compared
as data, ignoring order.
"""
import os
import sys

import yaml


def load(path):
    with open(path, encoding="utf-8") as f:
        docs = [d for d in yaml.safe_load_all(f) if d is not None]
    key = lambda d: (d.get("apiVersion", ""), d.get("kind", ""), (d.get("metadata") or {}).get("namespace") or "", (d.get("metadata") or {}).get("name", ""))
    return {key(d): d for d in docs}


def main(a, b):
    names = sorted(f for f in os.listdir(a) if f.endswith(".yaml"))
    if sorted(f for f in os.listdir(b) if f.endswith(".yaml")) != names:
        print("the two directories hold different overlays")
        return 1
    bad = 0
    for n in names:
        x, y = load(os.path.join(a, n)), load(os.path.join(b, n))
        if set(x) != set(y):
            print(f"{n}: resources differ: {sorted(set(x) ^ set(y))}")
            bad += 1
            continue
        for k in x:
            if x[k] != y[k]:
                print(f"{n}: {k} differs")
                bad += 1
    print("renders agree" if not bad else f"{bad} difference(s)")
    return 1 if bad else 0


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print(__doc__)
        sys.exit(2)
    sys.exit(main(sys.argv[1], sys.argv[2]))
