import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REFERENCE = Path(__file__).resolve().parent / "reference"
WEB = ROOT / "web"
DB_PATH = Path(os.environ.get("GRIDSCOT_DB", ROOT / "data" / "grid.sqlite"))

ELEXON = "https://data.elexon.co.uk/bmrs/api/v1"
NESO = "https://api.neso.energy/api/3/action"

HISTORY_DAYS = int(os.environ.get("GRIDSCOT_HISTORY_DAYS", 365))
LIVE_SECONDS = int(os.environ.get("GRIDSCOT_LIVE_SECONDS", 300))
# Recent days are fetched again because Elexon and NESO revise them.
REVISE_DAYS = 8
# Serve what is already stored and fetch nothing.
OFFLINE = os.environ.get("GRIDSCOT_OFFLINE") == "1"
