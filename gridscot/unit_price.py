"""Splits Ofgem's electricity unit rate into its parts, for the Unit price tab.

Ofgem publishes the workings of each price cap as spreadsheets. gridscot/updates.py looks for new ones
and calls build() with three: the cap level model, annex 2 (wholesale) and annex 3 (electricity
networks). Annex 3 is often published for a longer spell, so the newest quarter it covers is used.
"""
import io
import re

import openpyxl

KWH = 2500   # Ofgem's typical home
REGIONS = {"north": ("Northern Scotland", "North of Scotland"), "south": ("Southern Scotland", "South of Scotland"), "gb": ("GB average", "Great Britain")}


QUARTER = re.compile(r"^(January|April|July|October) (\d{4}) - (March|June|September|December) \d{4}$")


def rows(book: bytes, sheet: str) -> list[tuple]:
    return list(openpyxl.load_workbook(io.BytesIO(book), read_only=True, data_only=True)[sheet].iter_rows(values_only=True))


def quarters(table) -> list[str]:
    """The quarters a sheet has columns for, in order. Most run years ahead, with nothing in them yet."""
    return next(q for r in table[:16] if (q := [v.strip() for v in r if isinstance(v, str) and QUARTER.match(v.strip())]))


def label(quarter: str) -> str:
    first, last = quarter.split(" - ")
    return f"{first if first.split()[1] != last.split()[1] else first.split()[0]} to {last}"


def column(table, quarter):
    for r in table[:16]:
        for j, v in enumerate(r):
            if isinstance(v, str) and v.strip() == quarter:
                return j
    raise ValueError(f"{quarter} is not in the spreadsheet")


def num(v):
    return float(v) if isinstance(v, (int, float)) else 0.0


def model(table, quarter):
    """{region: {component: £ a year}} from the main model."""
    j, out = column(table, quarter), {}
    for r in table:
        if r[2] and r[3]:
            out.setdefault(r[3], {})[r[2]] = num(r[j])
    return out


def by_region(table, j, start, stop=None):
    """First block of 14 regions after a heading that contains `start`, plus their mean, which is Ofgem's GB average."""
    out, on = {}, False
    for r in table:
        cells = [str(x) for x in r[:6] if x is not None]
        on = on or any(start in c for c in cells)
        name = next((c for c in cells if c in NAMES), None)
        if on and name:
            if name in out:
                break
            out[name] = num(r[j])
            if len(out) == 14:
                break
    out["GB average"] = sum(out.values()) / 14
    return out


NAMES = ("Eastern", "East Midlands", "London", "N Wales and Mersey", "Midlands", "Northern", "North West", "Southern",
         "South East", "South Wales", "Southern Western", "Yorkshire", "Southern Scotland", "Northern Scotland")


def split(full, nil, wholesale, balance, quarter, charges):
    full, nil = model(full, quarter), model(nil, quarter)
    cfd = by_region(wholesale, column(wholesale, quarter), "CFD allowance")
    bsuos = by_region(balance, column(balance, charges), "Single-Rate")
    out = {}
    for key, (name, _) in REGIONS.items():
        unit = {k: (v - nil[name].get(k, 0)) / KWH * 100 for k, v in full[name].items() if not k.startswith("Total")}
        total = next(v for k, v in full[name].items() if k.startswith("Total")) - next(v for k, v in nil[name].items() if k.startswith("Total"))
        c, b = cfd[name] / KWH * 100, bsuos[name] / KWH * 100
        parts = {"energy": unit["DF"] - c, "standby": unit["CM"], "wires": unit["NC"] - b, "balancing": b, "policy": unit["PC"] + c,
                 "supplier": unit["OC"] + unit["CO"] + unit["IC"] + unit["SMNCC"] + unit["PAAC"] + unit["PAP"] + unit["AA"], "debt": unit["DRC"], "profit": unit["E"] + unit["H"]}
        rate = total / KWH * 100
        if abs(sum(parts.values()) - rate) > .01:
            raise ValueError(f"The parts of the {key} price add up to {sum(parts.values()):.2f}p, not {rate:.2f}p")
        out[key] = {"rate": round(rate, 2), "parts": {k: round(v, 2) for k, v in parts.items()}, "supplier_profit": round(unit["E"], 2)}
    return out


def build(cap: bytes, annex2: bytes, annex3: bytes, old: dict) -> tuple[dict, float]:
    """The file's contents, with its wording carried over from old, and the profit a supplier is allowed on each unit."""
    full, nil, wholesale = rows(cap, "ElecSingle_Other_Benchmark"), rows(cap, "ElecSingle_Other_Nil"), rows(annex2, "1a Wholesale allowance")
    balance, pylons = rows(annex3, "2c BSUoS"), rows(annex3, "2a TNUoS")
    known = [q for q in quarters(full) if model(full, q)["GB average"].get("DF")]
    quarter, before = known[-1], known[-2]
    order = quarters(balance)
    charges = [q for q in order[:order.index(quarter) + 1] if by_region(balance, column(balance, q), "Single-Rate")["GB average"]][-1]
    now, was = (split(full, nil, wholesale, balance, q, charges) for q in (quarter, before))
    tn = by_region(pylons, column(pylons, charges), "Single-Rate")
    regions = [dict(id=k, name=shown, rate=now[k]["rate"], parts=now[k]["parts"], was=was[k]["rate"], was_energy=was[k]["parts"]["energy"], pylons_year=round(tn[name], 2)) for k, (name, shown) in REGIONS.items()]
    return old | dict(quarter=quarter, kwh=KWH, regions=regions, label=label(quarter), before_label=label(before)), now["gb"]["supplier_profit"]
