"""Turns stored half hours into answers. Money is what consumers pay through the grid operator.

Two costs arise when a line is full:
  turn-down    paying a Scottish wind farm to stop           (accepted bids, measured)
  replacement  paying a plant past the bottleneck to start   (accepted offers, ESTIMATED share)

Elexon does not say which offer replaced which wind farm. For each half hour the energy
turned down in Scotland is matched with energy turned up elsewhere in Great Britain, at the
average price of all such offers in that half hour, and never more than was actually bought.

Turn-down can be negative. A farm on a fixed-price contract hands back the difference when the
market is above its price, but only on what it generates. Switched off, it keeps the sale and
hands nothing back, so it will pay to be switched off. "paid" and "back" keep the two apart.

Sharing the cost between bottlenecks
NESO publishes how much power wants to cross each limit and how much fits. Power from the
Highlands has to pass four limits to reach the Midlands, and often several are full at once.
Take a half hour that is 1 GW too much for one line and 3 GW too much for another. The first
1 GW is shared equally between both, and the next 2 GW is down to the second alone. This does
not depend on which line is counted first. Wind farms are only counted at limits they sit behind.
"""
import json
import time
from collections import defaultdict
from datetime import date, datetime, timedelta
from functools import lru_cache

from .config import REFERENCE
from .timeutil import HALF_HOUR, LONDON, day_start, period_of, today



def joins(w: dict) -> list:
    """For the projects map: first and last year, the most and fewest limits its power passes, and whether the year is a guess."""
    years, limits = [j[0] for j in w["joins"]], [j[1] for j in w["joins"]]
    return [min(years), max(years), max(limits), min(limits), int(w.get("guess", False))]


VERSION = 0


def load() -> None:
    """Reads the reference files. gridscot/updates.py calls this again when it has replaced one of them."""
    global FACTS, UPGRADES, OWNERSHIP, PIPELINE, PAGE_FACTS, BUILT, LIMITS, LINES, VERSION
    read = lambda name: json.loads((REFERENCE / f"{name}.json").read_text(encoding="utf-8"))   # noqa: E731
    facts, upgrades, ownership, pipeline = map(read, ("facts", "upgrades", "ownership", "pipeline"))
    wind, years = pipeline["wind"], [y for y in upgrades["grid"]["years"] if y >= min(today().year, upgrades["grid"]["years"][-1])]
    adds = lambda stage, year: round(sum(mw for w in wind if w["stage"] == stage for y, _, mw in w["joins"] if y <= year) / 1000, 2)   # noqa: E731
    PAGE_FACTS = facts | {
        "upgrades": upgrades, "ownership": ownership, "planning": read("planning"), "unit_price": read("unit_price"), "editions": read("editions"),
        "pipeline": pipeline | {"wind": wind[:10], "more": len(wind) - 10, "years": years, "after": round(sum(mw for w in wind for y, _, mw in w["joins"] if y > years[-1]) / 1000, 1),
                                "by_year": {stage: [adds(stage, y) for y in years] for stage in ("construction", "consented", "planning")}},
        "projects": {"joins": {w["id"]: joins(w) for w in wind}}}
    FACTS, UPGRADES, OWNERSHIP, PIPELINE = facts, upgrades, ownership, pipeline
    BUILT = {f["name"]: f["mw"] for f in ownership["owners"]["farms"]}   # farms whose registered size is not what was built
    LIMITS = [b["id"] for b in facts["boundaries"]]                        # north to south
    LINES = {b["id"]: b["line"] for b in facts["boundaries"]}
    VERSION += 1


load()

WIND = ("wind_onshore", "wind_offshore")
NO_LIMIT = 9999   # NESO writes 10,000 MW when it expects no limit to apply
KINDS = ("wind_onshore", "wind_offshore", "nuclear", "hydro", "gas", "biomass", "pumped", "battery")


def half_hours(con, a: int, b: int) -> list[dict]:
    """One row per half hour in which Scottish wind was turned down."""
    rows = con.execute(f"""
      SELECT b.ts, u.zone, -sum(b.bid_mwh) mwh, sum(b.bid_gbp) gbp,
        sum(max(b.bid_gbp, 0)) paid, -sum(CASE WHEN b.bid_gbp>0 THEN b.bid_mwh ELSE 0 END) paid_mwh FROM bm_hh b JOIN unit u ON u.id=b.unit
      WHERE b.ts>=? AND b.ts<? AND u.kind IN {WIND} AND b.bid_mwh<0 GROUP BY b.ts, u.zone""", (a, b))
    out = defaultdict(lambda: dict(N=0.0, S=0.0, down=0.0, down_gbp=0.0, paid=0.0, paid_mwh=0.0))
    for r in rows:
        h = out[r["ts"]]
        h[r["zone"]] += r["mwh"]
        h["down"] += r["mwh"]
        h["down_gbp"] += r["gbp"]
        h["paid"] += r["paid"]
        h["paid_mwh"] += r["paid_mwh"]
    offers = {r["ts"]: (r["m"], r["g"]) for r in con.execute(
        "SELECT ts, sum(off_mwh) m, sum(off_gbp) g FROM rest_hh WHERE ts>=? AND ts<? AND off_mwh>0 GROUP BY ts", (a, b))}
    market = {r["ts"]: r["market"] for r in con.execute("SELECT ts, market FROM price_hh WHERE ts>=? AND ts<?", (a, b))}
    result = []
    for ts in sorted(out):
        h = out[ts]
        m, g = offers.get(ts, (0, 0))
        h["repl"] = min(h["down"], m)
        h["repl_price"] = g / m if m else None
        h["repl_gbp"] = h["repl"] * g / m if m else 0.0
        h["market"] = market.get(ts)
        result.append(dict(ts=ts, **h))
    return result


@lru_cache(maxsize=200_000)
def bucket(ts: int, step: str) -> str:
    if step == "hh":
        return str(ts)
    d = datetime.fromtimestamp(ts, LONDON)
    return d.strftime("%Y-%m-%d" if step == "day" else "%Y-%m")


def pick_step(a: date, b: date) -> str:
    n = (b - a).days + 1
    return "hh" if n <= 8 else "day" if n <= 95 else "month"


def period(con, start: date, end: date) -> dict:
    a, b = day_start(start), day_start(end + timedelta(days=1))
    step = pick_step(start, end)
    hh = half_hours(con, a, b)
    series: dict[str, dict] = defaultdict(lambda: defaultdict(float))

    def add(ts, key, mwh):
        series[bucket(ts, step)][key] += mwh

    # Hours each bucket really covers, so a part-filled month still gives a true average.
    for key, table in (("gen_h", "gen_hh"), ("dem_h", "demand_hh"), ("bal_h", "rest_hh")):
        for r in con.execute(f"SELECT DISTINCT ts FROM {table} WHERE ts>=? AND ts<?", (a, b)):
            add(r["ts"], key, 0.5)

    for r in con.execute("SELECT ts, kind, sum(mwh) m FROM gen_hh WHERE ts>=? AND ts<? GROUP BY ts, kind", (a, b)):
        add(r["ts"], r["kind"], r["m"])
    for r in con.execute("SELECT * FROM demand_hh WHERE ts>=? AND ts<?", (a, b)):
        add(r["ts"], "demand", r["scot_mw"] / 2)
        if r["transfer_mw"] is not None:
            add(r["ts"], "south", r["transfer_mw"] / 2)
        if r["moyle_mw"] is not None:
            add(r["ts"], "ireland", -r["moyle_mw"] / 2)   # NESO counts imports as positive
    for h in hh:
        for key in ("down", "down_gbp", "paid", "repl_gbp"):
            add(h["ts"], key, h[key])
        add(h["ts"], "back", h["down_gbp"] - h["paid"])

    totals = defaultdict(float)
    for row in series.values():
        for k, v in row.items():
            totals[k] += v

    cover = coverage(con, a, b)
    down, gbp, repl = totals["down"], totals["down_gbp"], totals["repl_gbp"]
    wind = totals["wind_onshore"] + totals["wind_offshore"]
    span = (end - start).days + 1
    metered_days = cover["metered"]
    out = {
        "from": str(start), "to": str(end), "days": span, "step": step, "coverage": cover,
        "totals": {k: round(v, 1) for k, v in totals.items()},
        "down_north": round(sum(h["N"] for h in hh)), "down_south": round(sum(h["S"] for h in hh)),
        "hours_down": len(hh) / 2,
        "replaced_mwh": round(sum(h["repl"] for h in hh)),
        "pence": pence(con, a, b, gbp + repl, totals["bal_h"]),
        "series": [dict(t=k, **{x: round(y, 2) for x, y in series[k].items()}) for k in sorted(series, key=_order)],
        "farms": farms(con, start, end), "worked": worked(hh), "bottlenecks": bottlenecks(con, a, b, start, end),
        "jams": costs_by_limit(con, a, b, hh), "glut": glut(con, a, b), "own_price": own_price(con, a, b), "sales": sales(con, a, b),
        "outlook": outlook(con, a, b, start, end) if 364 <= span <= 366 else None,
        "market_avg": _avg(con, "market", a, b), "check": check(con, hh, start, end),
    }
    if metered_days and wind:
        # Only compare wind made with wind lost over days that have both.
        m0 = con.execute("SELECT min(day) a, max(day) b FROM gen_day WHERE day>=? AND day<=?", (str(start), str(end))).fetchone()
        lost = sum(h["down"] for h in hh if m0["a"] <= bucket(h["ts"], "day") <= m0["b"])
        out["wind_lost_share"] = lost / (lost + wind)
    return out


def pence(con, a, b, cost, hours):
    """Cost spread evenly over every unit used in Great Britain, in pence per kWh."""
    mw = con.execute("SELECT avg(gb_mw) v FROM demand_hh WHERE ts>=? AND ts<?", (a, b)).fetchone()["v"]
    return round(cost / (mw * hours) / 10, 2) if mw and hours else None


def check(con, hh, start: date, end: date):
    """Our cost beside NESO's total for thermal constraints anywhere in Great Britain, over
    exactly the days for which both exist. Ours covers Scottish wind only, so it should be lower."""
    neso = {r["day"]: r["gbp"] for r in con.execute(
        "SELECT day, gbp FROM neso_cost WHERE day>=? AND day<=? AND boundary='GB-ALL'", (str(start), str(end)))}
    held = {r["day"] for r in con.execute("SELECT day FROM fetched WHERE source='balancing'")}
    both = neso.keys() & held
    if not both:
        return None
    ours = sum(h["down_gbp"] + h["repl_gbp"] for h in hh if bucket(h["ts"], "day") in both)
    return {"days": len(both), "to": max(both), "ours": round(ours), "neso": round(sum(neso[d] for d in both))}


def _order(k):
    return int(k) if k.isdigit() and len(k) > 6 else k


def _avg(con, col, a, b):
    v = con.execute(f"SELECT avg({col}) v FROM price_hh WHERE ts>=? AND ts<?", (a, b)).fetchone()["v"]
    return round(v, 2) if v is not None else None


def coverage(con, a, b) -> dict:
    out = {}
    for name, table in (("balancing", "rest_hh"), ("metered", "gen_hh"), ("demand", "demand_hh"), ("prices", "price_hh"), ("flows", "flow_hh")):
        r = con.execute(f"SELECT count(DISTINCT (ts-?)/86400) n FROM {table} WHERE ts>=? AND ts<?", (a, a, b)).fetchone()
        out[name] = r["n"]
    return out


def farms(con, start: date, end: date) -> list[dict]:
    a, b = day_start(start), day_start(end + timedelta(days=1))
    out: dict[str, dict] = {}
    for u in con.execute("SELECT * FROM unit"):
        f = out.setdefault(u["station"], dict(name=u["station"], kind=u["kind"], zone=u["zone"], lat=u["lat"], lon=u["lon"],
                                              capacity=0.0, units=[], party=u["party"], gen=None, down=0.0, gbp=0.0))
        f["capacity"] += u["capacity"]
        f["units"].append(u["id"])
    where = {u: f for f in out.values() for u in f["units"]}
    for r in con.execute("SELECT unit, -sum(bid_mwh) m, sum(bid_gbp) g FROM bm_hh WHERE ts>=? AND ts<? AND bid_mwh<0 GROUP BY unit", (a, b)):
        if r["unit"] in where:
            where[r["unit"]]["down"] += r["m"]
            where[r["unit"]]["gbp"] += r["g"]
    for r in con.execute("SELECT unit, sum(mwh) m FROM gen_day WHERE day>=? AND day<=? GROUP BY unit", (str(start), str(end))):
        if r["unit"] in where:
            f = where[r["unit"]]
            f["gen"] = (f["gen"] or 0) + r["m"]
    for f in out.values():
        f["capacity"] = BUILT.get(f["name"], f["capacity"])
        for k in ("capacity", "gen", "down", "gbp"):
            f[k] = None if f[k] is None else round(f[k], 1)
    return sorted(out.values(), key=lambda f: -f["gbp"])


def worked(hh: list[dict]):
    """The single most expensive half hour, as a receipt."""
    full = [h for h in hh if h["repl_price"]]
    if not full:
        return None
    h = max(full, key=lambda h: h["down_gbp"] + h["repl_gbp"])
    return {k: (round(v, 2) if isinstance(v, float) else v) for k, v in h.items()}


def bottlenecks(con, a, b, start, end) -> list[dict]:
    """Day-ahead flow is what would run if nothing were turned down, so flow above the limit
    is the size of the problem before the grid operator acts."""
    out = {}
    for r in con.execute(f"""WITH f AS (SELECT boundary, flow_mw, CASE WHEN limit_mw<{NO_LIMIT} THEN limit_mw END lim
            FROM flow_hh WHERE ts>=? AND ts<? AND limit_mw>0)
          SELECT boundary, count(*) n, avg(lim) lim, min(lim) lo, max(lim) hi, avg(flow_mw) flow,
          coalesce(sum(flow_mw>lim),0) over_n, coalesce(sum(max(flow_mw-lim,0))/2,0) over_mwh
          FROM f GROUP BY boundary HAVING avg(lim) IS NOT NULL""", (a, b)):
        out[r["boundary"]] = dict(id=r["boundary"], limit=round(r["lim"]), limit_min=round(r["lo"]), limit_max=round(r["hi"]),
                                  flow=round(r["flow"]), over_share=r["over_n"] / r["n"], over_mwh=round(r["over_mwh"]))
    for r in con.execute("SELECT boundary, sum(gbp) g, sum(mwh) m, max(day) last FROM neso_cost WHERE day>=? AND day<=? GROUP BY boundary", (str(start), str(end))):
        out.setdefault(r["boundary"], dict(id=r["boundary"])).update(neso_gbp=round(r["g"]), neso_mwh=round(r["m"]), neso_to=r["last"])
    return sorted(out.values(), key=lambda x: -(x.get("neso_gbp") or 0))


# ---- which bottleneck cost what ------------------------------------------------------------
def south_of(line, lat, lon) -> bool:
    """True if the point is south of a line that runs west to east."""
    crossings = sum((y0 > lon) != (y1 > lon) and x0 + (lon - y0) * (x1 - x0) / (y1 - y0) > lat for (x0, y0), (x1, y1) in zip(line, line[1:]))
    return crossings % 2 == 1


def behind(unit) -> tuple:
    """The limits a station's power must pass on its way south."""
    if unit["zone"] == "S":
        return tuple(LIMITS[2:])
    if unit["lat"] is not None and south_of(LINES[LIMITS[0]], unit["lat"], unit["lon"]):
        return tuple(LIMITS[1:])
    return tuple(LIMITS)


def jams(con, a, b, hh) -> list[dict]:
    """The cost of each half hour, split by where the wind was, with how far over each limit
    the power wanting to pass it was."""
    group = {u["id"]: behind(u) for u in con.execute("SELECT * FROM unit")}
    where = defaultdict(lambda: defaultdict(float))
    for r in con.execute(f"""SELECT b.ts, b.unit, -b.bid_mwh m FROM bm_hh b JOIN unit u ON u.id=b.unit
          WHERE b.ts>=? AND b.ts<? AND b.bid_mwh<0 AND u.kind IN {WIND}""", (a, b)):
        where[r["ts"]][group[r["unit"]]] += r["m"]
    over = defaultdict(dict)
    for r in con.execute("SELECT * FROM flow_hh WHERE ts>=? AND ts<? AND limit_mw>0 AND limit_mw<?", (a, b, NO_LIMIT)):
        if r["flow_mw"] > r["limit_mw"]:
            over[r["ts"]][r["boundary"]] = r["flow_mw"] - r["limit_mw"]
    out = []
    for h in hh:
        for path, mwh in where[h["ts"]].items():
            part = mwh / h["down"]
            out.append(dict(ts=h["ts"], mwh=mwh, net=part * (h["down_gbp"] + h["repl_gbp"]), gross=part * (h["paid"] + h["repl_gbp"]),
                            over={k: v for k, v in over[h["ts"]].items() if k in path}))
    return out


def shares(over: dict) -> dict:
    """Splits 1 between the limits that were full, layer by layer."""
    full = sorted((v, k) for k, v in over.items() if v > 0)
    out, below = {k: 0.0 for _, k in full}, 0.0
    for i, (v, _) in enumerate(full):
        for _, k in full[i:]:
            out[k] += (v - below) / (len(full) - i) / full[-1][0]
        below = v
    return out


def saving(jam: list[dict], adds: dict) -> float:
    """What the period would have cost less with this many more MW at each limit."""
    total = 0.0
    for j in jam:
        if j["over"]:
            worst = left = 0
            for k, v in j["over"].items():
                worst = max(worst, v)
                left = max(left, v - adds.get(k, 0))
            total += j["gross"] * (1 - left / worst)
    return total


def costs_by_limit(con, a, b, hh) -> dict:
    jam = jams(con, a, b, hh)
    cost, mwh, during = defaultdict(float), defaultdict(float), defaultdict(float)
    other = 0.0
    for j in jam:
        split = shares(j["over"])
        for k, x in split.items():
            cost[k] += j["net"] * x
            mwh[k] += j["mwh"] * x
            during[k] += j["net"]
        if not split:
            other += j["net"]
    unlimited = 1e9
    grid = UPGRADES["grid"]
    adds = [{k: v[i] - v[0] for k, v in grid["fits"].items()} for i in range(len(grid["years"]))]
    held = [j for j in jam if j["over"]]
    net = sum(j["net"] for j in jam)
    known = {p["id"]: p["adds"] for p in UPGRADES["projects"] if p.get("adds")}
    both = {k: sum(p.get(k, 0) for p in known.values()) for k in LIMITS}
    return {
        "limits": {k: dict(cost=round(cost[k]), mwh=round(mwh[k]), during=round(during[k]), alone=round(saving(held, {k: unlimited}))) for k in LIMITS},
        "other": round(other), "all": round(saving(held, dict.fromkeys(LIMITS, unlimited))),
        "projects": {k: round(saving(held, v)) for k, v in known.items()} | {"together": round(saving(held, both))},
        "by_year": [dict(year=y, left=round(net - saving(held, x))) for y, x in zip(grid["years"], adds)],
    }


def glut(con, a, b) -> dict | None:
    """The GB wholesale price when Scotland made at least twice what it used, and when it ran short."""
    r = con.execute("""WITH g AS (SELECT ts, sum(max(mwh,0)) made FROM gen_hh WHERE ts>=? AND ts<? GROUP BY ts),
        x AS (SELECT p.market v, g.made/(d.scot_mw/2) r FROM price_hh p JOIN g ON g.ts=p.ts JOIN demand_hh d ON d.ts=p.ts WHERE p.market IS NOT NULL AND d.scot_mw>0)
        SELECT count(*) n, avg(CASE WHEN r>=2 THEN v END) plenty, sum(r>=2) np, avg(CASE WHEN r<1 THEN v END) short, sum(r<1) ns FROM x""", (a, b)).fetchone()
    if not r["n"] or r["plenty"] is None:
        return None
    return dict(plenty=round(r["plenty"], 1), plenty_share=r["np"] / r["n"], short=r["short"] and round(r["short"], 1), short_share=r["ns"] / r["n"])


# ---- if Scotland had its own price, and who earns from the surplus --------------------------
OWN = {"careful": (("SCOTEX",), 40), "full": (("SCOTEX", "SSHARN"), 0)}   # which full limits cut Scotland off, and the price then


def own_price(con, a, b) -> dict | None:
    """What Scotland's own wholesale price might have averaged, weighted by what it used.

    With one price for Scotland, its price would match Britain's until the line south filled up.
    Then only Scottish buyers are left for the extra wind, and the price drops. How far is a
    judgement, so there are two answers. "careful" drops it to £40 a MWh when the border is
    full. "full" drops it to nothing when the border or the next limit in England is full: half
    the wind switched off already costs more than £14 a MWh to stop, so would run for free.
    Weather, wind farms and demand stay as they were."""
    rows = con.execute("""SELECT d.ts, d.scot_mw w, p.market p FROM demand_hh d JOIN price_hh p ON p.ts=d.ts
        WHERE d.ts>=? AND d.ts<? AND p.market IS NOT NULL AND EXISTS (SELECT 1 FROM flow_hh f WHERE f.ts=d.ts)""", (a, b)).fetchall()
    used = sum(r["w"] for r in rows)
    if not used:
        return None
    over = defaultdict(dict)
    for r in con.execute("SELECT * FROM flow_hh WHERE ts>=? AND ts<? AND limit_mw>0 AND limit_mw<? AND flow_mw>limit_mw", (a, b, NO_LIMIT)):
        over[r["ts"]][r["boundary"]] = r["flow_mw"] - r["limit_mw"]

    def replay(limits, floor, adds):
        cut = [any(over[r["ts"]].get(k, 0) > adds.get(k, 0) for k in limits) if r["ts"] in over else False for r in rows]
        return dict(price=round(sum(r["w"] * (min(r["p"], floor) if c else r["p"]) for r, c in zip(rows, cut)) / used, 1), share=sum(cut) / len(rows))

    grid = UPGRADES["grid"]
    at = grid["years"].index(2030)
    later = {k: v[at] - v[0] for k, v in grid["fits"].items()}
    return {"gb": round(sum(r["w"] * r["p"] for r in rows) / used, 1), "hours": len(rows) / 2,
            **{k: replay(*v, {}) for k, v in OWN.items()}, "in_2030": {k: replay(*v, later) for k, v in OWN.items()}}


def sales(con, a, b) -> dict | None:
    """What Scottish power fetched at the wholesale price, and how much of that would be left
    after paying for the wind at the price new wind farms now accept in government auctions."""
    d = con.execute("""SELECT sum(max(d.transfer_mw,0)*p.market)/2 south, sum(max(d.transfer_mw,0))/2 south_mwh,
        sum(max(-d.moyle_mw,0)*p.market)/2 ireland, sum(d.scot_mw*p.market)/2 used, sum(d.scot_mw)/2 used_mwh, sum(d.gb_mw)/2 gb_mwh
        FROM demand_hh d JOIN price_hh p ON p.ts=d.ts WHERE d.ts>=? AND d.ts<? AND p.market IS NOT NULL""", (a, b)).fetchone()
    if not d["used_mwh"]:
        return None
    cost, made, wind = OWNERSHIP["wind_cost"], {}, {}
    for r in con.execute("""SELECT g.kind, sum(g.mwh) mwh, sum(g.mwh*p.market) gbp FROM gen_hh g JOIN price_hh p ON p.ts=g.ts
        WHERE g.ts>=? AND g.ts<? AND p.market IS NOT NULL GROUP BY g.kind""", (a, b)):
        made[r["kind"]] = dict(mwh=round(r["mwh"]), gbp=round(r["gbp"]))
        if r["kind"] in WIND:
            wind[r["kind"]] = r["gbp"] - r["mwh"] * cost[r["kind"]] * cost["raise"]
    return {k: round(d[k] or 0) for k in d.keys()} | {"made": made, "wind_left": round(sum(wind.values()))}


# ---- what would have helped --------------------------------------------------------------
# ---- the wind farms still to come -----------------------------------------------------------
COMING = {"building": ("construction",), "permitted": ("construction", "consented"), "all": ("construction", "consented", "planning")}
TORNESS = 2030   # Scotland's last nuclear station is due to stop in March of that year


def outlook(con, a, b, start: date, end: date) -> dict | None:
    """How much more wind power could get through, year by year, as wind farms and lines are added.

    Each half hour of the period is replayed. New wind farms blow like the ones already there: the
    output per MW of their kind and side of Scotland in that half hour, before anything was switched
    off. That is added to what wanted to cross each limit they sit behind. Each limit rises by what
    NESO plans to add. Whatever is over the tightest limit has to be held back.
    Demand, weather and other plants stay the same, except that Torness closes. New storage is left out."""
    flows = defaultdict(dict)
    for r in con.execute("SELECT * FROM flow_hh WHERE ts>=? AND ts<? AND limit_mw>0", (a, b)):
        flows[r["ts"]][r["boundary"]] = (r["flow_mw"], r["limit_mw"])
    wind, nuclear = defaultdict(lambda: [0.0] * 4), {}
    slot = {("wind_onshore", "N"): 0, ("wind_onshore", "S"): 1, ("wind_offshore", "N"): 2, ("wind_offshore", "S"): 3}
    for r in con.execute(f"SELECT ts, kind, zone, mwh FROM gen_hh WHERE ts>=? AND ts<? AND kind IN {WIND + ('nuclear',)}", (a, b)):
        if r["kind"] == "nuclear":
            nuclear[r["ts"]] = nuclear.get(r["ts"], 0) + r["mwh"] * 2
        else:
            wind[r["ts"]][slot[r["kind"], r["zone"]]] += max(r["mwh"], 0) * 2
    ran = sum(map(sum, wind.values())) / 2
    held_now = 0.0
    for r in con.execute(f"""SELECT b.ts, u.kind, u.zone, -sum(b.bid_mwh) m FROM bm_hh b JOIN unit u ON u.id=b.unit
          WHERE b.ts>=? AND b.ts<? AND b.bid_mwh<0 AND u.kind IN {WIND} GROUP BY 1, 2, 3""", (a, b)):
        if r["ts"] in wind:
            wind[r["ts"]][slot[r["kind"], r["zone"]]] += r["m"] * 2
            held_now += r["m"]
    size = [0.0] * 4
    for f in farms(con, start, end):
        if f["kind"] in WIND and (f["gen"] or 0) > 1000:   # leave out farms that were not running yet
            size[slot[f["kind"], f["zone"]]] += f["capacity"]
    times = sorted(t for t in flows if t in wind and len(flows[t]) == len(LIMITS))
    if len(times) < 1000 or not all(size):
        return None
    rate = [[wind[t][i] / size[i] for i in range(4)] for t in times]
    now = [[flows[t][k][0] for k in LIMITS] for t in times]
    fits = [[flows[t][k][1] if flows[t][k][1] < NO_LIMIT else max(flows[t][k][0], built) for k, built in zip(LIMITS, (b["gw"] * 1000 for b in FACTS["boundaries"]))] for t in times]
    torness = [nuclear.get(t, 0.0) for t in times]
    grid, scale = UPGRADES["grid"], (b - a) / HALF_HOUR / len(times) / 2e6   # to TWh over the period

    def replay(stages, year):
        new, i = [[0.0] * 4 for _ in LIMITS], grid["years"].index(year)
        total = [0.0] * 4
        for w in PIPELINE["wind"]:
            if w["stage"] in stages:
                for when, path, mw in w["joins"]:
                    if when <= year:
                        k = slot["wind_" + w["kind"], "N" if path == 0 or path > 2 else "S"]
                        total[k] += mw
                        for n in range(len(LIMITS) - path, len(LIMITS)):
                            new[n][k] += mw
        adds = [grid["fits"][k][i] - grid["fits"][k][0] for k in LIMITS]
        shut = year >= TORNESS
        made = held = full = 0.0
        border = []
        for x, was, fit, nuke in zip(rate, now, fits, torness):
            over = 0.0
            for n in range(4):
                m = new[n]
                want = was[n] + m[0] * x[0] + m[1] * x[1] + m[2] * x[2] + m[3] * x[3] - (nuke if shut and n > 1 else 0) - fit[n] - adds[n]
                if want > over:
                    over = want
                if n == 2:
                    border.append(want + fit[n] + adds[n])
            extra = total[0] * x[0] + total[1] * x[1] + total[2] * x[2] + total[3] * x[3]
            blown = extra + size[0] * x[0] + size[1] * x[1] + size[2] * x[2] + size[3] * x[3]
            made += extra
            held += min(over, blown)
            full += over > 0
        return dict(year=year, gw=round(sum(total) / 1000, 2), new=round(made * scale, 1), held=round(held * scale, 1), full=round(full / len(times), 3),
                    border=round(sorted(border)[int(.95 * len(border))] / 1000, 1))   # the windiest twentieth of the time

    base = replay((), grid["years"][0])
    return dict(ran=round(ran * scale * 2, 1), held=round(held_now * scale * 2, 1), check=base["held"], size=round(sum(size) / 1000, 1),
                years={k: [replay(v, y) for y in grid["years"] if y > (end - timedelta(days=183)).year] for k, v in COMING.items()})


def whatif(hh: list[dict], a: int, b: int, line_gw=0.0, store_gw=0.0, store_h=4.0, use_gw=0.0, market=None, efficiency=0.85) -> dict:
    """Replays the period with one change, against the half hours that actually happened.

    line   carries spare wind past the bottleneck: saves the turn-down AND the replacement.
    store  sits in Scotland. It saves the turn-down, but England still needs replacement power
           in that half hour. The stored energy is worth the market price once the line clears.
    use    is extra flexible demand in Scotland, on only when wind would be wasted. It saves
           the turn-down only.

    Farms that are paid the most per unit are relieved first. Farms that pay to be switched off
    count as no saving: that income stops, but they hand back a similar sum under their contracts.
    """
    by_ts, market = {h["ts"]: h for h in hh}, market or {}
    line_cap, store_cap, use_cap = line_gw * 500, store_gw * 500, use_gw * 500   # MWh per half hour
    room, level = store_gw * 1000 * store_h, 0.0
    res = {k: dict(mwh=0.0, gbp=0.0) for k in ("line", "store", "use")}
    for ts in range(a, b, HALF_HOUR):
        h = by_ts.get(ts)
        if h and h["down"] > 0:
            left = h["down"]

            def saved(mwh, done):
                """Payments avoided by letting this much more wind run, after `done` already does."""
                if not h["paid_mwh"]:
                    return 0.0
                return (min(done + mwh, h["paid_mwh"]) - min(done, h["paid_mwh"])) * h["paid"] / h["paid_mwh"]

            moved = min(left, line_cap)
            res["line"]["mwh"] += moved
            res["line"]["gbp"] += saved(moved, 0) + moved * h["repl_gbp"] / h["down"]
            left -= moved
            put = min(left, store_cap, room - level)
            level += put
            res["store"]["mwh"] += put
            res["store"]["gbp"] += saved(put, h["down"] - left)
            left -= put
            used = min(left, use_cap)
            res["use"]["mwh"] += used
            res["use"]["gbp"] += saved(used, h["down"] - left)
        elif level > 0:
            out = min(level * efficiency, store_cap)
            level -= out / efficiency
            res["store"]["gbp"] += out * (market.get(ts) or 0)
    total, cost = sum(h["down"] for h in hh), sum(h["paid"] + h["repl_gbp"] for h in hh)
    return {"total_mwh": round(total), "total_gbp": round(cost), **{k: {x: round(y) for x, y in v.items()} for k, v in res.items()}}


def curves(con, start: date, end: date, store_h=4.0, sizes=(0, .5, 1, 1.5, 2, 3, 4, 5, 6)) -> dict:
    a, b = day_start(start), day_start(end + timedelta(days=1))
    hh = half_hours(con, a, b)
    market = {r["ts"]: r["market"] for r in con.execute("SELECT ts, market FROM price_hh WHERE ts>=? AND ts<?", (a, b))}
    out = {k: [] for k in ("line", "store", "use")}
    for s in sizes:
        for key, kw in (("line", dict(line_gw=s)), ("store", dict(store_gw=s, store_h=store_h)), ("use", dict(use_gw=s))):
            out[key].append(whatif(hh, a, b, market=market, **kw)[key])
    base = whatif(hh, a, b)
    return {"sizes": sizes, "curves": out, "total_mwh": base["total_mwh"], "total_gbp": base["total_gbp"], "store_hours": store_h,
            "longest_run_h": longest_run([h["ts"] for h in hh if h["down"] > 0])}


def longest_run(times: list[int], gap=4 * HALF_HOUR) -> float:
    """Hours in the longest spell of turn-down, ignoring pauses of under two hours."""
    best, first, prev = 0, None, None
    for t in times:
        if prev is None or t - prev > gap:
            first = t
        prev = t
        best = max(best, t + HALF_HOUR - first)
    return best / 3600


# ---- now ---------------------------------------------------------------------------------
def scottish_share(con, now: float):
    """Scotland's usual share of GB demand at this time of day, over the last four weeks of data."""
    last = con.execute("SELECT max(ts) t FROM demand_hh").fetchone()["t"]
    if not last:
        return None
    p = period_of(now)[1]
    rows = [r for r in con.execute("SELECT ts, scot_mw, gb_mw FROM demand_hh WHERE ts>?", (last - 28 * 86400,)) if period_of(r["ts"])[1] == p]
    return sum(r["scot_mw"] for r in rows) / sum(r["gb_mw"] for r in rows) if rows else None


def live(con) -> dict | None:
    row = con.execute("SELECT at, json FROM blob WHERE key='live'").fetchone()
    if not row:
        return None
    raw = json.loads(row["json"])
    units = {r["id"]: r for r in con.execute("SELECT * FROM unit")}
    sites, mix = {}, defaultdict(float)
    for x in raw["units"]:
        u = units.get(x["id"])
        if not u:
            continue
        s = sites.setdefault(u["station"], dict(name=u["station"], kind=u["kind"], zone=u["zone"], lat=u["lat"], lon=u["lon"],
                                                capacity=0.0, plan=0.0, now=0.0, down=0.0))
        s["capacity"] += u["capacity"]
        s["plan"] += x["plan"]
        s["now"] += x["now"]
        s["down"] += max(x["plan"] - x["now"], 0)
        mix[u["kind"]] += x["now"]
    for s in sites.values():
        s["capacity"] = BUILT.get(s["name"], s["capacity"])
    ts = raw["at"]
    out = {"at": ts, "age": time.time() - ts, "sites": sorted(sites.values(), key=lambda s: -s["down"]), "mix": {k: round(v) for k, v in mix.items()},
           "generation": round(sum(v for v in mix.values() if v > 0)), "charging": round(-sum(v for v in mix.values() if v < 0)),
           "down": round(sum(s["down"] for s in sites.values() if s["kind"] in WIND)),
           "system_price": raw.get("system_price"), "gb_demand": raw.get("gb_demand")}
    share = scottish_share(con, ts)
    if share and raw.get("gb_demand"):
        out["demand"] = round(raw["gb_demand"]["mw"] * share)
        moyle = raw.get("fuel", {}).get("INTIRL")
        out["ireland"] = -round(moyle) if moyle is not None else 0
        out["south"] = out["generation"] - out["charging"] - out["demand"] - out["ireland"]
    limits = {}
    for r in con.execute("SELECT boundary, limit_mw, flow_mw FROM flow_hh WHERE ts=?", (int(ts // HALF_HOUR) * HALF_HOUR,)):
        limits[r["boundary"]] = dict(limit=r["limit_mw"] if r["limit_mw"] < NO_LIMIT else None, flow=r["flow_mw"])
    out["boundaries"] = limits
    return out
