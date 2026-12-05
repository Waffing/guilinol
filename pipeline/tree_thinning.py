"""Thin street trees by crown spacing (IDOK-812, moved from web/src/tree-thinning.ts).

Fix step for pipeline/fixes/tree-thinning.json:

    uv run --locked python pipeline/fixes.py apply WORLD_DIR --only tree-thinning

Params: `crown` crown radius (m) at scale 1 per species id; `crownGap` least
trunk distance as a share of the two crown radii added up; `keep` JSON of OSM
trees that always stand ([radius, x, z] or [radius, x1, z1, x2, z2, ...] in
world metres); `bedReach` (m) how close a street tree pit (street list 7,
[eastDm, southDm, ...]) must be to a dropped tree to go with it;
`outerOsmanthus` road centre lines and distance band of the wrong outer
osmanthus row, which thinning leaves to the client's own filter.

Per tile, trees on slopes (normal bytes set) and the outer osmanthus row are
not candidates. Trees inside a keep entry stand first; the rest are visited in
bake order and dropped when their crown reaches deeper than `crownGap` into a
standing one. Dropped records are removed from `<tile>.trees` and their pits
from the tile's list 7. Thinning is not idempotent by nature (a thinned tile
thins again), so the step relies on the bakedFixes marker.
"""
import gzip
import json
import math
from pathlib import Path

import numpy as np

import tile_json

ROOT = Path(__file__).resolve().parent.parent
TILE, RECORD = 256, 12


def _nearest_distance(x, z, roads):
    best = math.inf
    for path in roads:
        for i in range(0, len(path) - 3, 2):
            ax, az = path[i], path[i+1]
            dx, dz = path[i+2] - ax, path[i+3] - az
            norm = dx*dx + dz*dz
            t = min(1, max(0, ((x - ax)*dx + (z - az)*dz)/norm))
            d = math.hypot(x - ax - t*dx, z - az - t*dz)
            if d < best:
                best = d
    return best


def outer_osmanthus(x, z, kind, scale, cfg):
    lo, hi = cfg['band']
    box = cfg['box']
    if kind != 2 or scale < 92 or scale > 106 or not (box[0] <= x <= box[2] and box[1] <= z <= box[3]):
        return False
    d = _nearest_distance(x, z, cfg['roads'])
    return lo <= d <= hi


def kept_near(keep, left, top):
    out = []
    for row in keep:
        r, xs, zs = row[0], row[1::2], row[2::2]
        if max(xs) + r >= left and min(xs) - r <= left + TILE and max(zs) + r >= top and min(zs) - r <= top + TILE:
            out.append(row)
    return out


def within(row, x, z):
    limit = row[0]**2
    if len(row) == 3:
        return (x - row[1])**2 + (z - row[2])**2 <= limit
    for i in range(1, len(row) - 3, 2):
        dx, dz = row[i+2] - row[i], row[i+3] - row[i+1]
        t = min(1, max(0, ((x - row[i])*dx + (z - row[i+1])*dz)/(dx*dx + dz*dz or 1)))
        if (x - row[i] - t*dx)**2 + (z - row[i+1] - t*dz)**2 <= limit:
            return True
    return False


def thin(raw, left, top, params, keep):
    """One flag per tree record of an inflated .trees payload: True = drop."""
    rec = np.frombuffer(raw, np.dtype([('x', '<u2'), ('z', '<u2'), ('y', '<i2'), ('kind', 'u1'), ('scale', 'u1'),
                                       ('yaw', 'u1'), ('seed', 'u1'), ('nx', 'i1'), ('nz', 'i1')]))
    count = len(rec)
    dropped = np.zeros(count, bool)
    crown, gap = params['crown'], params['crownGap']
    near = kept_near(keep, left, top)
    xs = [left + int(v)/100 for v in rec['x']]
    zs = [top + int(v)/100 for v in rec['z']]
    rs = [(crown[k] if k < len(crown) else crown[0]) * int(s) / 100 for k, s in zip(rec['kind'], rec['scale'])]
    sx, sz, sr = np.empty(count), np.empty(count), np.empty(count)
    n, rest = 0, []
    for i in range(count):
        if rec['nx'][i] or rec['nz'][i]:
            continue
        x, z = xs[i], zs[i]
        if outer_osmanthus(x, z, int(rec['kind'][i]), int(rec['scale'][i]), params['outerOsmanthus']):
            continue
        if any(within(row, x, z) for row in near):
            sx[n], sz[n], sr[n] = x, z, rs[i]
            n += 1
        else:
            rest.append(i)
    for i in rest:
        x, z, r = xs[i], zs[i], rs[i]
        if n and np.any((sx[:n] - x)**2 + (sz[:n] - z)**2 < (gap*(sr[:n] + r))**2):
            dropped[i] = True
            continue
        sx[n], sz[n], sr[n] = x, z, r
        n += 1
    return rec, dropped


def apply(world, fix):
    """Fix step for fixes/tree-thinning.json (see pipeline/fixes.py)."""
    world = Path(world)
    params = dict(fix['params'])
    cfg = dict(params['outerOsmanthus'])
    lo, hi = cfg['band']
    xs = [v for road in cfg['roads'] for v in road[0::2]]
    zs = [v for road in cfg['roads'] for v in road[1::2]]
    cfg['box'] = (min(xs) - hi, min(zs) - hi, max(xs) + hi, max(zs) + hi)
    params['outerOsmanthus'] = cfg
    keep = json.loads((ROOT/params['keep']).read_text())
    reach = params['bedReach']
    manifest = json.loads((world/'manifest.json').read_text())
    trees = beds = 0
    for chunk in manifest['chunks']:
        tree_path = world/chunk['file'].replace('.glc', '.trees')
        if not tree_path.exists():
            continue
        raw = gzip.decompress(tree_path.read_bytes())
        if not raw:
            continue
        rec, dropped = thin(raw, chunk['x'], chunk['z'], params, keep)
        if not dropped.any():
            continue
        tree_path.write_bytes(gzip.compress(rec[~dropped].tobytes(), mtime=0))
        trees += int(dropped.sum())
        path = world/chunk['file']
        data, start, size, collision = tile_json.read(path)
        streets = collision[1]
        if len(streets) > 7 and streets[7]:
            gone = np.flatnonzero(dropped)
            dx, dz = rec['x'][gone].astype(np.int64), rec['z'][gone].astype(np.int64)

            def keep_bed(bed):
                east, south = bed[0], bed[1]
                return not np.any((np.abs(dx/10 - east) <= reach) & (np.abs(dz/10 - south) <= reach))
            kept = [bed for bed in streets[7] if keep_bed(bed)]
            if len(kept) != len(streets[7]):
                beds += len(streets[7]) - len(kept)
                streets[7] = kept
                tile_json.write(path, data, start, size, collision)
    return f'{trees} trees and {beds} tree pits thinned'
