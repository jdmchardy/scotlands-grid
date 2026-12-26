"""The list behind the projects map and the wind farm forecast: web/projects/repd_scotland.csv.

It is made from the UK Government's Renewable Energy Planning Database, published every quarter.
gridscot/updates.py fetches each new edition and calls build(). Turbine layouts found for a project
are carried over from the list before.
"""
import csv
import math
import re
from difflib import SequenceMatcher

COLUMNS = "id,name,type,tech,mw,phase,status,operator,council,lat,lon,authority,ref,turbines,height,submitted,granted,construction,operational,updated,layouts,station".split(",")
TYPES = [("offshore", "offshore"), ("wind", "onshore"), ("solar", "solar"), ("hydro ", "hydro"), ("hydroelec", "hydro"), ("battery", "battery"), ("tidal", "marine"), ("wave", "marine"), ("hydrogen", "other")]
# Stations the list names so differently that they are paired by hand. None: not in the list.
BY_HAND = {"Kincardine floating": "6136", "Viking (Shetland)": "6828", "Hill of Towie": "4014", "Douglas West": "5393", "Douglas West Extension": "6826", "Dalquhandy": "4189",
           "Priestgill": "6363", "Overhill battery": "11590", "Shilton Lane battery": "7012", "Fasnakyle": None}


def lat_lon(e: float, n: float) -> tuple[float, float]:
    """British National Grid to latitude and longitude, to a few metres."""
    a, b, f, p0, r = 6377563.396, 6356256.909, .9996012717, math.radians(49), math.radians
    k, e2 = (a - b) / (a + b), 1 - b * b / (a * a)
    p = p0
    m = 0.0
    while True:
        p += (n + 100000 - m) / (a * f)
        d, t = p - p0, p + p0
        m = b * f * ((1 + k + 1.25 * k**2 + 1.25 * k**3) * d - (3 * k + 3 * k**2 + 21 / 8 * k**3) * math.sin(d) * math.cos(t) + (15 / 8 * k**2 + 15 / 8 * k**3) * math.sin(2 * d) * math.cos(2 * t) - 35 / 24 * k**3 * math.sin(3 * d) * math.cos(3 * t))
        if abs(n + 100000 - m) < 1e-5:
            break
    s, c, t = math.sin(p), math.cos(p), math.tan(p)
    nu = a * f / math.sqrt(1 - e2 * s * s)
    rho = a * f * (1 - e2) / (1 - e2 * s * s) ** 1.5
    et, x = nu / rho - 1, e - 400000
    la = p - t / (2 * rho * nu) * x**2 + t / (24 * rho * nu**3) * (5 + 3 * t**2 + et - 9 * t**2 * et) * x**4 - t / (720 * rho * nu**5) * (61 + 90 * t**2 + 45 * t**4) * x**6
    lo = r(-2) + x / (c * nu) - x**3 / (6 * c * nu**3) * (nu / rho + 2 * t**2) + x**5 / (120 * c * nu**5) * (5 + 28 * t**2 + 24 * t**4)
    # From the Airy ellipsoid to WGS84, by the standard Helmert shift.
    v = a / math.sqrt(1 - e2 * math.sin(la) ** 2)
    x, y, z = v * math.cos(la) * math.cos(lo), v * math.cos(la) * math.sin(lo), (1 - e2) * v * math.sin(la)
    q, w = 1 - 20.4894e-6, r(1) / 3600
    rx, ry, rz = .1502 * w, .247 * w, .8421 * w
    x, y, z = 446.448 + x * q - y * rz + z * ry, -125.157 + x * rz + y * q - z * rx, 542.06 - x * ry + y * rx + z * q
    a, b = 6378137, 6356752.314245
    e2, h = 1 - b * b / (a * a), math.hypot(x, y)
    la = math.atan2(z, h * (1 - e2))
    for _ in range(6):
        la = math.atan2(z + e2 * a / math.sqrt(1 - e2 * math.sin(la) ** 2) * math.sin(la), h)
    return math.degrees(la), math.degrees(math.atan2(y, x))


def council(lat: float, lon: float, areas: list, at_sea: bool = False) -> str:
    """The council area that holds a point. The outlines are simplified, so a point on land just off one belongs to the nearest."""
    near = (.15, "Offshore")   # about 10 km
    for f in areas:
        g = f["geometry"]
        for shape in [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]:
            ring, inside = shape[0], False
            for (x1, y1), (x2, y2) in zip(ring, ring[-1:] + ring[:-1]):
                if (y1 > lat) != (y2 > lat) and lon < (x2 - x1) * (lat - y1) / (y2 - y1) + x1:
                    inside = not inside
            if inside:
                return f["properties"]["n"]
            if not at_sea:
                near = min(near, (min(math.hypot(y - lat, (x - lon) * .55) for x, y in ring), f["properties"]["n"]))
    return near[1]


def phase(status: str) -> str:
    s = status.lower()
    return ("ended" if re.search(r"refus|withdr|expire|abandon|revis|decom|no application", s) else "consented" if "grant" in s
            else "construction" if "construct" in s else "operational" if "operat" in s else "planning")


def word_key(name: str) -> str:
    return " ".join(w for w in re.findall(r"[a-z0-9]+", name.lower().replace("'", "").replace("’", "")) if w not in ("wind", "farm", "windfarm", "offshore", "the", "of", "and", "hydro", "battery", "storage", "energy", "power", "station", "scheme", "project", "facility", "park"))


def pair_stations(rows: list[dict], stations: list[dict]) -> None:
    """Marks the project that became each power station on the grid map, by name and distance."""
    kinds = dict(wind_onshore="onshore", wind_offshore="offshore", hydro="hydro", pumped="hydro", battery="battery", biomass="bio")
    ids = {r["id"]: r for r in rows}
    for s in stations:
        if s["name"] in BY_HAND:
            if BY_HAND[s["name"]] in ids:
                ids[BY_HAND[s["name"]]]["station"] = s["name"]
            continue
        near = []
        for r in rows:
            if r["type"] != kinds.get(s["kind"]) or r["phase"] not in ("operational", "construction") or r["lat"] == "" or not s["lat"]:
                continue
            km = math.hypot((float(r["lat"]) - float(s["lat"])) * 111.3, (float(r["lon"]) - float(s["lon"])) * 61)
            a, b = word_key(s["name"]), word_key(r["name"])
            if km < (60 if r["type"] == "offshore" else 20) and a:
                near.append((bool(set(a.split()) <= set(b.split())), SequenceMatcher(None, a, b).ratio(), float(r["mw"] or 0), r))
        best = max((x for x in near if x[0] or x[1] > .75), key=lambda x: x[:3], default=None)
        if best:
            best[3]["station"] = s["name"]


def build(raw: bytes, before: dict[str, dict], areas: list, stations: list[dict]) -> list[dict]:
    """The Scottish projects in the official file. before: the current list, by id. areas: council outlines."""
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("cp1252")
    clean = lambda v: re.sub(r"\s+", " ", v or "").strip()   # noqa: E731
    day = lambda v: "-".join(reversed(clean(v).split("/")))   # noqa: E731
    figure = lambda v: clean(v).replace(",", "")   # noqa: E731
    last = lambda r, *names: max(day(r[n]) for n in names)   # noqa: E731
    rows, seen = [], set()
    for r in csv.DictReader(text.splitlines(keepends=True)):
        ref = clean(r["Ref ID"])
        if clean(r["Country"]) != "Scotland" or ref in seen:   # a few projects are listed twice
            continue
        seen.add(ref)
        old = before.get(ref, {})
        tech, x, y = clean(r["Technology Type"]), figure(r["X-coordinate"]), figure(r["Y-coordinate"])
        kind = next((k for word, k in TYPES if word in tech.lower() + " "), "bio")
        la, lo = lat_lon(float(x), float(y)) if x and y else ("", "")
        placed = la != "" and 54 < la < 62 and -12 < lo < 4
        la, lo = (round(la, 5), round(lo, 5)) if placed else ("", "")
        # The council outlines are simplified, so a project that has not moved keeps the council it had.
        still = placed and old.get("lat") and abs(float(old["lat"]) - la) + abs(float(old["lon"]) - lo) < 1e-4
        rows.append(dict(id=ref, name=clean(r["Site Name"]), type=kind, tech=tech, mw=float(figure(r["Installed Capacity (MWelec)"]) or 0) or "",
                         phase=phase(r["Development Status"]), status=clean(r["Development Status"]), operator=clean(r["Operator (or Applicant)"]),
                         council=old["council"] if still else council(la, lo, areas, kind in ("offshore", "marine")) if placed else "Not located", lat=la, lon=lo,
                         authority=clean(r["Planning Authority"]), ref=clean(r["Planning Application Reference"]), turbines=figure(r["No. of Turbines"]), height=figure(r["Height of Turbines (m)"]),
                         submitted=day(r["Planning Application Submitted"]), granted=last(r, "Appeal Granted", "Secretary of State - Granted", "Planning Permission  Granted"), construction=day(r["Under Construction"]), operational=day(r["Operational"]),
                         updated=day(r["Record Last Updated (dd/mm/yyyy)"]), layouts=old.get("layouts", ""), station=""))
    pair_stations(rows, stations)
    return rows
