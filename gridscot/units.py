"""Which Balancing Mechanism units are in Scotland, what they are and where they stand.

Large units carry no region in Elexon's data. Their transmission loss factor is set by
zone, though, so a unit sharing the usual North or South Scotland factor is in that zone.
stations.csv names and places the known ones and wins where the two disagree.
"""
import csv
from collections import Counter

from .config import REFERENCE

GROUP_ZONE = {"_P": "N", "_N": "S"}
FUEL_KIND = {"WIND": "wind_onshore", "NPSHYD": "hydro", "PS": "pumped", "NUCLEAR": "nuclear",
             "CCGT": "gas", "OCGT": "gas", "BIOMASS": "biomass"}


def stations():
    with open(REFERENCE / "stations.csv", newline="") as f:
        return [dict(r, lat=float(r["lat"]) if r["lat"] else None,
                     lon=float(r["lon"]) if r["lon"] else None) for r in csv.DictReader(f)]


def _num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


def zone_factors(rows) -> dict[float, str]:
    out = {}
    for group, zone in GROUP_ZONE.items():
        seen = Counter(round(_num(r.get("transmissionLossFactor")), 7) for r in rows if r.get("gspGroupId") == group)
        if seen:
            out[seen.most_common(1)[0][0]] = zone
    return out


def classify(rows) -> tuple[list[tuple], dict[str, str]]:
    """Returns rows for the unit table, and the fuel of every unit in Great Britain."""
    known = sorted(stations(), key=lambda s: -len(s["prefix"]))
    factors = zone_factors(rows)
    scottish, fuels = {}, {}
    for r in rows:
        uid = r.get("elexonBmUnit")
        if not uid:
            continue
        fuel = r.get("fuelType") or ""
        fuels[uid] = fuel or "UNKNOWN"
        place = next((s for s in known if uid.startswith(s["prefix"])), None)
        if place:
            zone, kind = place["zone"], place["kind"]
        else:
            zone = GROUP_ZONE.get(r.get("gspGroupId")) or (
                None if r.get("gspGroupId") else factors.get(round(_num(r.get("transmissionLossFactor")), 7)))
            cap, dem = _num(r.get("generationCapacity")), -_num(r.get("demandCapacity"))
            kind = FUEL_KIND.get(fuel)
            if fuel == "OTHER" and cap > 0 and dem > 0.6 * cap:
                kind = "battery"
        if not zone or not kind or uid.startswith("I_"):
            continue
        name = r.get("bmUnitName") or uid
        scottish[uid] = (uid, r.get("nationalGridBmUnit"), name, r.get("leadPartyName"), kind, zone,
                         max(_num(r.get("generationCapacity")), 0), place["name"] if place else name,
                         place["lat"] if place else None, place["lon"] if place else None)
    return list(scottish.values()), fuels
