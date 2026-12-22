#!/usr/bin/env python3
"""Render a kustomize overlay without the kustomize binary.

Supports only the subset of kustomize the THYRON overlays use: `resources`
(files and directories holding a kustomization.yaml), `images` (newName,
newTag, digest) and `patches` written as JSON 6902 operations with a target
of kind, name and optionally namespace. Anything else is refused, so an
overlay cannot silently render differently here and in `kubectl kustomize`.
CI renders with both and compares the results (infra/tools/compare_renders.py).

Usage: python3 -I render_kustomize.py <overlay-dir> [-o output.yaml]
"""
import argparse
import copy
import os
import sys

import yaml

ALLOWED_KEYS = {"apiVersion", "kind", "resources", "images", "patches"}


class RenderError(Exception):
    pass


def load_yaml_docs(path):
    with open(path, encoding="utf-8") as f:
        return [d for d in yaml.safe_load_all(f) if d is not None]


def kustomization_file(directory):
    for name in ("kustomization.yaml", "kustomization.yml", "Kustomization"):
        p = os.path.join(directory, name)
        if os.path.isfile(p):
            return p
    raise RenderError(f"no kustomization file in {directory}")


def pointer_parts(path):
    if not path.startswith("/"):
        raise RenderError(f"JSON pointer must start with '/': {path}")
    return [p.replace("~1", "/").replace("~0", "~") for p in path[1:].split("/")]


def resolve_parent(doc, parts, path):
    cur = doc
    for p in parts[:-1]:
        if isinstance(cur, list):
            try:
                cur = cur[int(p)]
            except (ValueError, IndexError):
                raise RenderError(f"path not found: {path}")
        elif isinstance(cur, dict):
            if p not in cur:
                raise RenderError(f"path not found: {path}")
            cur = cur[p]
        else:
            raise RenderError(f"path not found: {path}")
    return cur


def apply_op(doc, op):
    kind = op.get("op")
    path = op.get("path")
    if kind not in ("add", "replace", "remove"):
        raise RenderError(f"unsupported JSON patch operation: {kind}")
    parts = pointer_parts(path)
    parent = resolve_parent(doc, parts, path)
    last = parts[-1]
    if isinstance(parent, list):
        if kind == "add" and last == "-":
            parent.append(copy.deepcopy(op["value"]))
            return
        try:
            idx = int(last)
        except ValueError:
            raise RenderError(f"bad list index in {path}")
        if kind == "add":
            if idx > len(parent):
                raise RenderError(f"index out of range: {path}")
            parent.insert(idx, copy.deepcopy(op["value"]))
        else:
            if idx >= len(parent):
                raise RenderError(f"index out of range: {path}")
            if kind == "replace":
                parent[idx] = copy.deepcopy(op["value"])
            else:
                del parent[idx]
    elif isinstance(parent, dict):
        if kind in ("replace", "remove") and last not in parent:
            raise RenderError(f"path not found: {path}")
        if kind == "remove":
            del parent[last]
        else:
            parent[last] = copy.deepcopy(op["value"])
    else:
        raise RenderError(f"path not found: {path}")


def matches(doc, target):
    for key in target:
        if key not in ("kind", "name", "namespace"):
            raise RenderError(f"unsupported patch target field: {key}")
    meta = doc.get("metadata", {})
    if "kind" in target and doc.get("kind") != target["kind"]:
        return False
    if "name" in target and meta.get("name") != target["name"]:
        return False
    if "namespace" in target and meta.get("namespace") != target["namespace"]:
        return False
    return True


def split_image(image):
    if "@" in image:
        return image.split("@", 1)[0]
    last = image.rsplit("/", 1)[-1]
    if ":" in last:
        return image[: len(image) - len(last) + last.index(":")]
    return image


def set_images(doc, images):
    spec = doc.get("spec", {})
    pod = spec.get("template", {}).get("spec") if doc.get("kind") != "Pod" else spec
    if doc.get("kind") == "CronJob":
        pod = spec.get("jobTemplate", {}).get("spec", {}).get("template", {}).get("spec")
    if not isinstance(pod, dict):
        return
    for field in ("initContainers", "containers"):
        for c in pod.get(field, []) or []:
            name = split_image(c.get("image", ""))
            for img in images:
                if img["name"] == name:
                    new = img.get("newName", name)
                    if "digest" in img:
                        c["image"] = f"{new}@{img['digest']}"
                    elif "newTag" in img:
                        c["image"] = f"{new}:{img['newTag']}"
                    else:
                        tag = c["image"][len(name):]
                        c["image"] = new + tag


def render(directory):
    kfile = kustomization_file(directory)
    with open(kfile, encoding="utf-8") as f:
        k = yaml.safe_load(f) or {}
    unknown = set(k) - ALLOWED_KEYS
    if unknown:
        raise RenderError(f"{kfile}: unsupported kustomization fields {sorted(unknown)}")
    docs = []
    for res in k.get("resources", []) or []:
        p = os.path.normpath(os.path.join(directory, res))
        if os.path.isdir(p):
            docs.extend(render(p))
        elif os.path.isfile(p):
            docs.extend(load_yaml_docs(p))
        else:
            raise RenderError(f"{kfile}: resource not found: {res}")
    for patch in k.get("patches", []) or []:
        if "path" in patch or "patch" not in patch or "target" not in patch:
            raise RenderError(f"{kfile}: only inline JSON 6902 patches with a target are supported")
        ops = yaml.safe_load(patch["patch"])
        if not isinstance(ops, list):
            raise RenderError(f"{kfile}: strategic merge patches are not supported; use JSON 6902 operations")
        hits = [d for d in docs if matches(d, patch["target"])]
        if not hits:
            raise RenderError(f"{kfile}: patch target matches nothing: {patch['target']}")
        for d in hits:
            for op in ops:
                apply_op(d, op)
    images = k.get("images", []) or []
    if images:
        for d in docs:
            set_images(d, images)
    seen = set()
    for d in docs:
        key = (d.get("apiVersion"), d.get("kind"), d.get("metadata", {}).get("namespace"), d.get("metadata", {}).get("name"))
        if key in seen:
            raise RenderError(f"duplicate resource {key}")
        seen.add(key)
    return docs


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("overlay")
    ap.add_argument("-o", "--output")
    args = ap.parse_args()
    try:
        docs = render(args.overlay)
    except RenderError as e:
        print(f"render error: {e}", file=sys.stderr)
        return 1
    text = yaml.safe_dump_all(docs, sort_keys=False, default_flow_style=False)
    if args.output:
        with open(args.output, "w", encoding="utf-8") as f:
            f.write(text)
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
