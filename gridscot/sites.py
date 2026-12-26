"""Onshore wind farm sites from NatureScot, for the projects map: naturescot_windfarms.csv and naturescot_footprints.json."""
import math
from collections import defaultdict

from .projects import council

PHASES = {"Scoping": "scoping", "Application": "planning", "Approved": "consented", "Installed": "operational"}
TOLERANCE = .0003   # degrees: about 30 m, which is finer than the map can show


def simpler(ring: list) -> list:
    """The outline with fewer corners, none of them moved by more than TOLERANCE (Douglas and Peucker's method)."""
    keep, todo = {0, len(ring) - 1}, [(0, len(ring) - 1)]
    far = max(range(len(ring)), key=lambda i: math.dist(ring[0], ring[i]))   # a ring starts where it ends, so split it in two first
    if 0 < far < len(ring) - 1:
        keep.add(far)
        todo = [(0, far), (far, len(ring) - 1)]
    while todo:
        a, b = todo.pop()
        (x0, y0), (x1, y1) = ring[a], ring[b]
        dx, dy = x1 - x0, y1 - y0
        size = math.hypot(dx, dy) or 1e-12
        off, i = max(((abs(dy * (ring[i][0] - x0) - dx * (ring[i][1] - y0)) / size, i) for i in range(a + 1, b)), default=(0, 0))
        if off > TOLERANCE:
            keep.add(i)
            todo += [(a, i), (i, b)]
    out = []
    for i in sorted(keep):
        p = [round(ring[i][0], 4), round(ring[i][1], 4)]
        if not out or out[-1] != p:
            out.append(p)
    return out


def middle(ring: list) -> tuple[float, float, float]:
    """The centre of an outline, and its size, as longitude, latitude and square degrees."""
    x0, y0 = ring[0]
    area = x = y = 0.0
    for (ax, ay), (bx, by) in zip(ring, ring[1:]):
        c = (ax - x0) * (by - y0) - (bx - x0) * (ay - y0)
        area, x, y = area + c, x + (ax + bx - 2 * x0) * c, y + (ay + by - 2 * y0) * c
    return (x0 + x / 3 / area, y0 + y / 3 / area, abs(area) / 2) if area else (x0, y0, 0.0)


def inside(ring: list) -> tuple[float, float]:
    """A point in the outline, as latitude and longitude: its centre, or if that falls outside, the middle of its widest part there."""
    lon, lat, _ = middle(ring)
    cuts = sorted(ax + (lat - ay) * (bx - ax) / (by - ay) for (ax, ay), (bx, by) in zip(ring, ring[1:]) if (ay > lat) != (by > lat))
    spans = list(zip(cuts[::2], cuts[1::2]))
    if spans and not any(a <= lon <= b for a, b in spans):
        a, b = max(spans, key=lambda s: s[1] - s[0])
        lon = (a + b) / 2
    return lat, lon


def build(features: list[dict], areas: list, before: list[dict]) -> tuple[list[dict], list[dict]]:
    """The list of sites and their outlines. A site in several pieces is drawn as its largest. One that has not changed keeps its place in before."""
    rows, shapes = [], []
    old = defaultdict(list)
    for r in before:
        old[r["name"], float(r["hectares"])].append(r)
    for f in features:
        g, p = f["geometry"], f["properties"]
        ring = max((q[0] for q in (g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]])), key=lambda r: middle(r)[2])
        ring = [c[:2] for c in ring]
        lat, lon = inside(ring)
        i, phase = len(rows), PHASES[p["STATUS"].strip()]
        name, hectares = " ".join(p["NAME"].split()), round(p["Shape_Area"] / 1e4, 1)
        same = old.get((name, hectares))
        was = same.pop(0) if same else dict(council=council(lat, lon, areas), lat=round(lat, 5), lon=round(lon, 5))
        rows.append(dict(id=i, name=name, type="onshore", tech=p["TYPE"], hectares=hectares, phase=phase, status=p["STATUS"], council=was["council"], lat=was["lat"], lon=was["lon"]))
        shapes.append({"type": "Feature", "properties": {"i": i, "p": phase}, "geometry": {"type": "Polygon", "coordinates": [simpler(ring)]}})
    return rows, shapes
