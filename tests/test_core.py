from datetime import date

import pytest

from gridscot import analysis, db, units
from gridscot.ingest import Ingest, boundary_key, level_at
from gridscot.timeutil import day_start, period_of, periods_in, ts_of

D = date(2026, 1, 15)
T0 = day_start(D)


@pytest.fixture
def con():
    c = db.connect(":memory:")
    db.upsert(c, "unit", [
        ("T_N-1", "N1", "N1", "P", "wind_offshore", "N", 500, "North farm", 58, -3),
        ("T_S-1", "S1", "S1", "P", "wind_onshore", "S", 300, "South farm", 55, -4)])
    return c


def test_clock_changes():
    assert periods_in(date(2026, 3, 29)) == 46 and periods_in(date(2026, 10, 25)) == 50
    assert period_of(ts_of(date(2026, 10, 25), 50)) == (date(2026, 10, 25), 50)


def test_notification_is_read_at_the_moment():
    r = dict(timeFrom="2026-01-15T10:00:00Z", timeTo="2026-01-15T10:30:00Z", levelFrom=100, levelTo=200)
    t = 1768471200  # 10:00 UTC
    assert level_at(r, t + 900) == 150
    assert level_at(r, t + 3600) is None


def test_cost_matches_a_hand_worked_half_hour(con):
    # 100 MWh turned down for £5,000. 400 MWh turned up elsewhere for £48,000, so £120/MWh.
    db.upsert(con, "bm_hh", [(T0, "T_N-1", -80, 3000, 0, 0), (T0, "T_S-1", -20, 2000, 0, 0)])
    db.upsert(con, "rest_hh", [(T0, "CCGT", 0, 0, 400, 48000)])
    h, = analysis.half_hours(con, T0, T0 + 1800)
    assert (h["N"], h["S"], h["down_gbp"], h["repl_gbp"]) == (80, 20, 5000, 12000)


def test_replacement_never_exceeds_what_was_bought(con):
    db.upsert(con, "bm_hh", [(T0, "T_N-1", -100, 5000, 0, 0)])
    db.upsert(con, "rest_hh", [(T0, "CCGT", 0, 0, 30, 3600)])
    h, = analysis.half_hours(con, T0, T0 + 1800)
    assert h["repl"] == 30 and h["repl_gbp"] == 3600


def test_a_line_saves_both_costs_but_storage_only_the_turn_down():
    hh = [dict(ts=T0, down=100.0, down_gbp=5000.0, paid=5000.0, paid_mwh=100.0, repl_gbp=12000.0)]
    kw = dict(a=T0, b=T0 + 7200, market={T0 + 1800: 50.0, T0 + 3600: 50.0})
    assert analysis.whatif(hh, line_gw=.1, **kw)["line"] == {"mwh": 50, "gbp": 8500}
    # 50 MWh stored saves £2,500; 42.5 MWh comes back at £50.
    assert analysis.whatif(hh, store_gw=.1, store_h=4, **kw)["store"] == {"mwh": 50, "gbp": 4625}
    assert analysis.whatif(hh, use_gw=.1, **kw)["use"] == {"mwh": 50, "gbp": 2500}


def test_a_farm_that_pays_to_stop_is_kept_apart(con):
    db.upsert(con, "bm_hh", [(T0, "T_N-1", -60, -3000, 0, 0), (T0, "T_S-1", -40, 2000, 0, 0)])
    h, = analysis.half_hours(con, T0, T0 + 1800)
    assert (h["down_gbp"], h["paid"], h["paid_mwh"]) == (-1000, 2000, 40)
    # 50 MWh of new demand frees the 40 MWh that cost money first; the other 10 save nothing.
    assert analysis.whatif([h], T0, T0 + 1800, use_gw=.1)["use"] == {"mwh": 50, "gbp": 2000}


def test_a_full_store_takes_no_more():
    hh = [dict(ts=T0 + i * 1800, down=100.0, down_gbp=0.0, paid=0.0, paid_mwh=0.0, repl_gbp=0.0) for i in range(10)]
    assert analysis.whatif(hh, T0, T0 + 18000, store_gw=.1, store_h=1)["store"]["mwh"] == 100


def test_longest_run_bridges_short_pauses():
    assert analysis.longest_run([0, 1800, 7200, 36000]) == 2.5


def test_transmission_units_are_placed_by_loss_factor():
    rows = [dict(elexonBmUnit="E_A-1", fuelType="WIND", gspGroupId="_P", transmissionLossFactor="-0.03", generationCapacity="10"),
            dict(elexonBmUnit="E_B-1", fuelType="WIND", gspGroupId="_N", transmissionLossFactor="-0.01", generationCapacity="10"),
            dict(elexonBmUnit="T_NEW-1", fuelType="WIND", gspGroupId=None, transmissionLossFactor="-0.03", generationCapacity="90"),
            dict(elexonBmUnit="T_ENG-1", fuelType="WIND", gspGroupId=None, transmissionLossFactor="0.02", generationCapacity="90"),
            dict(elexonBmUnit="T_SGRWO-1", fuelType="WIND", gspGroupId=None, transmissionLossFactor="0.9", generationCapacity="358")]
    got = {r[0]: (r[4], r[5], r[7]) for r in units.classify(rows)[0]}
    assert got["T_NEW-1"][1] == "N" and "T_ENG-1" not in got
    assert got["T_SGRWO-1"] == ("wind_offshore", "N", "Seagreen")


class FakeElexon:
    def accepted(self, what, side, d):
        base = dict(settlementDate=str(D), settlementPeriod=1)
        if side == "offer":
            return [dict(base, bmUnit="T_GAS-1", dataType="Tagged", totalVolumeAccepted=400)] if what == "volumes" else [dict(base, bmUnit="T_GAS-1", totalCashflow=48000)]
        if what == "volumes":
            return [dict(base, bmUnit="T_N-1", dataType="Original", totalVolumeAccepted=-1), dict(base, bmUnit="T_N-1", dataType="Tagged", totalVolumeAccepted=-100)]
        return [dict(base, bmUnit="T_N-1", totalCashflow=5000)]


def test_a_day_is_stored_once_however_often_it_is_fetched(con):
    ing = Ingest(con, http=object())
    ing.elexon, ing.scottish, ing.fuels = FakeElexon(), {"T_N-1", "T_S-1"}, {"T_GAS-1": "CCGT"}
    ing.balancing_day(D), ing.balancing_day(D)
    p = analysis.period(con, D, D)
    assert (p["totals"]["down"], p["totals"]["down_gbp"], p["totals"]["repl_gbp"]) == (100, 5000, 12000)
    assert p["farms"][0]["name"] == "North farm" and p["down_north"] == 100


def test_boundary_spellings_agree():
    assert {boundary_key(x) for x in ("SSE-SP2", "SSE_SP2", "SSE-SP")} == {"SSE-SP"}
    assert boundary_key("SSHARN3") == "SSHARN" and boundary_key("SSEN_S") == "SSEN-S"


def test_check_only_compares_days_both_sides_have(con):
    db.upsert(con, "bm_hh", [(T0, "T_N-1", -100, 5000, 0, 0), (T0 + 86400, "T_N-1", -100, 5000, 0, 0)])
    db.upsert(con, "neso_cost", [(str(D), "GB-ALL", 4000, 0), (str(D), "ESTEX", 999, 0)])
    db.upsert(con, "fetched", [("balancing", str(D), 0, 1), ("balancing", "2026-01-16", 0, 1)])
    hh = analysis.half_hours(con, T0, T0 + 2 * 86400)
    assert analysis.check(con, hh, D, date(2026, 1, 16)) == {"days": 1, "to": str(D), "ours": 5000, "neso": 4000}


def test_placeholder_limit_is_not_averaged(con):
    db.upsert(con, "flow_hh", [(T0, "SCOTEX", 4000, 5000), (T0 + 1800, "SCOTEX", 10000, 5000)])
    b, = analysis.bottlenecks(con, T0, T0 + 3600, D, D)
    assert (b["limit"], b["over_share"], b["over_mwh"]) == (4000, .5, 500)


def test_every_station_is_inside_scotland_or_its_waters():
    for s in units.stations():
        if s["lat"]:
            assert 54.6 < s["lat"] < 61 and -7.7 < s["lon"] < -1, s["name"]


def test_cost_is_shared_layer_by_layer():
    # 1 GW over at one limit, 3 GW over at another: a third is shared, two thirds is the second's.
    x = analysis.shares({"SCOTEX": 1000, "SSE-SP": 3000})
    assert x["SCOTEX"] == pytest.approx(1 / 6) and x["SSE-SP"] == pytest.approx(5 / 6)
    assert analysis.shares({}) == {}


def test_farms_only_count_at_limits_they_sit_behind():
    at = lambda zone, lat, lon: analysis.behind(dict(zone=zone, lat=lat, lon=lon))
    assert at("N", 58.2, -2.7) == ("SSEN-S", "SSE-SP", "SCOTEX", "SSHARN")   # Moray Firth
    assert at("N", 56.6, -1.8) == ("SSE-SP", "SCOTEX", "SSHARN")             # off Angus
    assert at("S", 55.7, -4.3) == ("SCOTEX", "SSHARN")                       # south of Glasgow


def test_bottleneck_costs_add_up_to_the_total(con):
    db.upsert(con, "bm_hh", [(T0, "T_N-1", -80, 3000, 0, 0), (T0, "T_S-1", -20, 2000, 0, 0), (T0 + 1800, "T_S-1", -10, 1000, 0, 0)])
    db.upsert(con, "rest_hh", [(T0, "CCGT", 0, 0, 400, 48000)])
    db.upsert(con, "flow_hh", [(T0, "SSE-SP", 3000, 4000), (T0, "SCOTEX", 6000, 7000), (T0, "SSHARN", 10000, 99999)])
    hh = analysis.half_hours(con, T0, T0 + 3600)
    r = analysis.costs_by_limit(con, T0, T0 + 3600, hh)
    # £17,000 in the first half hour. North's 80% splits evenly between two limits, south's 20% is the border's.
    assert r["limits"]["SSE-SP"]["cost"] == 6800 and r["limits"]["SCOTEX"]["cost"] == 10200
    assert r["other"] == 1000   # nothing was full in the second
    assert sum(x["cost"] for x in r["limits"].values()) + r["other"] == sum(h["down_gbp"] + h["repl_gbp"] for h in hh)


def test_fixing_one_full_line_moves_the_queue_to_the_next():
    jam = [dict(gross=100.0, over={"SSE-SP": 1000, "SCOTEX": 1000})]
    assert analysis.saving(jam, {"SCOTEX": 9999}) == 0
    assert analysis.saving(jam, {"SCOTEX": 9999, "SSE-SP": 500}) == 50
    assert analysis.saving(jam, {"SCOTEX": 9999, "SSE-SP": 9999}) == 100


def test_unit_price_parts_add_up():
    import json
    from gridscot.config import REFERENCE
    for r in json.loads((REFERENCE / "unit_price.json").read_text())["regions"]:
        assert sum(r["parts"].values()) == pytest.approx(r["rate"], abs=.03)


def test_a_scottish_price_falls_only_when_the_way_south_is_full(con):
    ts = [T0 + 1800 * i for i in range(4)]
    db.upsert(con, "demand_hh", [(t, 30000, 2000, 3000, -200, 0) for t in ts])
    db.upsert(con, "price_hh", [(t, 100, 100) for t in ts])
    border, england = (4000, 5000), (6000, 7000)        # limit, flow wanted
    db.upsert(con, "flow_hh", [(ts[0], "SCOTEX", *border), (ts[1], "SCOTEX", 6000, 5000), (ts[1], "SSHARN", *england),
                               (ts[2], "SCOTEX", 6000, 5000), (ts[3], "SCOTEX", 9999, 12000)])
    o = analysis.own_price(con, T0, T0 + 7200)
    assert o["gb"] == 100
    assert o["careful"] == {"price": 85.0, "share": .25}      # one half hour in four at £40
    assert o["full"] == {"price": 50.0, "share": .5}          # two in four at nothing
    assert o["in_2030"]["full"]["share"] == 0                 # 1 GW over fits once the 2030 lines are in


def test_a_price_already_below_the_floor_is_left_alone(con):
    db.upsert(con, "demand_hh", [(T0, 30000, 2000, 3000, -200, 0)])
    db.upsert(con, "price_hh", [(T0, -20, 0)])
    db.upsert(con, "flow_hh", [(T0, "SCOTEX", 4000, 5000)])
    assert analysis.own_price(con, T0, T0 + 1800)["full"]["price"] == -20


def test_sales_are_valued_at_the_price_of_the_half_hour(con):
    db.upsert(con, "demand_hh", [(T0, 30000, 2000, 3000, -200, 0), (T0 + 1800, 30000, 2000, -1000, 100, 0)])
    db.upsert(con, "price_hh", [(T0, 100, 0), (T0 + 1800, 50, 0)])
    db.upsert(con, "gen_hh", [(T0, "wind_onshore", "N", 1000)])
    s = analysis.sales(con, T0, T0 + 3600)
    assert (s["south"], s["south_mwh"], s["ireland"], s["used"]) == (150000, 1500, 10000, 150000)   # power coming in is not a sale
    c = analysis.OWNERSHIP["wind_cost"]
    assert s["wind_left"] == round(100000 - 1000 * c["wind_onshore"] * c["raise"])


def test_new_answers_cope_with_no_data(con):
    assert analysis.own_price(con, T0, T0 + 1800) is None and analysis.sales(con, T0, T0 + 1800) is None


def test_farm_sizes_are_what_was_built(con):
    db.upsert(con, "unit", [("T_SG-1", "SG1", "SG1", "P", "wind_offshore", "N", 1773, "Seagreen", 56.6, -1.8)])
    size = {f["name"]: f["capacity"] for f in analysis.farms(con, D, D)}
    assert size["Seagreen"] == 1075 and size["North farm"] == 500


def test_new_wind_farms_fill_the_lines_until_they_are_widened(con, monkeypatch):
    db.upsert(con, "unit", [("T_N-2", "N2", "N2", "P", "wind_onshore", "N", 1000, "North hill", 58, -4), ("T_S-2", "S2", "S2", "P", "wind_offshore", "S", 1000, "South sea", 56, -2)])
    ts = [T0 + 1800 * i for i in range(48 * 365)]
    db.upsert(con, "gen_day", [(str(D), u, 5000) for u in ("T_N-1", "T_S-1", "T_N-2", "T_S-2")])
    # Every farm at half power all year. The border starts exactly full.
    db.upsert(con, "gen_hh", [(t, k, z, mwh) for t in ts for k, z, mwh in (("wind_offshore", "N", 125), ("wind_onshore", "S", 75), ("wind_onshore", "N", 250), ("wind_offshore", "S", 250))])
    db.upsert(con, "flow_hh", [(t, k, *((5000, 5000) if k == "SCOTEX" else (9000, 1000))) for t in ts for k in analysis.LIMITS])   # limit, flow wanted
    farm = lambda stage, year, path, mw: dict(name=stage, stage=stage, kind="offshore", mw=mw, joins=[[year, path, mw]])
    monkeypatch.setitem(analysis.PIPELINE, "wind", [farm("construction", 2027, 4, 8000), farm("planning", 2027, 0, 1000)])
    o = analysis.outlook(con, T0, T0 + 1800 * len(ts), D, date(2027, 1, 14))
    y = {k: {x["year"]: x for x in v} for k, v in o["years"].items()}
    assert o["check"] == 0 and o["held"] == 0 and o["ran"] == pytest.approx(1400 * 8760 / 1e6, abs=.1)
    # 8 GW at half power is 4 GW more. The border gains 2.91 GW by 2027 (9,610 less 6,700) and far more by 2030.
    assert y["building"][2027]["new"] == pytest.approx(4000 * 8760 / 1e6, abs=.1)
    assert y["building"][2027]["held"] == pytest.approx(1090 * 8760 / 1e6, abs=.1) and y["building"][2027]["full"] == 1
    assert y["building"][2030]["held"] == 0
    # A farm that plugs in in England adds power but takes no room here.
    assert y["all"][2027]["held"] == y["building"][2027]["held"] and y["all"][2027]["gw"] == 9
    assert analysis.outlook(con, T0, T0 + 1800 * 48, D, D) is None   # a day is too short


def test_planned_wind_farms_add_up():
    for w in analysis.PIPELINE["wind"]:
        assert sum(mw for *_, mw in w["joins"]) == pytest.approx(w["mw"], abs=.3), w["name"]
        assert w["stage"] in ("construction", "consented", "planning") and all(0 <= path <= 4 and year > 2025 for year, path, _ in w["joins"])


def test_planning_times_match_the_scoping_list():
    import csv
    import statistics
    from datetime import date
    P = analysis.PAGE_FACTS["planning"]
    rows = list(csv.DictReader(open(analysis.REFERENCE / "scoping.csv")))
    assert all(r["scoping"] < r["submitted"] < (r["granted"] or "9") for r in rows)
    took = [(date.fromisoformat(r["granted"]) - date.fromisoformat(r["scoping"])).days / 365.25 for r in rows if r["granted"]]
    assert P["times"]["scoped"]["n"] == len(took) and P["times"]["scoped"]["years"] == round(statistics.median(took), 1)
    for k in P["times"]["kinds"]:
        assert k["years"].keys() == k["n"].keys() and min(k["n"].values()) > 5
    plain = P["decided"]["days"]["plain"]
    assert abs(plain["all"] - sum(plain[k] or 0 for k in ("check", "consult", "decide"))) < 20   # days published for each stage


def project_file(name):
    import csv
    return list(csv.DictReader(open(analysis.REFERENCE.parent.parent / "web/projects" / name, encoding="utf-8-sig")))


def test_project_list_links_to_the_rest():
    rows = {r["id"]: r for r in project_file("repd_scotland.csv")}
    assert len(rows) == len(project_file("repd_scotland.csv"))
    stations = {r["name"] for r in project_file("../../gridscot/reference/stations.csv")}
    paired = [r["station"] for r in rows.values() if r["station"]]
    assert set(paired) <= stations and len(set(paired)) == len(paired) > 100
    joins = analysis.PAGE_FACTS["projects"]["joins"]
    assert len(joins) == len(analysis.PIPELINE["wind"])            # no two forecast wind farms share a project
    for w in analysis.PIPELINE["wind"]:
        r, (first, last, most, least, _) = rows[w["id"]], joins[w["id"]]
        assert (r["type"], r["phase"], round(float(r["mw"]), 1)) == (w["kind"], w["stage"], w["mw"])
        assert first <= last and 0 <= least <= most <= len(analysis.LIMITS)


def test_every_turbine_layout_is_there():
    from collections import Counter
    layouts, held = project_file("layouts.csv"), Counter(r["layout"] for r in project_file("turbines.csv"))
    assert [int(r["id"]) for r in layouts] == list(range(len(layouts)))      # the page finds a layout by its place in the list
    assert all(held[r["id"]] == int(r["turbines"]) for r in layouts)
    assert all(int(i.strip("~")) < len(layouts) for r in project_file("repd_scotland.csv") for i in r["layouts"].split("|") if i)


def test_hill_shading_list_matches_the_files():
    import json
    web = analysis.REFERENCE.parent.parent / "web/projects"
    assert json.loads((web / "relief.json").read_text()) == sorted(p.stem for p in (web / "relief").glob("*.webp"))


def test_grid_references_convert_to_the_right_place():
    from gridscot.projects import lat_lon
    lat, lon = lat_lon(651409.903, 313177.270)      # Ordnance Survey's worked example, Caister water tower
    assert abs(lat - 52.65798) < 5e-5 and abs(lon - 1.71605) < 5e-5
