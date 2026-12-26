"""Works out which stretches of power line cross each of the four limits, for the orange lines on the map.

    pip install shapely
    python tools/bottleneck_lines.py

Reads the power lines in web/geo/grid.json and the limits in gridscot/reference/facts.json, and writes the
result back to grid.json under "jam". From each crossing it follows the line 30 km both ways.
"""
import json
import math
from pathlib import Path

from shapely.geometry import LineString, MultiLineString, Point
from shapely.ops import linemerge, substring, unary_union

ROOT = Path(__file__).parent.parent
GRID, KM, REACH = ROOT / "web/geo/grid.json", 111.3, 30
NARROW = math.cos(math.radians(56.5))


def to_km(p):
    return p[1] * KM * NARROW, p[0] * KM


def to_degrees(p):
    return [round(p[1] / KM, 3), round(p[0] / KM / NARROW, 3)]


def parts(x):
    return [] if x.is_empty else [x] if x.geom_type == "LineString" else [q for g in getattr(x, "geoms", []) for q in parts(g)]


def merge(lines):
    u = unary_union(lines)
    return parts(u if u.geom_type == "LineString" else linemerge(MultiLineString(parts(u))))


def follow(line, at, left, seen, lines, out):
    """Both ways along a line from a point, and on into the next stretch where one ends."""
    a, z = max(0, at - left), min(line.length, at + left)
    out.append(substring(line, a, z))
    seen = seen | {id(line)}
    for end, used, reached in ((line.coords[0], at, a == 0), (line.coords[-1], line.length - at, z == line.length)):
        if reached and left - used > 1:
            for other in [o for o in lines if id(o) not in seen and o.distance(Point(end)) < .4][:2]:
                follow(other, other.project(Point(end)), left - used, seen, lines, out)


def main():
    grid = json.loads(GRID.read_text())
    grid["jam"] = {}
    for b in json.loads((ROOT / "gridscot/reference/facts.json").read_text())["boundaries"]:
        west, east = b["span"]
        cut = LineString([to_km(p) for p in b["line"] if west - .4 <= p[1] <= east + .2])
        found = grid["jam"][b["id"]] = {}
        for kv in ("400", "275", "132"):
            lines, out = merge([LineString([to_km(p) for p in x]) for x in grid[kv] if len(x) > 1]), []
            for line in lines:
                x = line.intersection(cut)
                for p in [x] if x.geom_type == "Point" else [g for g in getattr(x, "geoms", []) if g.geom_type == "Point"]:
                    follow(line, line.project(p), REACH, frozenset(), lines, out)
            found[kv] = [[to_degrees(c) for c in s.simplify(.3).coords] for s in merge(out)] if out else []
        print(b["id"], {kv: len(v) for kv, v in found.items()}, "stretches")
    GRID.write_text(json.dumps(grid, separators=(",", ":")))


if __name__ == "__main__":
    main()
