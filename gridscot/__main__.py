import argparse
import os
from datetime import date


def main():
    p = argparse.ArgumentParser(prog="gridscot", description="Scotland's electricity: live map, history and the cost of bottlenecks.")
    p.add_argument("--port", type=int, default=8000)
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--days", type=int, help="days of history to keep filled in (default 365)")
    p.add_argument("--fetch-only", action="store_true", help="fill in history, then stop without starting the website")
    p.add_argument("--update", action="store_true", help="look for new editions of the slower data now (planning database, connection register, price cap and so on), then stop")
    p.add_argument("--if-due", action="store_true", help="with --update: skip sources checked recently")
    p.add_argument("--snapshot", metavar="FOLDER", help="save the page with today's data as plain files that need no server")
    a = p.parse_args()
    if a.days:
        os.environ["GRIDSCOT_HISTORY_DAYS"] = str(a.days)
    if a.update:
        from .db import connect
        from .updates import run
        done = run(connect(), now_please=not a.if_due)
        for r in done:
            print(f"{r['name']:28} {'KEPT THE OLD DATA. ' + r['error'] if r['error'] else 'updated, ' + r['edition'] if r['changed'] else 'nothing new'}")
            for note in r["notes"]:
                print(f"{'':28} Needs a look: {note}")
        if not done:
            print("Nothing is due a check yet.")
        raise SystemExit(any(r["error"] for r in done))
    if a.snapshot:
        from .snapshot import save
        print(f"Saved to {save(a.snapshot)}")
        return
    if a.fetch_only:
        from .db import connect
        from .ingest import Ingest
        from .timeutil import today
        ing = Ingest(connect())
        ing.load_units()
        ing.attempt("live", ing.live)
        ing.backfill(progress=lambda n, of, d: print(f"\r{n}/{of} days, at {d}", end="", flush=True))
        print()
        for source, s in ing.status.items():
            print(f"{source:16} {'FAILED ' + s['error'] if s['error'] else 'ok'}")
        last = ing.con.execute("SELECT max(day) d FROM fetched WHERE source='balancing'").fetchone()["d"]
        if not last or (today() - date.fromisoformat(last)).days > 4:
            raise SystemExit(f"The newest day held is {last}. Something is stopping new data.")
        return
    import uvicorn
    print(f"\n  Open http://{a.host}:{a.port} in your browser. Press Ctrl+C to stop.\n")
    uvicorn.run("gridscot.app:app", host=a.host, port=a.port, log_level="warning")


if __name__ == "__main__":
    main()
