"""Close rectangular bites in baked verges and cycle lanes (IDOK-698, moved from web/src/verge-notches.ts).

Fix step for pipeline/fixes/verge-notches.json, run through

    uv run --locked python pipeline/fixes.py apply WORLD_DIR --only verge-notches

Place params, all in chunk-local centimetres of the tile named in `tiles`:
- `ends`: the two outer corners of the bite, still on the verge's outer edge.
- `verge`, `cycle`: the vertices that push the bite into the verge (path kind 4)
  and the cycle lane (kind 5); they are removed from those rings, which leaves
  one straight edge between the two ends.
- `hedge`: start and end of the hedge row across the bite; hedge decor
  (kind 5, 4 m pieces) is added there unless a row already crosses it.
Both rings must show the bite (within 15 cm), otherwise the tile is left alone,
so a second run changes nothing.
"""
import gzip
import json
import math
import struct
from pathlib import Path

TOLERANCE = 15     # cm
HEDGE_SPAN = 400   # cm per hedge piece
VERGE, CYCLE, HEDGE = 4, 5, 5


def _round(value):
    """JavaScript Math.round, so decor matches what the client used to add."""
    return math.floor(value + 0.5)


def _near(a, b):
    return math.hypot(a[0]-b[0], a[1]-b[1]) <= TOLERANCE


def _matches(ring, points):
    return all(any(_near(p, q) for q in ring) for p in points)


def _without(ring, points):
    return [q for q in ring if not any(_near(p, q) for p in points)]


def close(paths, decor, notch):
    """(paths, decor, changed) with one bite closed; inputs are the decoded street lists."""
    def has_bite(path, drop):
        return len(path) > 1 and bool(path[1]) and _matches(path[1], [*notch['ends'], *drop])
    verge = next((i for i, p in enumerate(paths) if p[0] == VERGE and has_bite(p, notch['verge'])), -1)
    cycle = next((i for i, p in enumerate(paths) if p[0] == CYCLE and has_bite(p, notch['cycle'])), -1)
    # Closing one side alone would overlap or leave a slit.
    if verge < 0 or cycle < 0:
        return paths, decor, False
    paths = [([VERGE, _without(p[1], notch['verge']), *p[2:]] if i == verge
              else [CYCLE, _without(p[1], notch['cycle']), *p[2:]] if i == cycle else p)
             for i, p in enumerate(paths)]
    (ax, az), (bx, bz) = notch['hedge']
    dx, dz = bx-ax, bz-az
    length = math.hypot(dx, dz)

    def crosses(row):
        kind, x, z = row[:3]
        t = ((x*10-ax)*dx + (z*10-az)*dz) / (length*length)
        return kind == HEDGE and 0 < t < 1 and abs((x*10-ax)*dz - (z*10-az)*dx)/length < 100
    if decor is not None and not any(crosses(row) for row in decor):
        count = math.ceil(length/HEDGE_SPAN)
        heading = _round(math.atan2(-dz, -dx)*100)
        decor = list(decor)
        for k in range(count):
            t = (k+.5)/count
            decor.append([HEDGE, _round((ax+dx*t)/10), _round((az+dz*t)/10), heading, _round(length/count/10)])
    return paths, decor, True


def _tile_key(name):
    col, row = name.split('_')
    return int(col), int(row)


def apply(world, fix):
    """Fix step for fixes/verge-notches.json (see pipeline/fixes.py)."""
    world = Path(world)
    closed = 0
    for place in fix['places']:
        for tile in place['tiles']:
            path = world/f'{tile}.glc'
            data = gzip.decompress(path.read_bytes())
            vertices, indices, size = struct.unpack_from('<3I', data, 4)
            start = 24 + 16900 + 9*vertices + 4*indices
            collision = json.loads(data[start:start+size])
            streets = collision[1]
            decor = streets[9] if len(streets) > 9 else None
            paths, decor, changed = close(streets[0], decor, place['params'])
            if not changed:
                continue
            streets[0] = paths
            if decor is not None:
                streets[9] = decor
            packed = json.dumps(collision, separators=(',', ':')).encode()
            path.write_bytes(gzip.compress(data[:12] + struct.pack('<I', len(packed)) + data[16:start]
                                           + packed + data[start+size:], compresslevel=5, mtime=0))
            closed += 1
    _patch_bytes(world)
    return f'{closed} bites closed'


def _patch_bytes(world):
    from block_lifts import patch_bytes
    manifest = json.loads((world/'manifest.json').read_text())
    before = {c['file']: c['bytes'] for c in manifest['chunks']}
    for chunk in manifest['chunks']:
        chunk['bytes'] = (world/chunk['file']).stat().st_size
    patch_bytes(world, manifest, before)
