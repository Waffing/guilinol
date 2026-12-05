"""Clear street furniture out of passages (IDOK-795/689, moved from web/src/nanzhou-bridge.ts and minzu-underpass.ts).

Fix step for pipeline/fixes/street-clearance.json:

    uv run --locked python pipeline/fixes.py apply WORLD_DIR --only street-clearance

Place params (world metres):
- `frame`: `origin`, unit vectors `u` (along) and `n` (across), and `skew`.
  A point d = p - origin has v = d·n and s = d·u - skew*v.
- `boxes`: open ranges `s: [lo, hi]` and `v: [lo, hi]`.
- `margins`: street lists to clear (GL04 street JSON index → metres the s
  range grows by on both ends). Lists 1 and 7 hold items whose position is
  items[0..1], list 9 (decor) items[1..2], all tile-local decimetres.
An item inside any box is removed. A second run removes nothing.
"""
from pathlib import Path

import tile_json

OFFSET = {1: 0, 7: 0, 9: 1}


def inside(x, z, p, margin):
    f = p['frame']
    dx, dz = x - f['origin'][0], z - f['origin'][1]
    v = dx*f['n'][0] + dz*f['n'][1]
    s = dx*f['u'][0] + dz*f['u'][1] - f['skew']*v
    return any(b['s'][0] - margin < s < b['s'][1] + margin and b['v'][0] < v < b['v'][1] for b in p['boxes'])


def clear(items, offset, tile_x, tile_z, p, margin):
    return [item for item in items
            if not inside(tile_x + item[offset]/10, tile_z + item[offset+1]/10, p, margin)]


def apply(world, fix):
    """Fix step for fixes/street-clearance.json (see pipeline/fixes.py)."""
    world = Path(world)
    removed = 0
    for place in fix['places']:
        p = place['params']
        for name in place['tiles']:
            path = world/f'{name}.glc'
            data, start, size, collision = tile_json.read(path)
            col, row = (int(v) for v in name.split('_'))
            tile_x, tile_z = col*256 - 26880, row*256 - 9984
            streets, before = collision[1], 0
            for key, margin in p['margins'].items():
                index = int(key)
                if len(streets) > index and streets[index]:
                    kept = clear(streets[index], OFFSET[index], tile_x, tile_z, p, margin)
                    before += len(streets[index]) - len(kept)
                    streets[index] = kept
            if before:
                tile_json.write(path, data, start, size, collision)
                removed += before
    return f'{removed} street items cleared'
