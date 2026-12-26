"""How long wind farms take to get permission and to be built, for the Planning tab.

times() uses the project list from gridscot/projects.py. Scoping dates come from
gridscot/reference/scoping.csv: the date received of each scoping case on energyconsents.scot that
could be matched by name to an application of 45 MW or more. Rows are added there by hand.
long_waits() finds the large applications that look overdue, and gridscot/updates.py asks the
consents register which of them are really still undecided.
"""
import statistics
from datetime import date

SINCE = "2015"
KINDS = [("Onshore, 50 MW or more", "onshore", 50, 1e9), ("Onshore, 5 to 50 MW", "onshore", 5, 50), ("Offshore", "offshore", 50, 1e9)]
STEPS = [("decision", "submitted", "granted"), ("start", "granted", "construction"), ("build", "construction", "operational")]


def years(a: str, b: str) -> float:
    return (date.fromisoformat(b) - date.fromisoformat(a)).days / 365.25


def middle(values) -> float:
    return round(statistics.median(values), 1)


def times(plans: list[dict], scoped: list[dict]) -> dict:
    done = [r for r in scoped if r["granted"]]
    whole = [years(r["scoping"], r["granted"]) for r in done]
    kinds = []
    for name, kind, least, most in KINDS:
        rows = [p for p in plans if p["type"] == kind and least <= float(p["mw"] or 0) < most]
        spans = {k: [years(p[a], p[b]) for p in rows if p[a] and p[b] >= max(p[a], SINCE)] for k, a, b in STEPS}
        kinds.append(dict(name=name, years={k: middle(v) for k, v in spans.items()}, n={k: len(v) for k, v in spans.items()}))
    kinds[0]["years"] = {"scoping": middle([years(r["scoping"], r["submitted"]) for r in done])} | kinds[0]["years"]
    kinds[0]["n"] = {"scoping": len(done)} | kinds[0]["n"]
    return dict(since=int(SINCE), scoped=dict(n=len(done), matched=len(scoped), years=middle(whole), least=round(min(whole), 1), most=round(max(whole), 1)), kinds=kinds)


def long_waits(plans: list[dict], now: date, over: int = 3, least: int = 50) -> list[dict]:
    """Onshore wind farms of 50 MW or more that applied over three years ago and have no decision in the database."""
    before = str(now.replace(year=now.year - over, day=min(now.day, 28)))
    return [p for p in plans if p["type"] == "onshore" and p["phase"] == "planning" and float(p["mw"] or 0) >= least and "" < p["submitted"] < before]
