"""Mark the carriageway of slab-drawn bridges as asphalt (IDOK-683/684, moved from web/src/{ximen,xinyi}-bridge.ts).

Fix step for pipeline/fixes/bridge-asphalt.json:

    uv run --locked python pipeline/fixes.py apply WORLD_DIR --only bridge-asphalt

Place params (world metres): `origin`, unit vectors `along` / `across` of the
bridge frame; a deck face (GL04 segment 10) is asphalt when all three corners
lie within `alongRange` and |across| < `halfWidth`, and within `tolerance` of
the deck plane `level + grade * along`. Matching faces are appended, in deck
order, to the tile's asphalt face list (collision JSON item 3); faces already
listed stay, so a second run changes nothing.
"""
import struct
from pathlib import Path

import numpy as np

import tile_json


def asphalt_faces(tri, tile_x, tile_z, p):
    """Indices of deck faces on the carriageway; `tri` (n, 3, 3) float32 tile-local metres."""
    tri = tri.astype(np.float64)
    dx, dz = tri[:, :, 0] + tile_x - p['origin'][0], tri[:, :, 2] + tile_z - p['origin'][1]
    along = dx*p['along'][0] + dz*p['along'][1]
    across = dx*p['across'][0] + dz*p['across'][1]
    lo, hi = p['alongRange']
    ok = ((along > lo) & (along < hi) & (np.abs(across) < p['halfWidth'])
          & (np.abs(tri[:, :, 1] - (p['level'] + p['grade']*along)) < p['tolerance']))
    return np.flatnonzero(ok.all(axis=1))


def apply(world, fix):
    """Fix step for fixes/bridge-asphalt.json (see pipeline/fixes.py)."""
    world = Path(world)
    added = 0
    for place in fix['places']:
        for name in place['tiles']:
            path = world/f'{name}.glc'
            data, start, size, collision = tile_json.read(path)
            col, row = (int(v) for v in name.split('_'))
            tile_x, tile_z = col*256 - 26880, row*256 - 9984
            _, _, _, image, decks = struct.unpack_from('<5I', data, 4)
            raw = np.frombuffer(data, '<i2', decks*9, start + size + image)
            tri = (raw.astype(np.float64)/100).astype(np.float32).reshape(decks, 3, 3)
            while len(collision) < 4:
                collision.append([])
            current = collision[3] or []
            known = set(current)
            new = [int(i) for i in asphalt_faces(tri, tile_x, tile_z, place['params']) if int(i) not in known]
            if new:
                collision[3] = current + new
                tile_json.write(path, data, start, size, collision)
                added += len(new)
    return f'{added} deck faces marked asphalt'
