import logging
import threading
import time
from contextlib import asynccontextmanager
from datetime import date, timedelta

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from . import analysis, updates
from .config import HISTORY_DAYS, LIVE_SECONDS, OFFLINE, WEB
from .db import connect
from .ingest import Ingest
from .timeutil import today

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)


class Worker:
    """Three background threads: one keeps the present fresh, one fills in the past, one looks for new editions of the slower data."""

    def __init__(self):
        self.ingest, self.stopping = Ingest(connect()), threading.Event()
        self.progress = {"done": 0, "of": 0, "day": None, "running": False}

    def start(self):
        for fn in (self.live_loop, self.history_loop, self.update_loop):
            threading.Thread(target=fn, daemon=True).start()

    def ready(self):
        while not self.stopping.is_set():
            if self.ingest.scottish or self.ingest.attempt("units", self.ingest.load_units):
                return True
            self.stopping.wait(60)
        return False

    def live_loop(self):
        while self.ready() and not self.stopping.is_set():
            self.ingest.attempt("live", self.ingest.live)
            self.stopping.wait(LIVE_SECONDS)

    def history_loop(self):
        def tell(done, of, day):
            self.progress.update(done=done, of=of, day=str(day))
        while self.ready() and not self.stopping.is_set():
            self.progress["running"] = True
            self.ingest.attempt("history", lambda: self.ingest.backfill(stop=self.stopping.is_set, progress=tell))
            self.progress["running"] = False
            self.stopping.wait(3600)

    def update_loop(self):
        con = connect()
        while not self.stopping.is_set():
            updates.run(con)
            self.stopping.wait(3600)


worker = Worker()


@asynccontextmanager
async def lifespan(_):
    threading.Thread(target=warm, daemon=True).start()
    if not OFFLINE:
        worker.start()
    yield
    worker.stopping.set()


app = FastAPI(title="Scotland grid", lifespan=lifespan)
app.add_middleware(GZipMiddleware, minimum_size=2000)


_kept: dict = {}
_working = threading.Lock()


def kept(key, work):
    """Runs work(con) once for each question, until new data arrives."""
    con = connect()
    _working.acquire()   # two people asking the same thing should only cost one sum
    try:
        stamp = (analysis.VERSION, *con.execute("SELECT count(*), max(at) FROM fetched").fetchone())
        if key not in _kept or _kept[key][0] != stamp:
            if len(_kept) >= 40:
                _kept.pop(next(iter(_kept)))
            _kept[key] = (stamp, work(con))
        return _kept[key][1]
    finally:
        _working.release()
        con.close()


def warm():
    """The 12-month view is the first thing anyone sees, so have it ready."""
    a, b = span(today() - timedelta(days=365), None)
    period(a, b)
    whatif(a, b, 8)


def span(start: date | None, end: date | None):
    end = end or today() - timedelta(days=1)
    start = start or end - timedelta(days=29)
    if start > end or (end - start).days > 1100:
        raise HTTPException(400, "Pick a start date before the end date, no more than three years apart.")
    return start, end


@app.get("/api/facts")
def facts():
    return analysis.PAGE_FACTS


@app.get("/api/live")
def live():
    con = connect()
    try:
        out = analysis.live(con)
    finally:
        con.close()
    if not out:
        raise HTTPException(503, "No live reading yet.")
    return out


@app.get("/api/period")
def period(start: date | None = Query(None, alias="from"), end: date | None = Query(None, alias="to")):
    a, b = span(start, end)
    return kept((a, b), lambda con: analysis.period(con, a, b))


@app.get("/api/whatif")
def whatif(start: date | None = Query(None, alias="from"), end: date | None = Query(None, alias="to"), hours: float = Query(4, ge=.5, le=200)):
    a, b = span(start, end)
    return kept((a, b, hours), lambda con: analysis.curves(con, a, b, store_h=hours))


@app.get("/api/status")
def status():
    con = connect()
    try:
        days = {r["source"]: dict(r) for r in con.execute(
            "SELECT source, count(*) days, min(day) first, max(day) last, max(at) at FROM fetched GROUP BY source")}
        slower = updates.status(con)
    finally:
        con.close()
    return {"sources": worker.ingest.status, "stored": days, "updates": slower, "history": worker.progress,
            "history_days": HISTORY_DAYS, "now": time.time()}


@app.get("/")
def index():
    return FileResponse(WEB / "index.html")


app.mount("/", StaticFiles(directory=WEB), name="web")
