"""Compare the rendered road and railhead at each level crossing of a rail section."""

import argparse
import json
from pathlib import Path
import subprocess

import numpy as np
from shapely import LineString, Point, Polygon, STRtree

from check_dingjiang_rail_clearance import encoded_track
from common import ll2xz, load_osm
from features import points
from section_track_strips import section_strips

ROOT = Path(__file__).resolve().parents[1]
LEVEL_TOLERANCE_M = 0.002
# Include both faces of a float32 tile seam when taking the upper drive surface.
EDGE_TOLERANCE_M = 0.00001


def read_pavement(world, locations):
    bounds = [p.buffer(0.015).bounds for p in locations]
    data = subprocess.check_output(
        [ROOT / "node_modules/.bin/tsx", ROOT / "scripts/approach-faces.ts", world],
        input=json.dumps(bounds).encode(), cwd=ROOT,
    )
    polygons = []
    planes = []
    for line in data.splitlines():
        kind, vertices = json.loads(line)
        if kind not in ("graded-floor", "paving-0"):
            continue
        tri = np.asarray(vertices)
        xy = tri[:, [0, 2]]
        polygon = Polygon(xy)
        if polygon.area < 1e-9:
            continue
        polygons.append(polygon)
        planes.append((xy[0], tri[0, 1], np.linalg.solve(xy[1:] - xy[0], tri[1:, 1] - tri[0, 1])))
    index = STRtree(polygons)
    levels = []
    for p in locations:
        hits = index.query(p, predicate="dwithin", distance=EDGE_TOLERANCE_M)
        xy = np.asarray(p.coords[0])
        heights = []
        for i in hits:
            origin, y, grad = planes[i]
            heights.append(float(y + (xy - origin) @ grad))
        levels.append(max(heights, default=None))
    return levels


def check(world, sections):
    manifest = json.loads((world / "manifest.json").read_bytes())
    strips = section_strips(world)
    rails = {row[0] for section in sections for row in strips[section]}
    inventory = json.loads((ROOT / "docs/railway-crossings.json").read_bytes())
    diversion = manifest.get("guilinnanRoad")
    if diversion:
        inventory.append(dict(type="level", road=diversion["way"], rail=diversion["rail"],
                              sharedNode=diversion["newCrossing"], lat=diversion["lat"], lon=diversion["lon"]))
    records = [r for r in inventory if r["type"] == "level" and r["rail"] in rails]
    if not records:
        raise ValueError(f"No level crossings in {sections}")
    locations = [Point(ll2xz(r["lat"], r["lon"])) for r in records]
    alignments = {way["id"]: LineString(points(way)) for way in load_osm()
                  if way["type"] == "way" and way["id"] in rails}
    size = manifest["chunkSize"]
    tiles = {(t["x"], t["z"]): t for t in manifest["chunks"]}
    results = []
    for r, p, pavement in zip(records, locations, read_pavement(world, locations)):
        tile = tiles[p.x // size * size, p.y // size * size]
        railhead = encoded_track(world, tile, p, alignments[r["rail"]])[0]
        delta = None if pavement is None else float(pavement - railhead)
        results.append(dict(road=r["road"], rail=r["rail"], node=r["sharedNode"],
                            lat=r["lat"], lon=r["lon"], railheadM=railhead,
                            pavementM=pavement, pavementMinusRailM=delta))
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("world", type=Path)
    parser.add_argument("sections", nargs="+", help="Rail section names, e.g. 17-guilinnan")
    args = parser.parse_args()
    rows = check(args.world.resolve(), args.sections)
    print(json.dumps(rows, indent=2))
    raise SystemExit(any(row["pavementMinusRailM"] is None
                         or abs(row["pavementMinusRailM"]) > LEVEL_TOLERANCE_M for row in rows))
