"""Keeps the slower data current, with nobody stepping in.

Half-hourly data is gridscot/ingest.py's job. This looks after what changes every few days or months:
the planning database, NESO's connection register, the consents register, NatureScot's sites and
Ofgem's price cap. Each has a check that runs on its own timetable. A check looks for something new,
rebuilds the files that depend on it, and tests them. The old files are replaced only if every test
passes, so a broken or rearranged download leaves the site as it was, and the error is shown under
Sources. One source failing never stops the others.

What each file was made from is kept in reference/editions.json, beside the data. When each source was
last checked is kept in the database.
"""
import csv
import html
import io
import json
import logging
import os
import re
import time
from datetime import date, datetime
from pathlib import Path

from . import analysis, pipeline, planning, projects, sites, unit_price
from .config import NESO, REFERENCE, WEB
from .db import upsert, writing
from .sources import Http
from .timeutil import today

log = logging.getLogger("gridscot")

GOV = "https://www.gov.uk/api/content"
DATABASE = "/government/publications/renewable-energy-planning-database-quarterly-extract"
FILES_FROM = "https://assets.publishing.service.gov.uk/"
CONSENTS = "https://energyconsents.scot/ApplicationDetails.aspx"
OFGEM = "https://www.ofgem.gov.uk"
CAP_PAGE = OFGEM + "/energy-regulation/domestic-and-non-domestic/energy-pricing-rules/energy-price-cap/energy-price-cap-default-tariff-levels"
SITES = "https://ogc.nature.scot/geoserver/renewables/ows?service=WFS&version=2.0.0&request=GetFeature&typeNames=renewables:windfarm&outputFormat=application/json&srsName=EPSG:4326"
LIST, SITE_LIST, SITE_SHAPES = (WEB / "projects" / n for n in ("repd_scotland.csv", "naturescot_windfarms.csv", "naturescot_footprints.json"))
HOUR = 3600


class Unsound(ValueError):
    """The new data failed a test, so the old data stays."""


def need(ok, why: str) -> None:
    if not ok:
        raise Unsound(why)


# ---- files ---------------------------------------------------------------------------
def table(path: Path) -> list[dict]:
    with open(path, encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def as_csv(rows: list[dict]) -> str:
    out = io.StringIO()
    w = csv.DictWriter(out, list(rows[0]), lineterminator="\r\n")
    w.writeheader()
    w.writerows(rows)
    return out.getvalue()


def reference(name: str) -> dict:
    return json.loads((REFERENCE / f"{name}.json").read_text(encoding="utf-8"))


def as_json(data, indent=1) -> str:
    return json.dumps(data, ensure_ascii=False, indent=indent) + "\n"


def areas() -> list:
    return [f for f in json.loads((WEB / "projects/base.json").read_text(encoding="utf-8")) if f["properties"].get("n")]


def swap(files: dict[Path, str]) -> bool:
    """Puts new files in place of old ones, all or none, and has the site read them. False if nothing differs."""
    old = {p: p.read_bytes() for p in files}
    new = {p: t.encode() for p, t in files.items() if t.encode() != old[p]}
    if not new:
        return False

    def put(contents):
        for p, b in contents.items():
            beside = p.with_name(p.name + ".new")
            beside.write_bytes(b)
            os.replace(beside, p)
        analysis.load()
    try:
        put(new)
        agree()
    except Exception:
        put({p: old[p] for p in new})
        raise
    return True


def agree() -> None:
    """The wind farms in the forecast are projects on the map, with the same size and stage."""
    rows = {r["id"]: r for r in table(LIST)}
    for w in analysis.PIPELINE["wind"]:
        r = rows.get(w["id"])
        need(r and (r["type"], r["phase"], round(float(r["mw"]), 1)) == (w["kind"], w["stage"], w["mw"]), f"{w['name']} differs between the forecast and the project list")
        need(abs(sum(mw for *_, mw in w["joins"]) - w["mw"]) < .5, f"The connections of {w['name']} do not add up to its size")


def share(new: float, old: float, low: float, high: float, what: str) -> None:
    need(old * low <= new <= old * high, f"{what} went from {old:,.0f} to {new:,.0f}")


# ---- the checks ----------------------------------------------------------------------
# Each returns the files to replace, the edition to record, and notes for a person. None: nothing new.
def forecast(http: Http, plans: list[dict], edition: str):
    about = http.get(f"{NESO}/resource_show", {"id": pipeline.REGISTER}).json()["result"]
    when = datetime.fromisoformat(about.get("last_modified") or about["metadata_modified"]).date()
    entries = http.get(f"{NESO}/datastore_search", {"resource_id": pipeline.REGISTER, "limit": 20000}).json()["result"]["records"]
    need(len(entries) > 500, f"The connection register has only {len(entries)} entries")
    out, notes = pipeline.build(plans, entries, edition, f"{when:%B %Y}", today())
    old = reference("pipeline")
    share(len(out["wind"]), len(old["wind"]), .8, 1.35, "Planned wind farms")
    share(sum(w["mw"] for w in out["wind"]), sum(w["mw"] for w in old["wind"]), .7, 1.5, "Planned wind power, in MW,")
    need(out["paired"] > .55, f"Only {out['paired']:.0%} of onshore wind power was found in the connection register")
    return {REFERENCE / "pipeline.json": as_json(out, 0)}, f"{when.day} {when:%B %Y}", notes


def check_projects(http: Http, now: dict):
    page = http.get(GOV + DATABASE).json()
    for _ in range(3):   # the page has moved before
        if page["document_type"] != "redirect":
            break
        page = http.get(GOV + page["redirects"][0]["destination"]).json()
    files = [a for a in page["details"]["attachments"] if a.get("content_type") == "text/csv" or a["url"].endswith(".csv")]
    need(files, "The planning database page has no CSV file")
    url, title = files[0]["url"], files[0]["title"]
    if url == now["file"]:
        return None
    need(url.startswith(FILES_FROM), f"The planning database file is somewhere unexpected: {url}")
    month = re.search(r"\b(January|February|March|April|May|June|July|August|September|October|November|December) 20\d\d\b", title)
    released = date.fromisoformat(page["public_updated_at"][:10])
    edition = month.group(0) if month else f"{released:%B %Y}"

    old = table(LIST)
    rows = projects.build(http.get(url).content, {r["id"]: r for r in old}, areas(), table(REFERENCE / "stations.csv"))
    share(len(rows), len(old), .97, 1.25, "Scottish projects")
    lost = {r["id"] for r in old} - {r["id"] for r in rows}
    need(len(lost) < .03 * len(old), f"{len(lost)} projects have disappeared")
    size = lambda rs: sum(float(r["mw"] or 0) for r in rs if r["phase"] != "ended")   # noqa: E731
    share(size(rows), size(old), .8, 1.3, "Current projects, in MW,")
    share(sum(r["lat"] != "" for r in rows), sum(r["lat"] != "" for r in old), .97, 1.25, "Projects with coordinates")
    share(sum(bool(r["station"]) for r in rows), sum(bool(r["station"]) for r in old), .95, 1.2, "Projects paired with a power station")
    strange = {r["status"] for r in rows} - {r["status"] for r in old}
    need(sum(r["status"] in strange for r in rows) < .02 * len(rows), f"Many projects have a status not seen before: {', '.join(sorted(strange))}")

    more, _, notes = forecast(http, rows, edition)
    plan = reference("planning")
    plan["times"] = planning.times(rows, table(REFERENCE / "scoping.csv"))
    need(all(min(k["n"].values()) >= 5 for k in plan["times"]["kinds"]), "Too few projects to time the planning stages")
    if strange:
        notes.append(f"New status in the planning database, counted as in planning unless its wording says otherwise: {', '.join(sorted(strange))}.")
    return {LIST: as_csv(rows), REFERENCE / "planning.json": as_json(plan), **more}, dict(edition=edition, file=url, released=str(released)), notes


def check_register(http: Http, now: dict):
    files, edition, notes = forecast(http, table(LIST), reference("pipeline")["planning"])
    return files, dict(edition=edition), notes


def check_waiting(http: Http, now: dict):
    """Asks the consents register, one case at a time, whether each long wait in the database is over."""
    cases = planning.long_waits(table(LIST), today())
    open_, failed = 0, []
    for p in cases:
        if not p["ref"].startswith("ECU"):   # decided by a council, so not in the register
            open_ += 1
            continue
        text = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", http.get(CONSENTS, {"cr": p["ref"]}).text)))
        found = re.search(r"Status: (.{3,40}?) ECU Reference", text)
        if not found:
            failed.append(p["ref"])
        elif not re.search(r"consented|refused|approved|withdrawn|granted|rejected|closed|expired", found.group(1), re.I):
            open_ += 1
        time.sleep(.5)
    need(len(failed) <= .1 * len(cases), f"The consents register gave no status for {len(failed)} of {len(cases)} cases")
    plan, day = reference("planning"), f"{today().day} {today():%B %Y}"
    plan["waiting"] |= dict(n=open_, checked=day)
    return {REFERENCE / "planning.json": as_json(plan)}, dict(edition=day), []


def check_sites(http: Http, now: dict):
    found = http.get(SITES).json()["features"]
    old = table(SITE_LIST)
    share(len(found), len(old), .9, 1.3, "Onshore wind farm sites")
    rows, shapes = sites.build(found, areas(), old)
    listed = as_csv(rows)
    if listed == as_csv(old):   # the outlines come from the same records, so they are the same too
        return None
    need(all(54 < float(r["lat"]) < 62 and -9 < float(r["lon"]) < 0 for r in rows), "Some wind farm sites are outside Scotland")
    drawn = "[\n" + ",\n".join(json.dumps(s, separators=(",", ":")) for s in shapes) + "\n]\n"
    return {SITE_LIST: listed, SITE_SHAPES: drawn}, dict(edition=f"{today():%B %Y}"), []


def check_price(http: Http, now: dict):
    links = [html.unescape(x) for x in re.findall(r'href="([^"]+\.xlsx)"', http.get(CAP_PAGE).text)]
    month = lambda x: (re.search(r"/(20\d\d-\d\d)/", x) or ["", ""])[1]   # noqa: E731
    files = []
    for words in (r"/default-tariff-cap-level[^/]*$", r"/annex-2-[^/]*wholesale[^/]*$", r"/annex-3-[^/]*elec[^/]*$"):
        fits = [x for x in links if re.search(words, x, re.I)]
        need(fits, f"Ofgem's page has no file like {words}")
        files.append(max(fits, key=month))   # the first of the newest month
    if files == now["files"]:
        return None
    books = [http.get(x if x.startswith("https://www.ofgem.gov.uk/") else OFGEM + x).content for x in files]
    old, owners = reference("unit_price"), reference("ownership")
    new, profit = unit_price.build(*books, old)
    for a, b in zip(new["regions"], old["regions"]):
        need(b["rate"] * .5 < a["rate"] < b["rate"] * 2, f"The unit price in {a['name']} went from {b['rate']}p to {a['rate']}p")
        need(min(a["parts"].values()) > -1, f"Part of the unit price in {a['name']} is below zero")
    owners["supplier_profit"] = profit
    return {REFERENCE / "unit_price.json": as_json(new), REFERENCE / "ownership.json": as_json(owners)}, dict(edition=new["label"], files=files), []


# key: (what it is, who publishes it, hours between checks, the check)
CHECKS = {
    "projects": ("Renewable projects", "UK Government", 24, check_projects),
    "register": ("Grid connection dates", "NESO", 24, check_register),
    "waiting": ("Applications still undecided", "Scottish Government", 7 * 24, check_waiting),
    "sites": ("Onshore wind farm sites", "NatureScot", 7 * 24, check_sites),
    "price": ("Parts of the unit price", "Ofgem", 24, check_price),
}
RETRY = 6   # hours to wait after a first failure. After that, the usual wait.


def record(con) -> dict:
    row = con.execute("SELECT json FROM blob WHERE key='updates'").fetchone()
    return json.loads(row["json"]) if row else {}


def status(con) -> list[dict]:
    """For the Sources tab: what is held, and when it was last checked."""
    seen, held = record(con), reference("editions")
    return [dict(key=k, name=name, who=who, edition=held[k]["edition"], at=seen.get(k, {}).get("at"), error=seen.get(k, {}).get("error")) for k, (name, who, _, _) in CHECKS.items()]


def run(con, http: Http | None = None, only=None, now_please=False) -> list[dict]:
    """Runs the checks that are due, and says what happened to each."""
    http, seen, done = http or Http(), record(con), []
    for key, (name, who, hours, check) in CHECKS.items():
        was = seen.get(key, {})
        wait = (RETRY if was.get("fails") == 1 else hours) * HOUR
        if (only and key not in only) or (not now_please and time.time() - was.get("at", 0) < wait - 300):
            continue
        said = dict(key=key, name=name, who=who, changed=False, error=None, notes=[])
        try:
            found = check(http, reference("editions")[key])
            if found:
                files, edition, said["notes"] = found
                held = reference("editions")
                held[key] = held[key] | edition
                said["changed"], said["edition"] = swap(files | {REFERENCE / "editions.json": as_json(held)}), edition["edition"]
            if key == "projects" and said["changed"]:
                seen.pop("waiting", None)   # a new list means a new set of long waits
        except Exception as e:   # noqa: BLE001 - reported on the page and by --update, never fatal
            said["error"] = str(e) if isinstance(e, Unsound) else f"{type(e).__name__}: {e}"
            log.warning("%s was not updated. %s", name, said["error"])
        seen[key] = dict(at=time.time(), error=said["error"], fails=was.get("fails", 0) + 1 if said["error"] else 0)
        with writing(con):
            upsert(con, "blob", [("updates", time.time(), json.dumps(seen))])
        done.append(said)
    return done
