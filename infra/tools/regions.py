#!/usr/bin/env python3
"""Control-plane regions from configuration (M22, active-active).

  python3 -I infra/tools/regions.py check                 consistency of infra/regions/control-plane.yaml
  python3 -I infra/tools/regions.py enabled               the enabled regions, one per line (for rollouts)
  python3 -I infra/tools/regions.py overlays              the overlay of each enabled region, one per line
  python3 -I infra/tools/regions.py failover --to REGION [control_plane_failover.py options]
                                                          refuses a target that is not enabled, then runs
                                                          infra/tools/control_plane_failover.py with the
                                                          configured regions and writer

The configuration names every control-plane region with `enabled` and
`writer` (exactly one writer, and it is enabled). check also requires the
names to equal the control-plane overlays' CONTROL_PLANE_REGIONS and the edge
routing's control_plane_regions, with a staff origin for each: nothing about
regions is hard-coded elsewhere. A region that is not enabled is simply not
rolled out; the edge routes staff by health (/health/ready) and so sends it
nothing. Exit status 0 when consistent, 1 when not (one line per problem), 2
on a usage error.
"""
import os
import subprocess
import sys

import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
INFRA = os.path.dirname(HERE)
CONFIG = os.path.join(INFRA, "regions", "control-plane.yaml")
ROUTING = os.path.join(INFRA, "terraform", "deployments", "edge", "example", "routing.yaml")
OVERLAYS = os.path.join(INFRA, "k8s", "overlays")
sys.path.insert(0, HERE)


def load(path=CONFIG):
    with open(path, encoding="utf-8") as f:
        doc = yaml.safe_load(f) or {}
    return doc.get("regions") or []


def problems(regions, overlay_regions=None, routing=None):
    out = []
    names = [r.get("name") for r in regions]
    if len(names) < 1 or any(not isinstance(n, str) or not n for n in names):
        out.append("every region needs a name")
    if len(set(names)) != len(names):
        out.append("a region is listed twice")
    for r in regions:
        if not isinstance(r.get("enabled"), bool) or not isinstance(r.get("writer"), bool):
            out.append(f"region {r.get('name')}: enabled and writer must be true or false")
    writers = [r["name"] for r in regions if r.get("writer") is True]
    if len(writers) != 1:
        out.append(f"exactly one region holds the writer, found {len(writers)}")
    elif not next(r for r in regions if r["name"] == writers[0]).get("enabled"):
        out.append(f"the writer's region {writers[0]} is not enabled")
    if not any(r.get("enabled") is True for r in regions):
        out.append("no region is enabled")
    if overlay_regions is not None:
        for o, (own, listed) in sorted(overlay_regions.items()):
            if sorted(listed) != sorted(names):
                out.append(f"overlay {o} lists CONTROL_PLANE_REGIONS {','.join(listed)}, the configuration {','.join(names)}")
        have = sorted(own for own, _ in overlay_regions.values())
        if have != sorted(names):
            out.append(f"control-plane overlays exist for {','.join(have)}, the configuration names {','.join(names)}")
    if routing is not None:
        if sorted(routing.get("control_plane_regions") or []) != sorted(names):
            out.append("the edge routing's control_plane_regions differ from the configuration")
        origins = ((routing.get("staff") or {}).get("origins") or {})
        for n in names:
            if n not in origins:
                out.append(f"the edge routing has no staff origin for {n}")
    return out


def overlay_regions():
    import control_plane_failover as cpf
    return cpf.overlay_regions(OVERLAYS)


def overlay_of(region, found):
    return next((o for o, (own, _) in sorted(found.items()) if own == region), None)


def main(argv, run=subprocess.run):
    if len(argv) < 2 or argv[1] not in ("check", "enabled", "overlays", "failover"):
        print(__doc__.split("\n\n")[0], file=sys.stderr)
        return 2
    regions = load()
    cmd = argv[1]
    if cmd == "check":
        with open(ROUTING, encoding="utf-8") as f:
            routing = yaml.safe_load(f)
        found = problems(regions, overlay_regions(), routing)
        for p in found:
            print(p)
        if found:
            return 1
        on = [r["name"] for r in regions if r["enabled"]]
        print(f"regions consistent: {len(regions)} configured, enabled {', '.join(on)}; writer {next(r['name'] for r in regions if r['writer'])}")
        return 0
    if problems(regions):
        print("the region configuration is not valid: run regions.py check", file=sys.stderr)
        return 1
    if cmd == "enabled":
        for r in regions:
            if r["enabled"]:
                print(r["name"])
        return 0
    if cmd == "overlays":
        found = overlay_regions()
        for r in regions:
            if r["enabled"]:
                o = overlay_of(r["name"], found)
                if o is None:
                    print(f"no overlay for {r['name']}", file=sys.stderr)
                    return 1
                print(os.path.join("infra", "k8s", "overlays", o))
        return 0
    # failover
    rest = argv[2:]
    if "--to" not in rest or rest.index("--to") + 1 >= len(rest):
        print("failover needs --to REGION", file=sys.stderr)
        return 2
    target = rest[rest.index("--to") + 1]
    r = next((x for x in regions if x["name"] == target), None)
    if r is None or not r["enabled"]:
        print(f"refused: {target} is not an enabled control-plane region (infra/regions/control-plane.yaml)", file=sys.stderr)
        return 1
    writer = next(x["name"] for x in regions if x["writer"])
    names = ",".join(x["name"] for x in regions)
    p = run([sys.executable, "-I", os.path.join(HERE, "control_plane_failover.py"), "--regions", names, "--writer", writer, *rest])
    return p.returncode


if __name__ == "__main__":
    sys.exit(main(sys.argv))
