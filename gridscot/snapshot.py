"""The page with its data frozen, as plain files. Handy for sharing or hosting anywhere."""
import json
import shutil
import time
from datetime import timedelta
from pathlib import Path

from . import analysis, updates
from .config import WEB
from .db import connect
from .timeutil import today

PERIODS, HOURS = (7, 30, 90, 365), (1, 2, 4, 8, 16, 32, 64, 128)


def save(folder: str) -> Path:
    out = Path(folder)
    if out.exists() and any(out.iterdir()) and not (out / "data.js").exists():
        raise SystemExit(f"{out} already holds other files. Pick an empty folder.")
    con, end = connect(), today() - timedelta(days=1)
    data = {"to": str(end), "/api/facts": analysis.PAGE_FACTS,
            **{f"geo/{n}.json": json.loads((WEB / f"geo/{n}.json").read_text()) for n in ("land", "grid")}, "/api/live": analysis.live(con)}
    for days in PERIODS:
        start = end - timedelta(days=days - 1)
        q = f"from={start}&to={end}"
        data[f"/api/period?{q}"] = analysis.period(con, start, end)
        for h in HOURS:
            data[f"/api/whatif?{q}&hours={h}"] = analysis.curves(con, start, end, store_h=h)
    stored = {r["source"]: dict(r) for r in con.execute("SELECT source, count(*) days, max(at) at FROM fetched GROUP BY source")}
    ran = {name: {"at": r["at"]} for name, key in (("live", "live"), ("units", "bmunits")) if (r := con.execute("SELECT at FROM blob WHERE key=?", (key,)).fetchone())}
    data["/api/status"] = {"sources": ran, "stored": stored, "updates": updates.status(con), "built": time.time()}
    shutil.copytree(WEB, out, dirs_exist_ok=True, ignore=shutil.ignore_patterns("geo"))
    (out / "data.js").write_text("window.SNAPSHOT=" + json.dumps(data, separators=(",", ":")).replace("</", "<\\/") + ";\n")
    page = (WEB / "index.html").read_text().replace('<script src="js/util.js">', '<script src="data.js"></script>\n<script src="js/util.js">')
    (out / "index.html").write_text(page)
    return out
