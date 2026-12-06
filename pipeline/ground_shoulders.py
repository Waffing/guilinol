"""Bake the 人民路 / 王城 shoulder grading into the pack (IDOK-1056, moved out of web/src/world.ts).

Fix step for pipeline/fixes/ground-shoulders.json:

    uv run --locked python pipeline/fixes.py apply WORLD_DIR --only ground-shoulders

world.ts used to run `gradeRenminShoulder` (102_40: the ground in front of three 人民路 frontage buildings is
lowered to the building base, and the road control surface, street section 5, with it) and
`gradeWangchengShoulder` (102_38, 103_38: the sunken ground south of 解放东路 at 王城 is lifted to the road
profile) on every decode. The grading stays the client's TypeScript, run by pipeline/ground_shoulders.mjs under
Node >= 22.6, so the pack gets the same terrain (dm), underlay (dm) and control surface (mm) bit for bit.

Trees: forest.ts moved each tree root on these tiles onto the graded ground (`treeGroundGrade().rootHeight`),
which needs the grid before grading. The corrected root height is written back into the tile's `.trees` y
instead (dm, so at most 5 cm from the old float). The client skips both when bakedFixes has `ground-shoulders`.
"""
import gzip
import json
import shutil
import struct
import subprocess
from pathlib import Path

import numpy as np

import tile_json

RUNNER = Path(__file__).with_name('ground_shoulders.mjs')
FIELD = 4225 * 2  # one 65 x 65 int16 grid
# Tile origins the client graded (isRenminTile / isWangchengTerrainTile in web/src/ground-repair.ts).
TILES = {'102_40': (-768, 256), '102_38': (-768, -256), '103_38': (-512, -256)}


def _node():
    node = shutil.which('node')
    if not node:
        raise SystemExit('ground-shoulders needs Node >= 22.6 on PATH')
    major, minor = map(int, subprocess.check_output([node, '-p', 'process.versions.node'], text=True).split('.')[:2])
    if (major, minor) < (22, 6):
        raise SystemExit(f'ground-shoulders needs Node >= 22.6, found {major}.{minor}')
    return node


def _layout(data):
    vertices, indices, collision, image, deck = struct.unpack_from('<5I', data, 4)
    tail = 24 + 2*FIELD + 9*vertices + 4*indices + collision + image + 18*deck
    extra = len(data) - tail
    if data[:4] != b'GL04' or extra not in (0, FIELD):
        raise SystemExit('invalid GL04 tile')
    return tail if extra else None


def _grid(data, offset):
    return np.frombuffer(data, '<i2', 4225, offset).tolist()


def apply(world, fix):
    world = Path(world)
    payload, read = [], {}
    for name, origin in TILES.items():
        path = world/f'{name}.glc'
        if not path.exists():
            continue
        data, start, size, collision = tile_json.read(path)
        underlay_at = _layout(data)
        trees_path = world/f'{name}.trees'
        rec = (np.frombuffer(gzip.decompress(trees_path.read_bytes()), np.uint8).reshape(-1, 12).copy()
               if trees_path.exists() else np.zeros((0, 12), np.uint8))
        xs, zs, ys = (rec[:, k:k+2].copy().view('<u2' if k < 4 else '<i2')[:, 0] for k in (0, 2, 4))
        streets = collision[1]
        payload.append({'tile': name, 'origin': origin, 'terrain': _grid(data, 24), 'water': _grid(data, 24 + FIELD),
                        'underlay': _grid(data, underlay_at) if underlay_at else None,
                        'ctrl': streets[5] if len(streets) > 5 else None, 'buildings': collision[0],
                        'trees': [[int(x), int(z), int(y)] for x, z, y in zip(xs, zs, ys)]})
        read[name] = (path, data, start, size, collision, underlay_at, trees_path, rec)
    lines = ''.join(json.dumps(p, separators=(',', ':')) + '\n' for p in payload)
    out = subprocess.run([_node(), str(RUNNER)], input=lines, capture_output=True, text=True, check=False)
    if out.returncode:
        raise SystemExit(f'ground_shoulders.mjs failed:\n{out.stderr[-2000:]}')
    tiles = cells = moved = 0
    for result in map(json.loads, filter(None, out.stdout.splitlines())):
        if not result['graded']:
            continue
        path, data, start, size, collision, underlay_at, trees_path, rec = read[result['tile']]
        data = bytearray(data)
        terrain = np.asarray(result['terrain'], '<i2')
        cells += int((np.frombuffer(bytes(data[24:24+FIELD]), '<i2') != terrain).sum())
        data[24:24+FIELD] = terrain.tobytes()
        if underlay_at:
            underlay = np.asarray(result['underlay'], '<i2')
            cells += int((np.frombuffer(bytes(data[underlay_at:underlay_at+FIELD]), '<i2') != underlay).sum())
            data[underlay_at:underlay_at+FIELD] = underlay.tobytes()
        if result['ctrl'] is not None:
            collision[1][5] = result['ctrl']
        tile_json.write(path, bytes(data), start, size, collision)
        tiles += 1
        if len(rec):
            ys = np.asarray(result['trees'], '<i2')
            old = rec[:, 4:6].copy().view('<i2')[:, 0]
            moved += int((old != ys).sum())
            rec[:, 4:6] = ys.view(np.uint8).reshape(-1, 2)
            trees_path.write_bytes(gzip.compress(rec.tobytes(), mtime=0))
    return f'{tiles} tiles graded, {cells} grid cells changed, {moved} tree roots moved'
