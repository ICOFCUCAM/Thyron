#!/usr/bin/env python3
"""Writes src/charts/map/world-110m.json, the bundled world map of the chart layer.

Input: Natural Earth 1:110m "Admin 0 - Countries" as GeoJSON
(ne_110m_admin_0_countries.geojson from https://www.naturalearthdata.com or its
GitHub mirror nvkelso/natural-earth-vector). Natural Earth is in the public
domain: "No permission is needed to use Natural Earth. Crediting the authors
is unnecessary." (https://www.naturalearthdata.com/about/terms-of-use/).

The script projects every boundary with the Equal Earth projection (equal-area,
so a choropleth does not exaggerate high latitudes), rounds coordinates to one
decimal of a 1000-unit-wide frame and keeps only the ISO 3166-1 alpha-2 code
(names are shown in the reader's language through Intl.DisplayNames, never from
the file). Antarctica is left out. Run:

    python3 -I packages/ui/scripts/make-world-map.py <path-to-geojson>
"""
import json
import math
import sys
from pathlib import Path

A1, A2, A3, A4 = 1.340264, -0.081106, 0.000893, 0.003796
M = math.sqrt(3) / 2
WIDTH = 1000.0
X_MAX = math.pi / (M * A1)
SCALE = WIDTH / (2 * X_MAX)
LAT_MIN = -58.0  # south of every inhabited country boundary but Antarctica's


def equal_earth(lon, lat):
    lam, phi = math.radians(lon), math.radians(lat)
    theta = math.asin(M * math.sin(phi))
    t2 = theta * theta
    t6 = t2 * t2 * t2
    x = lam * math.cos(theta) / (M * (A1 + 3 * A2 * t2 + t6 * (7 * A3 + 9 * A4 * t2)))
    y = theta * (A1 + A2 * t2 + t6 * (A3 + A4 * t2))
    return x, y


Y_TOP = equal_earth(0, 90)[1]
Y_BOTTOM = equal_earth(0, LAT_MIN)[1]
HEIGHT = round((Y_TOP - Y_BOTTOM) * SCALE, 1)


def to_frame(lon, lat):
    x, y = equal_earth(lon, lat)
    return round((x + X_MAX) * SCALE, 1), round((Y_TOP - y) * SCALE, 1)


BOXES = []


def ring_path(ring):
    pts = []
    for lon, lat, *_ in ring:
        p = to_frame(lon, max(lat, LAT_MIN))
        if not pts or pts[-1] != p:
            pts.append(p)
    if len(pts) > 1 and pts[0] == pts[-1]:
        pts.pop()
    if len(pts) < 3:
        return ''
    BOXES.extend(pts)
    def num(v):
        s = f'{v:.1f}'.rstrip('0').rstrip('.')
        return s if s != '-0' else '0'
    return 'M' + 'L'.join(f'{num(x)} {num(y)}' for x, y in pts) + 'Z'


def main(src):
    data = json.loads(Path(src).read_text(encoding='utf-8'))
    regions = []
    for f in data['features']:
        p = f['properties']
        code = p.get('ISO_A2_EH') or p.get('ISO_A2')
        if code == 'AQ':
            continue
        if not code or code == '-99':
            code = None
        g = f['geometry']
        polys = g['coordinates'] if g['type'] == 'MultiPolygon' else [g['coordinates']]
        d = ''
        best = None  # the box of the largest landmass (France without its overseas regions), for fitting the view
        for poly in polys:
            BOXES.clear()
            outer = ring_path(poly[0])
            if not outer:
                continue
            xs, ys = [q[0] for q in BOXES], [q[1] for q in BOXES]
            area = abs(sum(xs[i] * ys[i - 1] - xs[i - 1] * ys[i] for i in range(len(xs)))) / 2
            if best is None or area > best[0]:
                best = (area, [min(xs), min(ys), max(xs), max(ys)])
            d += outer + ''.join(ring_path(r) for r in poly[1:])
        if not d:
            continue
        lx, ly = to_frame(p.get('LABEL_X', 0), p.get('LABEL_Y', 0))
        regions.append({'code': code, 'd': d, 'x': lx, 'y': ly, 'b': best[1]})
    regions.sort(key=lambda r: (r['code'] is None, r['code'] or ''))
    out = {
        'source': 'Natural Earth 1:110m Admin 0 - Countries (public domain), https://www.naturalearthdata.com',
        'projection': 'Equal Earth',
        'width': WIDTH,
        'height': HEIGHT,
        'regions': regions,
    }
    target = Path(__file__).resolve().parent.parent / 'src' / 'charts' / 'map' / 'world-110m.json'
    target.write_text(json.dumps(out, separators=(',', ':'), ensure_ascii=False) + '\n', encoding='utf-8')
    print(f'wrote {target} ({target.stat().st_size} bytes, {len(regions)} regions)')


if __name__ == '__main__':
    main(sys.argv[1])
