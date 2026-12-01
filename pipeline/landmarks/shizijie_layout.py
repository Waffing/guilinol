"""Channelizing islands in the bounded gaps between the rendered OSM carriageways."""
import gzip
import json
import struct
from functools import lru_cache
from pathlib import Path
import sys

import numpy as np
from shapely.geometry import Point, Polygon
from shapely.ops import unary_union

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from shizijie_kerb import patch_paths

KIOSK_CENTER = (27.45, -1.65)


@lru_cache(maxsize=1)
def _load_street_layers(landmark='shizijie', radius=150):
    world = Path(__file__).resolve().parents[2] / 'public/world'
    manifest = json.loads((world / 'manifest.json').read_text())
    origin_x, _, origin_z = next(entry['position'] for entry in manifest['landmarks'] if entry['id'] == landmark)
    layers = {k: [] for k in (0, 1, 4, 5, 6)}
    for chunk in manifest['chunks']:
        dx, dz = chunk['x'] - origin_x, chunk['z'] - origin_z
        if dx > radius or dz > radius or dx + 256 < -radius or dz + 256 < -radius:
            continue
        data = gzip.decompress((world / chunk['file']).read_bytes())
        vertices, indices, length = struct.unpack_from('<3I', data, 4)
        start = 24 + 65 * 65 * 4 + vertices * 9 + indices * 4
        for kind, *loops in patch_paths(json.loads(data[start:start + length])[1][0], (chunk['x'], chunk['z'])):
            if kind in layers:
                rings = [np.array(loop) / 100 + [dx, dz] for loop in loops]
                poly = Polygon(rings[0], rings[1:]).buffer(0)
                if not poly.is_empty:
                    layers[kind].append(poly)
    return {k: unary_union(parts) for k, parts in layers.items()}


@lru_cache(maxsize=1)
def surfaces(landmark='shizijie', radius=150):
    layers = _load_street_layers(landmark, radius)
    return layers[0], layers[1]


@lru_cache(maxsize=1)
def street_masks(landmark='shizijie', radius=150):
    """Return `(road0, all_sidewalk_1_4_6, cycle_5)` unions around Shizijie."""
    layers = _load_street_layers(landmark, radius)
    # Pavement laid over a straddling cycle strip wins: it stands 13 cm higher.
    walk = unary_union([layers[1], layers[4], layers[6]])
    return layers[0], walk, layers[5].difference(walk)


@lru_cache(maxsize=1)
def islands():
    road, sidewalk = surfaces()
    pockets = [Polygon(ring) for polygon in getattr(road, 'geoms', [road]) for ring in polygon.interiors]
    result = []
    for seed in [(-12, -18), (24, -6), (14, 25), (-29, 21)]:
        pocket, = [polygon for polygon in pockets if polygon.contains(Point(seed))]
        inset = pocket.difference(sidewalk).buffer(-.4, join_style='mitre')
        result.append(max(getattr(inset, 'geoms', [inset]), key=lambda polygon: polygon.area))
    return result
