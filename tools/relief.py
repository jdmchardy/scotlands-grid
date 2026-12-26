"""Draws the hill shading behind the turbine layouts on the projects map: web/projects/relief/*.webp.

    pip install numpy pillow
    python tools/relief.py            # draws the tiles that are missing
    python tools/relief.py --all      # draws every tile again

Heights come from the open Terrain Tiles on AWS (Mapzen, with Copernicus EU-DEM and SRTM data). Each
tile covers one zoom 10 map square. It holds only a dark ink whose strength is the shade, so the same
picture works on any pale background. Contours are every 50 m.
"""
import csv
import io
import json
import sys
import urllib.request
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).parent.parent / "web/projects"
HEIGHTS = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{}/{}/{}.png"
ZOOM, SIZE, EDGE, STEPS = 10, 1024, 4, 10   # EDGE: height pixels borrowed from each neighbour, so tiles join up
INK, DARKEST, CONTOUR_M, CONTOUR = (24, 24, 24), 200, 50, 45


def tile_of(lat: float, lon: float) -> tuple[int, int]:
    n = 2 ** ZOOM
    return int((lon + 180) / 360 * n), int((1 - np.arcsinh(np.tan(np.radians(lat))) / np.pi) / 2 * n)


def wanted() -> set[tuple[int, int]]:
    """Squares that hold a wind farm on land with a known layout, or one of 10 MW or more."""
    layouts = [r for r in csv.DictReader(open(HERE / "layouts.csv")) if int(r["turbines"]) > 1]
    farms = [r for r in csv.DictReader(open(HERE / "repd_scotland.csv")) if r["type"] == "onshore" and float(r["mw"] or 0) >= 10]
    return {tile_of(float(r["lat"]), float(r["lon"])) for r in layouts + farms if r["lat"]}


def heights(x: int, y: int) -> np.ndarray:
    """Metres above the sea for one square and a narrow edge, from the height tiles one zoom finer."""
    def get(z, i, j):
        with urllib.request.urlopen(HEIGHTS.format(z, i, j), timeout=30) as r:
            a = np.asarray(Image.open(io.BytesIO(r.read())).convert("RGB")).astype("float32")
        return a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
    spots = [(i, j) for j in range(-1, 3) for i in range(-1, 3)]
    with ThreadPoolExecutor(8) as pool:
        got = dict(zip(spots, pool.map(lambda s: get(ZOOM + 1, 2 * x + s[0], 2 * y + s[1]), spots)))
    whole = np.vstack([np.hstack([got[i, j] for i in range(-1, 3)]) for j in range(-1, 3)])
    part = whole[256 - EDGE:768 + EDGE, 256 - EDGE:768 + EDGE]
    return np.asarray(Image.fromarray(part).resize((part.shape[1] * SIZE // 512,) * 2, Image.BICUBIC))


def shade(high: np.ndarray, y: int) -> np.ndarray:
    """How dark each pixel is, 0 to 255, lit from the north west."""
    lat = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * (y + .5) / 2 ** ZOOM))))
    metres = 40075016.7 * np.cos(np.radians(lat)) / 2 ** ZOOM / SIZE
    south, east = np.gradient(high, metres)
    steep = np.sqrt(1 + 6.25 * (east ** 2 + south ** 2))                    # hills drawn 2.5 times taller
    light = (.5 * 2.5 * (east + south) + .7071) / steep                     # sun half way up in the north west
    dark = np.clip((.7071 - light) / .95, 0, 1)
    dark = np.round(dark * STEPS) / STEPS * DARKEST                         # few steps, so the file stays small
    band = np.floor(high / CONTOUR_M)
    line = (band != np.roll(band, 1, 0)) | (band != np.roll(band, 1, 1))
    dark = np.where(line, np.minimum(dark + CONTOUR, 230), dark)
    # Some coasts are stepped in the source and would draw as cliffs, so nothing is drawn within about 150 m of the sea.
    shore = high <= 2
    for _ in range(8):
        shore = shore | np.roll(shore, 1, 0) | np.roll(shore, -1, 0) | np.roll(shore, 1, 1) | np.roll(shore, -1, 1)
    dark[shore] = 0
    return dark


def draw(x: int, y: int) -> int:
    edge = EDGE * SIZE // 512
    dark = shade(heights(x, y), y)[edge:-edge, edge:-edge].astype("uint8")
    if not dark.any():
        return 0
    ink = np.dstack([np.full(dark.shape, c, "uint8") for c in INK] + [dark])
    path = HERE / f"relief/{x}_{y}.webp"
    path.parent.mkdir(exist_ok=True)
    Image.fromarray(ink).save(path, lossless=True, quality=60, method=4)
    return path.stat().st_size


def main():
    todo = sorted(t for t in wanted() if "--all" in sys.argv or not (HERE / f"relief/{t[0]}_{t[1]}.webp").exists())
    with ProcessPoolExecutor(3) as pool:
        for i, size in enumerate(pool.map(draw, *zip(*todo)) if todo else [], 1):
            print(f"\r{i}/{len(todo)}  {size // 1000} kB   ", end="", flush=True)
    have = sorted(p.stem for p in (HERE / "relief").glob("*.webp"))
    (HERE / "relief.json").write_text(json.dumps(have) + "\n")
    print(f"\n{len(have)} tiles, {sum(p.stat().st_size for p in (HERE / 'relief').glob('*.webp')) / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
