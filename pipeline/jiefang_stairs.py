"""Drop Jiefang Bridge leftovers from the frozen tiles (IDOK-625/804, moved from web/src/jiefang-stairs.ts).

Fix step for pipeline/fixes/jiefang-stairs.json:

    uv run --locked python pipeline/fixes.py apply WORLD_DIR --only jiefang-stairs

Place params:
- `footways`: footway rings (path kind 1, no holes) to remove, each given by
  its exact bounds [minX, minZ, maxX, maxZ] in tile-local centimetres. Only
  paths before the lower-road block (street list 11) are considered, and that
  block's start index moves down by the number removed.
- `slabs`: flat deck pieces (GL04 segment 10) to remove: every corner within
  3 cm of `level` (m) and strictly inside `min`/`max` (world x, z in metres).
  The deck's thin and asphalt face lists (collision JSON items 2, 3) are
  renumbered to the kept faces.
Matches are exact, so a second run removes nothing.
"""
import struct
from pathlib import Path

import numpy as np

import tile_json


def drop_footways(paths, lower, footways):
    wanted = {tuple(b) for b in footways}
    removed = 0
    for index in range(len(paths)-1, -1, -1):
        path = paths[index]
        kind, shell, holes = path[0], path[1] if len(path) > 1 else None, path[2:]
        if kind != 1 or not shell or holes or (lower and index >= lower[0]):
            continue
        xs, zs = [p[0] for p in shell], [p[1] for p in shell]
        if (min(xs), min(zs), max(xs), max(zs)) not in wanted:
            continue
        del paths[index]
        removed += 1
    if lower:
        lower[0] -= removed
    return removed


def drop_slabs(tri, tile_x, slabs):
    """Indices of deck triangles to keep. `tri` is (n, 3, 3) tile-local metres as float32, like the
    client's deck; comparisons run in float64 as in JavaScript."""
    tri = tri.astype(np.float64)
    keep = np.ones(len(tri), bool)
    for slab in slabs:
        x, y, z = tri[:, :, 0] + tile_x, tri[:, :, 1], tri[:, :, 2]
        inside = ((np.abs(y - slab['level']) < .03)
                  & (x > slab['min'][0]) & (x < slab['max'][0]) & (z > slab['min'][1]) & (z < slab['max'][1]))
        keep &= ~inside.all(axis=1)
    return np.flatnonzero(keep)


def apply(world, fix):
    """Fix step for fixes/jiefang-stairs.json (see pipeline/fixes.py)."""
    world = Path(world)
    footways = slabs = 0
    for place in fix['places']:
        params = place['params']
        for name in place['tiles']:
            path = world/f'{name}.glc'
            data, start, size, collision = tile_json.read(path)
            streets = collision[1]
            lower = streets[11] if len(streets) > 11 else None
            removed = drop_footways(streets[0], lower, params.get('footways', []))
            dropped = 0
            if params.get('slabs'):
                manifest_x = int(name.split('_')[0])*256 - 26880
                vertices, indices, json_size, image, decks = struct.unpack_from('<5I', data, 4)
                at = start + size + image
                raw = np.frombuffer(data, '<i2', decks*9, at)
                tri = (raw.astype(np.float64)/100).astype(np.float32).reshape(decks, 3, 3)
                kept = drop_slabs(tri, manifest_x, params['slabs'])
                dropped = decks - len(kept)
                if dropped:
                    remap = {int(old): new for new, old in enumerate(kept)}
                    for item in (2, 3):
                        if len(collision) > item and collision[item]:
                            collision[item] = [remap[i] for i in collision[item] if i in remap]
                    deck = raw.reshape(decks, 9)[kept].astype('<i2').tobytes()
                    data = (data[:20] + struct.pack('<I', len(kept)) + data[24:at] + deck + data[at+decks*18:])
            if removed or dropped:
                tile_json.write(path, data, start, size, collision)
                footways, slabs = footways + removed, slabs + dropped
    return f'{footways} footways, {slabs} slab triangles removed'
