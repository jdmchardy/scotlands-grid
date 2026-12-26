"""Fetch, reshape, store. Each source is independent: one failing never blocks the rest."""
import json
import logging
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone

from . import units as U
from .config import HISTORY_DAYS, REVISE_DAYS
from .db import upsert, writing
from .sources import Elexon, Http, Neso, SourceError
from .timeutil import days, day_start, parse_local, parse_utc, period_of, today, ts_of

log = logging.getLogger("gridscot")

# NESO's names for the limits that matter to Scotland, north to south.
SCOTTISH_BOUNDARIES = ("SSEN-S", "SSE-SP", "SCOTEX", "SSHARN")


def num(v):
    try:
        return float(str(v).replace(",", ""))
    except (TypeError, ValueError):
        return None


def boundary_key(raw: str) -> str:
    """NESO spells its boundary names several ways (SSE-SP2, SSE_SP2, SSE-SP; SSHARN3, SSHARN)."""
    k = (raw or "").strip().upper().replace("_", "-").replace(" ", "")
    return next((b for b in ("SSE-SP", "SSHARN") if k.startswith(b)), k)


class Ingest:
    def __init__(self, con, http=None):
        self.con = con
        http = http or Http()
        self.elexon, self.neso = Elexon(http), Neso(http)
        self.fuels: dict[str, str] = {}
        self.scottish: set[str] = set()
        self.status: dict[str, dict] = {}

    # ---- bookkeeping -----------------------------------------------------------------
    def note(self, source, error=None):
        s = self.status.setdefault(source, {})
        s["at"], s["error"] = time.time(), error
        if error:
            log.warning("%s: %s", source, error)

    def done(self, source, day, rows):
        upsert(self.con, "fetched", [(source, str(day), time.time(), rows)])

    def missing(self, source, wanted: list[date]) -> list[date]:
        got = {r["day"]: r["at"] for r in self.con.execute("SELECT day, at FROM fetched WHERE source=?", (source,))}
        out = []
        for d in wanted:
            at = got.get(str(d))
            settled = day_start(d) + REVISE_DAYS * 86400
            if at is None or (at < settled and time.time() - at > 12 * 3600):
                out.append(d)
        return out

    # ---- reference -------------------------------------------------------------------
    def load_units(self):
        cached = self.con.execute("SELECT at, json FROM blob WHERE key='bmunits'").fetchone()
        rows = None
        if not cached or time.time() - cached["at"] > 86400:
            try:
                rows = self.elexon.units()
                self.note("units")
            except SourceError as e:
                self.note("units", str(e))
                if not cached:
                    raise
        if rows:
            with writing(self.con):
                upsert(self.con, "blob", [("bmunits", time.time(), json.dumps(rows))])
        else:
            rows = json.loads(cached["json"])
        scot, self.fuels = U.classify(rows)
        self.scottish = {u[0] for u in scot}
        with writing(self.con):
            self.con.execute("DELETE FROM unit")
            upsert(self.con, "unit", scot)

    # ---- balancing actions: who was turned down, who was turned up, and the money ------
    def balancing_day(self, d: date) -> int:
        scot = defaultdict(lambda: [0.0] * 4)
        rest = defaultdict(lambda: [0.0] * 4)
        for i, (side, what) in enumerate([("bid", "volumes"), ("bid", "cashflows"), ("offer", "volumes"), ("offer", "cashflows")]):
            for r in self.elexon.accepted(what, side, d):
                uid = r.get("bmUnit")
                if not uid:
                    continue
                if what == "volumes":
                    # "Tagged" is the full accepted volume; the other variants are parts of it.
                    if r.get("dataType") != "Tagged":
                        continue
                    v = num(r.get("totalVolumeAccepted"))
                else:
                    v = num(r.get("totalCashflow"))
                if not v:
                    continue
                ts = ts_of(date.fromisoformat(r["settlementDate"][:10]), int(r["settlementPeriod"]))
                if uid in self.scottish:
                    scot[ts, uid][i] += v
                else:
                    rest[ts, self.fuels.get(uid, "UNKNOWN")][i] += v
        a, b = day_start(d), day_start(d + timedelta(days=1))
        with writing(self.con):
            for t in ("bm_hh", "rest_hh"):
                self.con.execute(f"DELETE FROM {t} WHERE ts>=? AND ts<?", (a, b))
            upsert(self.con, "bm_hh", [(*k, *v) for k, v in scot.items()])
            upsert(self.con, "rest_hh", [(*k, *v) for k, v in rest.items()])
            if scot or rest:
                self.done("balancing", d, len(scot) + len(rest))
        return len(scot)

    # ---- metered output, published about a week behind -------------------------------
    def metered_day(self, d: date) -> int:
        info = {r["id"]: (r["kind"], r["zone"]) for r in self.con.execute("SELECT id, kind, zone FROM unit")}
        by_kind, by_unit = defaultdict(float), defaultdict(float)
        rows = self.elexon.metered_day(d, sorted(info))
        for r in rows:
            uid, q = r.get("bmUnit"), num(r.get("quantity"))
            if uid not in info or q is None:
                continue
            ts = ts_of(date.fromisoformat(r["settlementDate"][:10]), int(r["settlementPeriod"]))
            by_kind[ts, *info[uid]] += q
            by_unit[uid] += q
        with writing(self.con):
            upsert(self.con, "gen_hh", [(*k, v) for k, v in by_kind.items()])
            upsert(self.con, "gen_day", [(str(d), u, v) for u, v in by_unit.items()])
            if by_unit:
                self.done("metered", d, len(rows))
        return len(by_unit)

    def prices_day(self, d: date):
        market, system = {}, {}
        for r in self.elexon.system_prices(d):
            system[ts_of(d, int(r["settlementPeriod"]))] = num(r.get("systemSellPrice"))
        iso = lambda t: datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%MZ")
        for r in self.elexon.market_index(iso(day_start(d)), iso(day_start(d + timedelta(days=1)) - 1800)):
            if num(r.get("volume")):
                market[ts_of(date.fromisoformat(r["settlementDate"][:10]), int(r["settlementPeriod"]))] = num(r.get("price"))
        with writing(self.con):
            upsert(self.con, "price_hh", [(t, market.get(t), system.get(t)) for t in market.keys() | system.keys()])
            if market:
                self.done("prices", d, len(market))

    # ---- NESO ------------------------------------------------------------------------
    def demand(self, start: date):
        """Scottish demand is Great Britain less England and Wales. Both are demand met by
        the transmission system: local wind and solar have already been taken off."""
        res = self.neso.resources("historic-demand-data")
        wanted = [r for r in res if any(str(y) in r["name"] for y in range(start.year, today().year + 1))]
        wanted += self.neso.resources("daily-demand-update")
        out = {}
        for r in wanted:
            for x in self.neso.table(r):
                if (x.get("FORECAST_ACTUAL_INDICATOR") or "A").strip().upper() != "A":
                    continue
                try:
                    d = _any_date(x["SETTLEMENT_DATE"])
                except (KeyError, ValueError):
                    continue
                nd, ew = num(x.get("ND")), num(x.get("ENGLAND_WALES_DEMAND"))
                if d < start or not nd or not ew:
                    continue
                ts = ts_of(d, int(x["SETTLEMENT_PERIOD"]))
                out[ts] = (ts, nd, nd - ew, num(x.get("SCOTTISH_TRANSFER")), num(x.get("MOYLE_FLOW")),
                           num(x.get("EMBEDDED_WIND_GENERATION")))
        with writing(self.con):
            upsert(self.con, "demand_hh", list(out.values()))
            self.done("demand", today(), len(out))

    def flows(self, start: date):
        out = {}
        for r in self.neso.resources("day-ahead-constraint-flows-and-limits"):
            for x in self.neso.table(r):
                name = x.get("CONSTRAINT GROUP") or x.get("CONSTRAINT_GROUP")
                when = next((v for k, v in x.items() if k.startswith("DATE") and v), None)
                limit = next((num(v) for k, v in x.items() if k.startswith("LIMIT")), None)
                flow = next((num(v) for k, v in x.items() if k.startswith("FLOW")), None)
                if not name or not when or limit is None or flow is None:
                    continue
                key = boundary_key(name)
                if key not in SCOTTISH_BOUNDARIES:
                    continue
                ts = parse_local(when)
                if ts >= day_start(start):
                    out[ts, key] = (ts, key, limit, flow)
        with writing(self.con):
            upsert(self.con, "flow_hh", list(out.values()))
            self.done("flows", today(), len(out))

    def official_costs(self, start: date):
        """What NESO says thermal constraints cost, by boundary (weekly file) and in total."""
        out = {}
        for r in since(self.neso.resources("thermal-constraint-costs"), start):
            for x in self.neso.table(r):
                try:
                    d = _any_date(next(v for k, v in x.items() if "DATE" in k and v))
                except (StopIteration, ValueError):
                    continue
                if d < start:
                    continue
                name = next((v for k, v in x.items() if ("BOUNDARY" in k or "CONSTRAINT" in k) and "COST" not in k and num(v) is None and v), None)
                cost = next((num(v) for k, v in x.items() if "COST" in k), None)
                vol = next((num(v) for k, v in x.items() if "VOLUME" in k or "MWH" in k), None)
                if name and cost is not None:
                    key = (str(d), boundary_key(name))
                    old = out.get(key, (*key, 0.0, 0.0))
                    out[key] = (*key, old[2] + cost, old[3] + (vol or 0))
        for r in since(self.neso.resources("constraint-breakdown"), start):
            for x in self.neso.table(r):
                try:
                    d = _any_date(next(v for k, v in x.items() if k.startswith("DATE") and v))
                except (StopIteration, ValueError):
                    continue
                cost = next((num(v) for k, v in x.items() if k.startswith("THERMAL") and "COST" in k), None)
                vol = next((num(v) for k, v in x.items() if k.startswith("THERMAL") and "VOL" in k), None)
                if d >= start and cost is not None:
                    out[str(d), "GB-ALL"] = (str(d), "GB-ALL", cost, abs(vol or 0))
        with writing(self.con):
            upsert(self.con, "neso_cost", list(out.values()))
            self.done("official_costs", today(), len(out))

    # ---- live ------------------------------------------------------------------------
    def live(self) -> dict:
        now = time.time()
        d, p = period_of(now)
        info = {r["id"]: dict(r) for r in self.con.execute("SELECT * FROM unit")}
        plan, held = {}, {}
        for r in self.elexon.notifications(d, p):
            if r.get("bmUnit") in info:
                v = level_at(r, now)
                if v is not None:
                    plan[r["bmUnit"]] = v
        latest = {}
        for r in self.elexon.acceptances(d, p):
            u = r.get("bmUnit")
            v = level_at(r, now) if u in info else None
            if v is not None and int(r["acceptanceNumber"]) >= latest.get(u, -1):
                latest[u], held[u] = int(r["acceptanceNumber"]), v
        out = {"at": now, "units": [{"id": u, "plan": round(v, 1), "now": round(held.get(u, v), 1)} for u, v in plan.items()]}

        gb = [r for r in self.elexon.demand(d - timedelta(days=1), d) if r.get("initialDemandOutturn")]
        if gb:
            last = max(gb, key=lambda r: r["startTime"])
            out["gb_demand"] = {"mw": last["initialDemandOutturn"], "ts": parse_utc(last["startTime"])}
        fuel = self.elexon.fuel_now()
        if fuel:
            newest = max(r["startTime"] + str(r.get("publishTime")) for r in fuel)
            out["fuel"] = {r["fuelType"]: r["generation"] for r in fuel if r["startTime"] + str(r.get("publishTime")) == newest}
        for back in (0, 1):
            prices = [r for r in self.elexon.system_prices(d - timedelta(days=back)) if r.get("systemSellPrice") is not None]
            if prices:
                last = max(prices, key=lambda r: r["settlementPeriod"])
                out["system_price"] = {"gbp": last["systemSellPrice"], "ts": ts_of(d - timedelta(days=back), last["settlementPeriod"])}
                break
        with writing(self.con):
            upsert(self.con, "blob", [("live", now, json.dumps(out))])
        return out

    # ---- orchestration ---------------------------------------------------------------
    def attempt(self, source, fn, *args):
        try:
            fn(*args)
            self.note(source)
            return True
        except Exception as e:  # noqa: BLE001 - reported in /api/status, never fatal
            self.note(source, f"{type(e).__name__}: {e}")
            return False

    def refresh_neso(self, start):
        for source, fn in (("demand", self.demand), ("flows", self.flows), ("official_costs", self.official_costs)):
            row = self.con.execute("SELECT max(at) a FROM fetched WHERE source=?", (source,)).fetchone()
            first = self.con.execute("SELECT 1 FROM blob WHERE key=? AND json=?", (f"start:{source}", str(start))).fetchone()
            if not first or not row["a"] or time.time() - row["a"] > 6 * 3600:
                if self.attempt(source, fn, start):
                    with writing(self.con):
                        upsert(self.con, "blob", [(f"start:{source}", time.time(), str(start))])

    def backfill(self, history_days=HISTORY_DAYS, stop=lambda: False, progress=None):
        """Newest first, so the recent past is usable within a minute or two. Four days at a
        time: quick, without leaning on a free public service."""
        end = today() - timedelta(days=1)
        start = end - timedelta(days=history_days - 1)
        wanted = list(days(start, end))[::-1]
        jobs = [("balancing", self.balancing_day), ("prices", self.prices_day), ("metered", self.metered_day)]
        todo = {s: set(self.missing(s, wanted)) for s, _ in jobs}
        failures, finished = [0], [0]

        def one(d):
            for source, fn in jobs:
                if stop() or failures[0] > 8:
                    return
                if d in todo[source]:
                    failures[0] = 0 if self.attempt(source, fn, d) else failures[0] + 1
            finished[0] += 1
            if progress:
                progress(finished[0], len(wanted), d)

        with ThreadPoolExecutor(5) as pool:
            neso = pool.submit(self.refresh_neso, start)   # large files: let them load alongside
            list(pool.map(one, wanted))
            neso.result()


def since(resources: list[dict], start: date) -> list[dict]:
    """Yearly files are named '... 24-25' or '... 2024-2025'. Skip those that end too early."""
    def ends(name):
        tail = name.strip()[-2:]
        return 2000 + int(tail) if tail.isdigit() else 9999
    return [r for r in resources if ends(r["name"]) >= start.year]


def level_at(r: dict, now: float):
    """A notification is a line between two times; read it at this moment."""
    a, b = parse_utc(r["timeFrom"]), parse_utc(r["timeTo"])
    if not a <= now <= b:
        return None
    lo, hi = float(r["levelFrom"]), float(r["levelTo"])
    return lo if b == a else lo + (hi - lo) * (now - a) / (b - a)


def _any_date(s: str) -> date:
    s = s.strip()[:11]
    for fmt in ("%Y-%m-%d", "%d-%b-%Y", "%d/%m/%Y", "%d-%b-%y", "%Y%m%d"):
        try:
            return datetime.strptime(s.strip("T "), fmt).date()
        except ValueError:
            pass
    raise ValueError(s)
