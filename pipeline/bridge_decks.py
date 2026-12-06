"""Bake the bridge deck repair into the pack (IDOK-1056, moved out of web/src/world.ts).

Fix step for pipeline/fixes/worker-7-bridge-decks.json:

    uv run --locked python pipeline/fixes.py apply WORLD_DIR --only worker-7-bridge-decks

world.ts ran `repairBridgeDeck` (web/src/ground-repair.ts) on every tile with a deck while decoding it:
parallel decks over water are stitched together and hanging abutments are extended onto the bank or road.
The repair only appends triangles. It stays the client's TypeScript, run by pipeline/bridge_decks.mjs under
Node >= 22.6 on the same ground the client built (underlay with stitched edges, 阳桥 channel, rail cuts).

The appended triangles go into collision element 8, `[added, thin]`: `added` is chunk-local cm, 9 numbers per
triangle (the deck section's precision, so at most 5 mm from the old float), `thin` indexes into `added`. The
deck section itself is unchanged, because the street worker and the other deck patches read the deck as
published. Missing collision elements 2-7 are padded with `[]`. The fix sorts after the street-worker fixes and
`ground-shoulders` because the repair reads the repaired street section 0, the road control surface and the
graded ground.
"""
import json
import shutil
import struct
import subprocess
from pathlib import Path

import numpy as np

import tile_json

RUNNER = Path(__file__).with_name('bridge_decks.mjs')
FIELD = 4225 * 2
REPAIR = 8  # collision element holding [added triangles (cm), thin indices into them]


def _node():
    node = shutil.which('node')
    if not node:
        raise SystemExit('worker-7-bridge-decks needs Node >= 22.6 on PATH')
    major, minor = map(int, subprocess.check_output([node, '-p', 'process.versions.node'], text=True).split('.')[:2])
    if (major, minor) < (22, 6):
        raise SystemExit(f'worker-7-bridge-decks needs Node >= 22.6, found {major}.{minor}')
    return node


def _origin(name):
    i, j = map(int, name.split('_'))
    return [i*256 - 26880, j*256 - 9984]


def apply(world, fix):
    world = Path(world)
    baked = json.loads((world/'manifest.json').read_text()).get('bakedFixes', [])
    payload, read = [], {}
    for path in sorted(world.glob('*.glc')):
        data, start, size, collision = tile_json.read(path)
        vertices, indices, _, image, deck = struct.unpack_from('<5I', data, 4)
        if not deck:
            continue
        if len(collision) > REPAIR:
            raise SystemExit(f'{path.name}: collision already has element {REPAIR}')
        end = start + size + image
        tail = end + 18*deck
        extra = len(data) - tail
        underlay_at = tail if extra else 24
        streets = collision[1]
        payload.append({'tile': path.stem, 'origin': _origin(path.stem), 'baked': baked,
                        'underlay': np.frombuffer(data, '<i2', 4225, underlay_at).tolist(),
                        'water': np.frombuffer(data, '<i2', 4225, 24 + FIELD).tolist(),
                        'deck': np.frombuffer(data, '<i2', deck*9, end).tolist(),
                        'thin': collision[2] if len(collision) > 2 else [],
                        'paths': streets[0], 'ctrl': streets[5] if len(streets) > 5 else None,
                        'railCuts': collision[6] if len(collision) > 6 else []})
        read[path.stem] = (path, data, start, size, collision)
    lines = ''.join(json.dumps(p, separators=(',', ':')) + '\n' for p in payload)
    out = subprocess.run([_node(), str(RUNNER), str(world/'manifest.json')], input=lines, capture_output=True,
                         text=True, check=False)
    if out.returncode:
        raise SystemExit(f'bridge_decks.mjs failed:\n{out.stderr[-2000:]}')
    tiles = triangles = 0
    for result in map(json.loads, filter(None, out.stdout.splitlines())):
        if not result['added']:
            continue
        if any(not -32768 <= v <= 32767 for v in result['added']):
            raise SystemExit(f'{result["tile"]}: repaired deck outside the int16 cm range')
        path, data, start, size, collision = read[result['tile']]
        collision = collision + [[] for _ in range(REPAIR - len(collision))]
        collision.append([result['added'], result['thin']])
        tile_json.write(path, data, start, size, collision)
        tiles += 1
        triangles += len(result['added']) // 9
    return f'{tiles} of {len(payload)} deck tiles repaired, {triangles} triangles added'
