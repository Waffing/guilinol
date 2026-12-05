"""Land procedural footbridge decks on the ground they meet (IDOK-1019).

The downtown core is published from a frozen archive. Some of its procedural
bridge decks took their end heights from the raw DEM before road grading
lowered the ground around them, so both ends now hang metres above the path
and the deck reads as a floating strip. Current builds snap ends to the
graded street in `road_grading.finalize_bridges`; this overlay applies the
same rule to a published world directory:

    uv run --locked python pipeline/bridge_landings.py WORLD_DIR

For every way in bridge-landings.json the deck triangles (GL04 segment 10)
within half a width of the OSM line get a new profile: each end sits
ENDS_ABOVE over the walking surface there (a drawn road or sidewalk when one
covers the landing, as finalize_bridges does, otherwise the ground), the span follows the straight
line between the ends, and it never passes closer than CLEAR above dry
ground or WATER_CLEAR above the water surface under the deck. A slope cap
spreads any rise needed for clearance into ramps instead of steps.
"""
import argparse
import gzip
import json
import struct
from pathlib import Path

import numpy as np
from shapely.geometry import LineString, Point, Polygon

from block_lifts import CELLS, CHUNK, DRY, GRID, Tile
from road_grading import eval_bspline_grid
from common import load_osm
from features import points

SPEC = Path(__file__).with_name('bridge-landings.json')
ENDS_ABOVE = 0.02    # m above the walking surface at a landing
CLEAR = 0.12         # m above dry ground under the span
WATER_CLEAR = 2.0    # m above water, as the deck builder requires
MAX_SLOPE = 0.10     # rise per metre when clearance lifts part of the span
REACH = 2.5          # m beyond the deck edge that counts as ground below it
LIFT = {0: 0.035, 1: 0.185}   # drawn road / sidewalk top above the street level


def deck_triangles(tile):
    """Byte offset of segment 10 and its triangles in world metres."""
    vertices, indices, collision, image, decks = struct.unpack_from('<5I', tile.raw, 4)
    at = 24 + 2*CELLS*CELLS*2 + 9*vertices + 4*indices + collision + image
    tri = np.frombuffer(tile.raw, '<i2', decks*9, at).reshape(decks, 3, 3).astype(np.float64)
    world = tri.copy()
    world[:, :, 0] = tri[:, :, 0]/100 + tile.x
    world[:, :, 1] = tri[:, :, 1]/100  # centimetres, unlike segment 5
    world[:, :, 2] = tri[:, :, 2]/100 + tile.z
    return at, world


def ground_at(tiles, x, z):
    """Drawn ground (m, bilinear over the 4 m grid) and water surface under the nearest cell."""
    col, row = int(np.floor(x/CHUNK)), int(np.floor(z/CHUNK))
    tile = tiles.get((col*CHUNK, row*CHUNK))
    if tile is None:
        return None, None
    fx = min(max((x - tile.x)/GRID, 0), CELLS - 1.001)
    fz = min(max((z - tile.z)/GRID, 0), CELLS - 1.001)
    c, r = int(fx), int(fz)
    u, v = fx - c, fz - r
    cells = tile.terrain[r:r+2, c:c+2].astype(np.float64)/10
    wet = tile.water[r:r+2, c:c+2] != DRY
    # Wet cells hold the river bed; the bank shape comes from the dry corners.
    if wet.any() and not wet.all():
        cells[wet] = cells[~wet].min()
    ground = (cells[0, 0]*(1-u)*(1-v) + cells[0, 1]*u*(1-v)
              + cells[1, 0]*(1-u)*v + cells[1, 1]*u*v)
    near = tile.water[int(round(fz)), int(round(fx))]
    return ground, None if near == DRY else near/10


def landing_at(tiles, x, z):
    """Walking surface at a landing: a drawn road or sidewalk if one covers it, else the ground."""
    ground, water = ground_at(tiles, x, z)
    if water is not None:
        raise ValueError('Bridge landing is in water; extend the way first')
    tile = tiles[(int(np.floor(x/CHUNK))*CHUNK, int(np.floor(z/CHUNK))*CHUNK)]
    if tile.ctrl is None:
        return ground
    if not hasattr(tile, 'paths'):
        tile.paths = []
        for item in tile.collision[1][0]:
            if item[0] in LIFT:
                rings = [np.array(r).reshape(-1, 2)/100 + [tile.x, tile.z] for r in item[1:]]
                tile.paths.append((item[0], Polygon(rings[0], rings[1:]).buffer(0)))
    here = Point(x, z)
    lift = max((LIFT[kind] for kind, shape in tile.paths if shape.distance(here) <= 0.5), default=None)
    if lift is None:
        return ground
    street = float(eval_bspline_grid(tile.ctrl, 0, 0, np.array([x - tile.x]), np.array([z - tile.z]))[0])
    return max(street, ground) + lift


def profile(line, width, tiles, step=1.0):
    """Deck height (m) at stations along the line."""
    stations = np.arange(0, line.length + step/2, step)
    stations[-1] = min(stations[-1], line.length)
    normal = np.array(line.coords[-1]) - np.array(line.coords[0])
    normal = np.array([-normal[1], normal[0]])/np.linalg.norm(normal)
    floor = np.full(len(stations), -np.inf)
    for i, s in enumerate(stations):
        centre = np.array(line.interpolate(s).coords[0])
        for off in np.linspace(-(width/2 + REACH), width/2 + REACH, 7):
            ground, water = ground_at(tiles, *(centre + normal*off))
            if ground is None:
                continue
            if water is not None:
                floor[i] = max(floor[i], water + WATER_CLEAR)
            if abs(off) <= width/2:
                # Clearance eases down to the landing height over the last 3 m.
                ease = min(1.0, min(s, line.length - s)/3)
                floor[i] = max(floor[i], ground + ENDS_ABOVE + (CLEAR - ENDS_ABOVE)*ease)
    ends = [landing_at(tiles, *line.interpolate(s).coords[0]) + ENDS_ABOVE for s in (0.0, line.length)]
    frac = stations/line.length
    straight = ends[0]*(1 - frac) + ends[1]*frac
    # Landings themselves only need the end height.
    floor[0], floor[-1] = ends
    need = np.maximum(straight, floor)
    # Spread clearance lifts into slopes no steeper than MAX_SLOPE.
    lifted = need.copy()
    for i in range(len(stations)):
        lifted = np.maximum(lifted, need[i] - MAX_SLOPE*np.abs(stations - stations[i]))
    # A short moving average removes kinks between the slope-capped pieces.
    kernel = np.ones(5)/5
    smooth = np.convolve(np.pad(lifted, 2, mode='edge'), kernel, mode='valid')
    lifted = np.maximum(smooth, need)
    # Ease down onto each landing as far as the clearance floor allows.
    slope_in = np.minimum(ends[0] + MAX_SLOPE*stations, ends[1] + MAX_SLOPE*(line.length - stations))
    lifted = np.maximum(np.minimum(lifted, slope_in), need)
    lifted[0], lifted[-1] = ends
    return stations, lifted, ends


def land(world, manifest, entry, osm):
    way = osm[entry['way']]
    line = LineString(points(way))
    tags = way.get('tags', {})
    width = float(entry.get('width', 3 if tags.get('highway') in ('footway', 'path', 'steps', 'cycleway') else 10))
    tiles = {}
    for chunk in manifest['chunks']:
        x0, z0 = chunk['x'], chunk['z']
        minx, minz, maxx, maxz = line.buffer(width + REACH + GRID).bounds
        if x0 <= maxx and x0 + CHUNK >= minx and z0 <= maxz and z0 + CHUNK >= minz:
            tiles[(x0, z0)] = Tile(world, chunk)
    stations, levels, ends = profile(line, width, tiles)
    moved = 0
    before = []
    for tile in tiles.values():
        at, tri = deck_triangles(tile)
        flat = tri.reshape(-1, 3)
        hit = np.zeros(len(flat), dtype=bool)
        for k, (x, y, z) in enumerate(flat):
            if line.distance(Point(x, z)) <= width/2 + .5:
                hit[k] = True
        # Only take triangles with every corner on this bridge.
        whole = hit.reshape(-1, 3).all(axis=1)
        if not whole.any():
            continue
        ints = np.frombuffer(tile.raw, '<i2', len(tri)*9, at).reshape(-1, 3, 3).copy()
        for t in np.nonzero(whole)[0]:
            for v in range(3):
                x, _, z = tri[t, v]
                s = line.project(Point(x, z))
                before.append(tri[t, v, 1])
                ints[t, v, 1] = int(round(float(np.interp(s, stations, levels))*100))
                moved += 1
        tile.raw[at:at + ints.nbytes] = ints.tobytes()
        tile.path.write_bytes(gzip.compress(bytes(tile.raw), compresslevel=5, mtime=0))
        tile.entry['bytes'] = tile.path.stat().st_size
    if not moved:
        raise ValueError(f'No deck triangles found for way {entry["way"]}')
    return dict(way=entry['way'], vertices=moved,
                before=(round(min(before), 2), round(max(before), 2)),
                after=(round(float(levels.min()), 2), round(float(levels.max()), 2)),
                ends=tuple(round(e, 2) for e in ends))


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('world', type=Path)
    args = parser.parse_args()
    manifest_path = args.world/'manifest.json'
    text = manifest_path.read_text()
    manifest = json.loads(text)
    before = {chunk['file']: chunk['bytes'] for chunk in manifest['chunks']}
    wanted = {entry['way'] for entry in json.loads(SPEC.read_text())}
    osm = {el['id']: el for el in load_osm() if el['type'] == 'way' and el['id'] in wanted}
    for entry in json.loads(SPEC.read_text()):
        print(land(args.world, manifest, entry, osm))
    # Patch only the changed byte counts so the rest of the manifest stays byte-identical.
    for chunk in manifest['chunks']:
        if chunk['bytes'] != before[chunk['file']]:
            old = f'"file":"{chunk["file"]}","bytes":{before[chunk["file"]]}'
            if text.count(old) != 1:
                raise ValueError(f'Cannot locate {chunk["file"]} in the manifest')
            text = text.replace(old, f'"file":"{chunk["file"]}","bytes":{chunk["bytes"]}')
    manifest_path.write_text(text)


if __name__ == '__main__':
    main()
