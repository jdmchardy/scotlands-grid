"""The checks that keep the slower data current: new data goes in, broken data does not."""
import json
import shutil

import pytest

from gridscot import analysis, db, pipeline, planning, projects, sites, unit_price, updates


class Answer:
    def __init__(self, body):
        self.content = body if isinstance(body, bytes) else (body if isinstance(body, str) else json.dumps(body)).encode()
        self.text = self.content.decode("utf-8", "replace")

    def json(self):
        return json.loads(self.content)


class Web:
    """Stands in for the internet. Gives the first page whose key is part of the address and its parameters."""

    def __init__(self, **pages):
        self.pages, self.asked = pages, []

    def get(self, url, params=None):
        self.asked.append(url)
        whole = f"{url} {params}"
        return Answer(next(v for k, v in self.pages.items() if k in whole.replace("-", "_")))


@pytest.fixture
def held(tmp_path):
    """A copy of the site's data that a test may change."""
    for name, path in (("reference", updates.REFERENCE), ("projects", updates.WEB / "projects")):
        shutil.copytree(path, tmp_path / ("web/projects" if name == "projects" else name), ignore=shutil.ignore_patterns("relief"))
    with pytest.MonkeyPatch.context() as m:
        for module in (updates, analysis):
            m.setattr(module, "REFERENCE", tmp_path / "reference")
        m.setattr(updates, "WEB", tmp_path / "web")
        for name in ("LIST", "SITE_LIST", "SITE_SHAPES"):
            m.setattr(updates, name, tmp_path / "web/projects" / getattr(updates, name).name)
        m.setattr(updates.time, "sleep", lambda s: None)
        analysis.load()
        yield m
    analysis.load()


@pytest.fixture
def con():
    return db.connect(":memory:")


def everything():
    return {p.name: p.read_bytes() for folder in (updates.REFERENCE, updates.WEB / "projects") for p in folder.iterdir() if p.is_file()}


def page(url="https://assets.publishing.service.gov.uk/media/1/REPD_Q4.csv"):
    return dict(document_type="publication", public_updated_at="2027-02-09T10:00:00Z", details=dict(attachments=[dict(content_type="text/csv", url=url, title="Renewable Energy Planning Database (REPD): January 2027 (CSV)")]))


@pytest.mark.parametrize("file", [b"", b"<html>Sorry</html>", b"Ref ID,Country\r\n1,Scotland\r\n"])
def test_a_broken_download_changes_nothing(held, con, file):
    before = everything()
    done, = updates.run(con, Web(quarterly_extract=page(), REPD_Q4=file), only=["projects"])
    assert done["error"] and not done["changed"] and everything() == before
    row = next(r for r in updates.status(con) if r["key"] == "projects")
    assert row["error"] and row["edition"] == analysis.PAGE_FACTS["editions"]["projects"]["edition"]
    assert updates.run(con, Web(), only=["projects"]) == []            # it waits a while before trying again


def test_a_shorter_list_is_refused(held, con):
    rows = updates.table(updates.LIST)
    held.setattr(projects, "build", lambda *a: rows[:2000])
    done, = updates.run(con, Web(quarterly_extract=page(), REPD_Q4=b""), only=["projects"])
    assert "2,000" in done["error"] and len(updates.table(updates.LIST)) == len(rows)


def test_a_new_edition_goes_live(held, con):
    rows, plan, version = updates.table(updates.LIST), updates.reference("pipeline"), analysis.VERSION
    farm = next(w for w in plan["wind"] if w["stage"] == "consented")
    for r in rows:
        if r["id"] == farm["id"]:
            r["phase"] = farm["stage"] = "construction"
    held.setattr(projects, "build", lambda *a: rows)
    held.setattr(updates, "forecast", lambda http, plans, edition: ({updates.REFERENCE / "pipeline.json": updates.as_json(plan)}, "9 February 2027", []))
    moved = dict(document_type="redirect", redirects=[dict(destination="/somewhere/else")])
    web = Web(quarterly_extract=moved, somewhere=page(), REPD_Q4=b"")
    done, = updates.run(con, web, only=["projects"])
    assert done["error"] is None and done["changed"]
    assert analysis.VERSION > version and analysis.PAGE_FACTS["editions"]["projects"]["edition"] == "January 2027"
    assert next(w for w in analysis.PIPELINE["wind"] if w["id"] == farm["id"])["stage"] == "construction"
    done, = updates.run(con, web, only=["projects"], now_please=True)   # the same file again
    assert not done["changed"] and not done["error"]


def test_files_that_disagree_are_put_back(held):
    before, plan = everything(), updates.reference("pipeline")
    plan["wind"][0]["mw"] += 500
    with pytest.raises(updates.Unsound):
        updates.swap({updates.REFERENCE / "pipeline.json": updates.as_json(plan)})
    assert everything() == before and analysis.PIPELINE["wind"][0]["mw"] == plan["wind"][0]["mw"] - 500


def test_only_undecided_cases_count_as_waiting(held, con):
    cases = [dict(ref=f"ECU0000{i}") for i in range(4)] + [dict(ref="21/0001/FUL")]
    held.setattr(planning, "long_waits", lambda *a: cases)
    say = lambda s: f"<p>Status: </p><b>{s}</b> ECU Reference: x"   # noqa: E731
    web = Web(ECU00000=say("Consideration"), ECU00001=say("Consented"), ECU00002=say("Refused"), ECU00003=say("Referred to DPEA"))
    done, = updates.run(con, web, only=["waiting"])
    assert done["error"] is None and updates.reference("planning")["waiting"]["n"] == 3
    done, = updates.run(con, Web(ECU="<p>Down for maintenance</p>"), only=["waiting"], now_please=True)
    assert done["error"] and updates.reference("planning")["waiting"]["n"] == 3


def test_an_offshore_farm_nobody_has_paired_still_gets_a_date():
    from datetime import date
    rows = updates.table(updates.LIST)
    new = next(r for r in rows if r["id"] == "13419") | dict(id="99999", name="Brand New Offshore Wind Farm", mw="900")
    entry = {"Project Name": "Bellrock Offshore Wind Farm", "MW Effective From": "2033-01-01", "MW Increase / Decrease": "1200", "HOST TO": "SHET", "Plant Type": "Wind Offshore", "Project Status": "Scoping"}
    out, notes = pipeline.build(rows + [new], [entry], "January 2027", "January 2027", date(2027, 2, 9))
    farm = next(w for w in out["wind"] if w["id"] == "99999")
    assert farm["guess"] and farm["joins"][0][0] > 2027 and farm["joins"][0][2] == 900
    assert any("Brand New" in n for n in notes) and not any("Bellrock" in n for n in notes)
    assert "guess" not in next(w for w in out["wind"] if w["id"] == "13419")


def test_long_waits_are_over_three_years():
    from datetime import date
    row = dict(type="onshore", phase="planning", mw="60", submitted="2024-01-10")
    assert planning.long_waits([row], date(2027, 1, 11)) and not planning.long_waits([row], date(2027, 1, 9))
    assert not planning.long_waits([row | dict(mw="49.9")], date(2028, 2, 29))


def test_an_outline_keeps_its_shape_and_its_point_is_inside():
    square = [[0, 0], [.5, .00001], [1, 0], [1, 1], [0, 1], [0, 0]]
    assert sites.simpler(square) == [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]
    horseshoe = [[0, 0], [3, 0], [3, 3], [2, 3], [2, 1], [1, 1], [1, 3], [0, 3], [0, 0]]
    lat, lon = sites.inside(horseshoe)
    assert 0 < lon < 1 or 2 < lon < 3 or lat < 1


def test_quarters_read_like_english():
    assert unit_price.label("January 2027 - March 2027") == "January to March 2027"
    assert unit_price.quarters([("x", None), ("Name", "October 2026 - December 2026", "January 2027 - March 2027")]) == ["October 2026 - December 2026", "January 2027 - March 2027"]
