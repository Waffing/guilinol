"""Bake the 阳桥 deck into the pack (IDOK-1077, moved out of web/src/yangqiao-deck.ts).

Fix step for pipeline/fixes/worker-9-yangqiao-deck.json:

    uv run --locked python pipeline/fixes.py apply WORLD_DIR --only worker-9-yangqiao-deck

world.ts rebuilt the deck of 100_40 and 101_40 while decoding them: the published deck (section 10 plus the
bridge deck repair, collision element 8) is cut away inside the bridge outline and the graded deck from
pipeline/data/landmarks/yangqiao-grade.json is added. That half stays the client's TypeScript
(web/src/yangqiao-grade.ts), run by pipeline/yangqiao_deck.mjs under Node >= 22.6.

The whole resulting deck goes into collision element 9, `[deck, thin, asphalt, pavedTops, flushEnds]`: `deck` is
chunk-local metres, 9 numbers per triangle, each the shortest decimal of the client's float32 (bit-exact), the
other four are triangle indices (`flushEnds` vertex offsets) into it. Section 10 and element 8 stay as they are,
because the street worker and the other deck patches read them. `approachDecor` (street furniture of kind 1 on
the bridge lanes) is applied to street section 9 here as well.

Not baked (C class, see docs/landmark-pipeline.md): the river channel (`openYangqiaoChannel`), because the street
worker samples the ground before the cut and baking it moves the streets of 100_40 by up to 0.46 m outside the
bridge; and the street half (cutting the worker's sidewalk/road/paving soups, the walk paving, the south inlay),
because it edits the street worker's output triangles.
"""
import json
import shutil
import struct
import subprocess
from pathlib import Path

import numpy as np

import tile_json

RUNNER = Path(__file__).with_name('yangqiao_deck.mjs')
TILES = ('100_40', '101_40')
REPAIR, BAKE = 8, 9  # collision elements: bridge deck repair, the 阳桥 deck


def _node():
    node = shutil.which('node')
    if not node:
        raise SystemExit('worker-9-yangqiao-deck needs Node >= 22.6 on PATH')
    major, minor = map(int, subprocess.check_output([node, '-p', 'process.versions.node'], text=True).split('.')[:2])
    if (major, minor) < (22, 6):
        raise SystemExit(f'worker-9-yangqiao-deck needs Node >= 22.6, found {major}.{minor}')
    return node


def _origin(name):
    i, j = map(int, name.split('_'))
    return [i*256 - 26880, j*256 - 9984]


def apply(world, fix):
    world = Path(world)
    baked = json.loads((world/'manifest.json').read_text()).get('bakedFixes', [])
    if 'worker-7-bridge-decks' not in baked:
        raise SystemExit('worker-9-yangqiao-deck reads collision element 8; bake worker-7-bridge-decks first')
    payload, read = [], {}
    for name in TILES:
        path = world/f'{name}.glc'
        if not path.exists():
            continue
        data, start, size, collision = tile_json.read(path)
        vertices, indices, _, image, deck = struct.unpack_from('<5I', data, 4)
        if len(collision) > BAKE:
            raise SystemExit(f'{name}: collision already has element {BAKE}')
        end = start + size + image
        streets = collision[1]
        payload.append({'tile': name, 'origin': _origin(name),
                        'deck': np.frombuffer(data, '<i2', deck*9, end).tolist(),
                        'repair': collision[REPAIR] if len(collision) > REPAIR else None,
                        'thin': collision[2] if len(collision) > 2 else [],
                        'asphalt': collision[3] if len(collision) > 3 else [],
                        'decor': streets[9] if len(streets) > 9 else None})
        read[name] = (path, data, start, size, collision)
    lines = ''.join(json.dumps(p, separators=(',', ':')) + '\n' for p in payload)
    out = subprocess.run([_node(), str(RUNNER)], input=lines, capture_output=True, text=True, check=False)
    if out.returncode:
        raise SystemExit(f'yangqiao_deck.mjs failed:\n{out.stderr[-2000:]}')
    notes = []
    for result in map(json.loads, filter(None, out.stdout.splitlines())):
        path, data, start, size, collision = read[result['tile']]
        collision = collision + [[] for _ in range(REPAIR - len(collision))]
        if len(collision) == REPAIR:
            collision.append([[], []])
        collision.append(result['bake'])
        dropped = 0
        if result['decor'] is not None:
            dropped = len(collision[1][9]) - len(result['decor'])
            collision[1][9] = result['decor']
        tile_json.write(path, data, start, size, collision)
        notes.append(f'{result["tile"]} {len(result["bake"][0]) // 9} deck triangles, {dropped} decor dropped')
    return '; '.join(notes) or 'no 阳桥 tiles in this world'
