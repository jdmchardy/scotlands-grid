"""The wind farms still to come, and when each joins the grid: gridscot/reference/pipeline.json.

It joins the project list (gridscot/projects.py) to NESO's Transmission Entry Capacity register, which
says when each project is due to connect. gridscot/updates.py calls build() when either one changes.
Offshore farms are paired by hand in OFFSHORE below, because several join the grid in more than one
place. Onshore farms are paired by name. A farm that is not in the register, or a new offshore one
nobody has paired yet, gets a typical date from how long past ones took, and is marked as a guess.
"""
import re
import statistics
from collections import defaultdict
from datetime import date, timedelta
from difflib import SequenceMatcher

from .analysis import LIMITS, LINES, south_of

REGISTER = "17becbab-e3e8-473f-b303-3806f43a6a10"   # the register's id on NESO's data portal
STAGES = ("construction", "consented", "planning")
# Database id: (name to show, [(name in the register, limits its power must pass)]). Some farms in Scottish waters plug in in England.
ALL, B4, B6, B7, NONE = LIMITS, LIMITS[1:], LIMITS[2:], LIMITS[3:], []
OFFSHORE = {
    "2527": ("Inch Cape", [("Inch Cape Offshore Wind Farm Platform 1", B6), ("Inch Cape Offshore Wind Farm Platform 2", B6)]),
    "14144": ("Seagreen 1A", [("Seagreen 1A Offshore Wind Farm", B6)]),
    "9873": ("Berwick Bank", [("Berwick Bank Offshore Wind Farm A", B6), ("Berwick Bank Offshore Wind Farm B", B6), ("Berwick Bank Offshore Wind Farm C", B7)]),
    "11851": ("Green Volt", [("Green Volt Offshore Windfarm", ALL)]),
    "10772": ("West of Orkney", [("OWPL Windfarm", ALL)]),
    "12307": ("Caledonia North", [("Caledonia Offshore Wind Farm", ALL)]),
    "17559": ("Caledonia South", [("Caledonia Offshore Wind Farm", ALL)]),
    "11989": ("Pentland Floating", [("Pentland Floating Offshore Wind Farm", ALL)]),
    "11035": ("Salamander", [("Salamander Offshore Wind Farm", ALL)]),
    "13419": ("Bellrock", [("Bellrock Offshore Wind Farm", ALL)]),
    "13418": ("Bowdun", [("Bowdun (ex Cluaran Deas Ear) Offshore Wind Farm", ALL)]),
    "13417": ("Ayre", [("Ayre (ex Cluaran Ear - Thuath) Offshore Wind Farm", ALL)]),
    "10920": ("Morven North", [("Morven A Offshore Wind Farm (Prev Phoenix 1A)", B7), ("Phoenix 1B Offshore Wind Farm", B6)]),
    "21087": ("Morven South", [("Morven A Offshore Wind Farm (Prev Phoenix 1A)", B7), ("Phoenix 1B Offshore Wind Farm", B6)]),
    "11613": ("Buchan", [("Buchan 01 Offshore Wind Farm", ALL)]),
    "13428": ("MachairWind", [("Machair Offshore Wind Farm", B6)]),
    "13429": ("Ossian", [("Ossian 1 Offshore Wind Farm", B4), ("Ossian 2 Offshore Wind Farm", NONE), ("Ossian 3 Offshore Wind Farm", NONE), ("Ossian 4 Offshore Wind Farm", B6)]),
    "13431": ("Muir Mhòr", [("Muir Mhor Offshore Wind Farm", ALL)]),
    "13432": ("MarramWind", [("Marram Wind Offshore Wind Farm", ALL)]),
    "13528": ("Cenos", [("CENOS", ALL)]),
    "13735": ("Spiorad na Mara", [("Spiorad Na Mara Offshore Wind Farm", ALL)]),
}
DEMOS = {"14484", "6264"}   # Forthwind and Dounreay Trì: demonstration projects at sea, on the map but not in the forecast
TIDY = {"6629": "Sanquhar 2"}   # names the database spells out at length
# Onshore names the register spells differently.
ONSHORE = {"glen ullinish 2": "glen ullinish", "uisenis": "muaitheabhal", "aultmore forest buckie": "aultmore", "glendye estate": "glendye", "stranoch 2": "stranoch", "tangy 4": "tangy 4 wf", "troston loch": "troston", "coille linne turbines": "coille linne",
           "rowan": "rowan energyfarm", "tomchrasky estate": "tomchrasky", "dell 2": "dell", "druim leathann": "druim leathann bega", "gladsmuir hills": "gladsmuir", "over hill": "overhill", "glenmuckloch hill kirkconnel turbines": "glenmuckloch",
           "forsinain forest": "forsinain", "sallachy estate": "sallachy", "fetteresso": "mid hill", "hill wethersta turbines": None}
STOP = set("wind farm windfarm windfarms energy park project hybrid storage limited ltd renewable renewables resubmission the of and community new land at near revised proposed hub variation bess with battery cluster development onshore power phase stage".split())
SAME = {"ext": "extension", "extn": "extension", "ii": "2", "iii": "3", "iv": "4", "two": "2", "three": "3", "i": "", "1": ""}


def key(name: str) -> str:
    name = re.sub(r"\(.*?\)", " ", name.lower().replace("'", "").replace("’", ""))
    words = [SAME.get(w, w) for w in re.findall(r"[a-z0-9]+", name)]
    return " ".join(w for w in words if w and w not in STOP)


def pair(name, register):
    """The register entries for an onshore farm, or None."""
    options = [name, *re.findall(r"\((.*?)\)", name), *re.split(r" - |, |/", name)]
    for k in filter(None, map(key, options)):
        if k in ONSHORE:
            return register.get(ONSHORE[k])
        if k in register:
            return register[k]
    marks = lambda s: {w for w in s.split() if w.isdigit() or w in ("extension", "repower", "repowering")}   # noqa: E731
    best = max(((SequenceMatcher(None, " ".join(sorted(key(name).split())), " ".join(sorted(k.split()))).ratio(), k) for k in register if marks(k) == marks(key(name))), default=(0, None))
    return register[best[1]] if best[0] > .9 else None


def build(plans: list[dict], entries: list[dict], edition: str, register: str, now: date) -> tuple[dict, list[str]]:
    """The file's contents, and anything a person should look at. edition and register: when each source is from."""
    num, notes = lambda x: float(x or 0), []   # noqa: E731
    day = lambda x: date.fromisoformat(x) if x else None   # noqa: E731

    # How long past projects took, and how many were built.
    def gap(kind, a, b, least=5):
        return statistics.median((day(p[b]) - day(p[a])).days / 365.25 for p in plans if p["type"] == kind and p[a] and p[b] and p[b] >= p[a] and num(p["mw"]) >= (least if kind == "onshore" else 0))
    took = {k: dict(build=round(gap(k, "construction", "operational"), 1), granted=round(gap(k, "granted", "operational"), 1), applied=round(gap(k, "submitted", "operational"), 1)) for k in ("onshore", "offshore")}

    def fate(col, a=2005, b=2017):
        out = defaultdict(float)
        for p in plans:
            if p["type"] == "onshore" and p[col] and a <= int(p[col][:4]) <= b and p["status"] != "Revised":
                out[p["phase"]] += num(p["mw"])
        return dict(running=round(out["operational"] / sum(out.values()), 3), building=round(out["construction"] / sum(out.values()), 3), gw=round(sum(out.values()) / 1000, 1))

    by_name, by_key, at_sea = defaultdict(list), defaultdict(list), defaultdict(list)
    for e in entries:
        if e["MW Effective From"] and num(e["MW Increase / Decrease"]) > 0:
            by_name[e["Project Name"]].append(e)
            if e["HOST TO"] in ("SHET", "SPT") and "Wind Onshore" in (e["Plant Type"] or ""):
                by_key[key(e["Project Name"])].append(e)
            if "Wind Offshore" in (e["Plant Type"] or ""):
                at_sea[key(e["Project Name"])].append(e)

    def floor(p, kind):
        """The earliest a farm could be running, given its stage and how long such farms take to build."""
        t, later = took[kind], lambda d, y: d + timedelta(days=365.25 * y)
        if p["phase"] == "construction":
            return max(later(day(p["construction"]) or now, t["build"]), date(now.year + 1, 6, 30)), None
        if p["phase"] == "consented":
            return later(now, t["build"]), later(day(p["granted"]) or now, t["granted"])
        return later(now, t["granted"]), later(day(p["submitted"]) or now, t["applied"])

    wind, seen = [], defaultdict(float)
    for p in plans:
        mw, kind = num(p["mw"]), p["type"]
        if kind not in ("onshore", "offshore") or p["phase"] not in STAGES or mw < 10 or p["id"] in DEMOS:
            continue
        least, guess = floor(p, kind)
        name = TIDY.get(p["id"], re.sub(r"\s*[-–,]?\s*\(?(Offshore )?(Wind ?farm|Wind Turbines|Wind Farm & Battery Storage)\)?$", "", p["name"].strip(), flags=re.I).strip(" -"))
        if kind == "offshore":
            name, places = OFFSHORE.get(p["id"], (name, []))
            found = [(e, path) for n, path in places for e in by_name[n] or at_sea[key(n)]]
            if not found:
                path = B6 if 0 < num(p["lat"]) < 57 else ALL
                found = [(e, path) for e in pair(p["name"], at_sea) or []]
                notes.append(f"{p['name']} ({mw:g} MW at sea) needs pairing by hand in gridscot/pipeline.py. For now it has {'the date of the register entry with its name' if found else 'a typical date'}.")
            parts = [(num(e["MW Increase / Decrease"]), day(e["MW Effective From"]), path) for e, path in found] or [(1, guess or least, path)]
        else:
            lat, lon = num(p["lat"]) or 55.3, num(p["lon"]) or -3.9
            north = not south_of(LINES[LIMITS[1]], lat, lon)
            path = B6 if not north else B4 if south_of(LINES[LIMITS[0]], lat, lon) else ALL
            found = pair(p["name"], by_key)
            parts = [(num(e["MW Increase / Decrease"]), day(e["MW Effective From"]), path) for e in found or []] or [(1, guess or least, path)]
            seen["paired" if found else "typical"] += mw
        total = sum(x[0] for x in parts)
        joins = defaultdict(float)
        for share, when, path in parts:
            joins[(max(when, least).year, len(path))] += mw * share / total
        wind.append(dict(id=p["id"], name=name, mw=round(mw, 1), kind=kind, stage=p["phase"], who=p["operator"], joins=[[y, n, round(v, 1)] for (y, n), v in sorted(joins.items())], **({} if found else {"guess": True})))
    wind.sort(key=lambda x: -x["mw"])

    stages = defaultdict(lambda: defaultdict(float))
    for p in plans:
        if p["phase"] in (*STAGES, "operational"):
            k = p["type"] if p["type"] in ("onshore", "offshore", "solar", "battery") else "pumped" if "Pumped" in p["tech"] else None
            if k:
                stages[k][p["phase"]] += num(p["mw"]) / 1000
    queue = dict(gw_2030=10.4, gw_2035=.9, source="NESO, connections reform results, January 2026", url="https://www.neso.energy/document/374936/download")
    out = dict(planning=edition, register=register, stages={k: {s: round(v, 2) for s, v in d.items()} for k, d in stages.items()}, took=took, applied=fate("submitted"), granted=fate("granted"), paired=round(seen["paired"] / (seen["paired"] + seen["typical"]), 2),
               queue=queue, wind=wind,
               source=f"Renewable Energy Planning Database, UK Government, {edition}", url="https://www.gov.uk/government/publications/renewable-energy-planning-database-quarterly-extract",
               source2="NESO connection register", url2="https://www.neso.energy/data-portal/transmission-entry-capacity-tec-register")
    return out, notes
