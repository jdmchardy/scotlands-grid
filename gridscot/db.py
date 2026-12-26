import sqlite3
import threading
from contextlib import contextmanager

from .config import DB_PATH

SCHEMA = """
CREATE TABLE IF NOT EXISTS unit(
  id TEXT PRIMARY KEY, ng_id TEXT, name TEXT, party TEXT, kind TEXT, zone TEXT,
  capacity REAL, station TEXT, lat REAL, lon REAL);
-- Balancing Mechanism actions on Scottish units, per half hour. Bids turn a unit down
-- (mwh is negative); offers turn it up. gbp is what the unit is paid (negative: it pays).
CREATE TABLE IF NOT EXISTS bm_hh(
  ts INTEGER, unit TEXT, bid_mwh REAL, bid_gbp REAL, off_mwh REAL, off_gbp REAL,
  PRIMARY KEY(ts, unit)) WITHOUT ROWID;
-- The same for the rest of Great Britain, summed by fuel.
CREATE TABLE IF NOT EXISTS rest_hh(
  ts INTEGER, fuel TEXT, bid_mwh REAL, bid_gbp REAL, off_mwh REAL, off_gbp REAL,
  PRIMARY KEY(ts, fuel)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS gen_hh(
  ts INTEGER, kind TEXT, zone TEXT, mwh REAL, PRIMARY KEY(ts, kind, zone)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS gen_day(
  day TEXT, unit TEXT, mwh REAL, PRIMARY KEY(day, unit)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS demand_hh(
  ts INTEGER PRIMARY KEY, gb_mw REAL, scot_mw REAL, transfer_mw REAL, moyle_mw REAL,
  embedded_wind_mw REAL);
CREATE TABLE IF NOT EXISTS price_hh(ts INTEGER PRIMARY KEY, market REAL, system REAL);
CREATE TABLE IF NOT EXISTS flow_hh(
  ts INTEGER, boundary TEXT, limit_mw REAL, flow_mw REAL, PRIMARY KEY(ts, boundary)) WITHOUT ROWID;
-- NESO's own outturn cost of thermal constraints, by boundary where it gives one.
CREATE TABLE IF NOT EXISTS neso_cost(
  day TEXT, boundary TEXT, gbp REAL, mwh REAL, PRIMARY KEY(day, boundary)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS fetched(
  source TEXT, day TEXT, at REAL, rows INTEGER, PRIMARY KEY(source, day)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS blob(key TEXT PRIMARY KEY, at REAL, json TEXT);
"""

_write_lock = threading.Lock()


def connect(path=None) -> sqlite3.Connection:
    path = path or DB_PATH
    if str(path) != ":memory:":
        path.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(path, timeout=30, check_same_thread=False)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("PRAGMA synchronous=NORMAL")
    con.executescript(SCHEMA)
    return con


@contextmanager
def writing(con):
    with _write_lock, con:
        yield con


def upsert(con, table: str, rows: list[tuple]):
    if rows:
        marks = ",".join("?" * len(rows[0]))
        con.executemany(f"INSERT OR REPLACE INTO {table} VALUES({marks})", rows)
