"""Pave the four Shizijie corners (IDOK-701, moved from web/src/shizijie-kerb.ts widenShizijieCorners).

Fix step for pipeline/fixes/shizijie-corners.json:

    uv run --locked python pipeline/fixes.py apply WORLD_DIR --only shizijie-corners

Place params: `origin` Shizijie-local frame origin and `tile` chunk corner
(world metres); `source` the JSON written by pipeline/shizijie_kerb.py with
`cuts` (corner areas), `pave`, `road` and `verge` shapes in Shizijie-local
metres. Cycle-lane and verge stubs (path kinds 5, 4) whose centroid lies in a
corner become pavement (kind 1) in place, and are dropped from the chunk's
`roadbeds` in the manifest (road beds address paths by index); the paving,
road and verge shapes are appended. The appended pavement is the marker for a
second run, which then changes nothing.
"""
import json
import math
from pathlib import Path

import tile_json

ROOT = Path(__file__).resolve().parent.parent


def _round(value):
    return math.floor(value + 0.5)


def _inside(x, z, ring):
    hit, j = False, len(ring) - 1
    for i in range(len(ring)):
        ax, az = ring[i]
        bx, bz = ring[j]
        if (az > z) != (bz > z) and x < (bx - ax)*(z - az)/(bz - az) + ax:
            hit = not hit
        j = i
    return hit


def widen(paths, kerb, origin, tile):
    dx, dz = origin[0] - tile[0], origin[1] - tile[1]

    def stub(path):
        kind, ring = path[0], path[1] if len(path) > 1 else None
        if kind not in (4, 5) or not ring:
            return False
        x = z = 0
        for p in ring:
            x += p[0]
            z += p[1]
        x, z = x/len(ring)/100 - dx, z/len(ring)/100 - dz
        return any(_inside(x, z, corner) for corner in kerb['cuts'])

    def local(kind, shape):
        return [kind, *[[[_round((x + dx)*100), _round((z + dz)*100)] for x, z in ring] for ring in shape]]
    stubs, out = set(), []
    for index, path in enumerate(paths):
        if stub(path):
            stubs.add(index)
            out.append([1, *path[1:]])
        else:
            out.append(path)
    added = ([local(1, s) for s in kerb['pave']] + [local(0, s) for s in kerb['road']]
             + [local(4, s) for s in kerb['verge']])
    return out + added, stubs, added


def apply(world, fix):
    """Fix step for fixes/shizijie-corners.json (see pipeline/fixes.py)."""
    world = Path(world)
    done = 0
    for place in fix['places']:
        p = place['params']
        kerb = json.loads((ROOT/p['source']).read_text())
        for name in place['tiles']:
            path = world/f'{name}.glc'
            data, start, size, collision = tile_json.read(path)
            paths = collision[1][0]
            _, _, added = widen([], kerb, p['origin'], p['tile'])
            if len(paths) >= len(added) and paths[-len(added):] == added:
                continue
            collision[1][0], stubs, _ = widen(paths, kerb, p['origin'], p['tile'])
            tile_json.write(path, data, start, size, collision)
            if stubs:
                drop_roadbeds(world, f'{name}.glc', stubs)
            done += 1
    return f'{done} tiles paved'


def drop_roadbeds(world, file, stubs):
    """Remove `stubs` from the chunk's roadbeds, leaving the rest of the manifest byte-identical."""
    manifest_path = world/'manifest.json'
    text = manifest_path.read_text()
    chunk = next(c for c in json.loads(text)['chunks'] if c['file'] == file)
    old = '"roadbeds":' + json.dumps(chunk['roadbeds'], separators=(',', ':'))
    new = '"roadbeds":' + json.dumps([i for i in chunk['roadbeds'] if i not in stubs], separators=(',', ':'))
    head = text.index(f'"file":"{file}"')
    at = text.find(old, head)
    if at < 0 or at > text.find('}', head):
        raise ValueError(f'Cannot locate roadbeds of {file} in the manifest')
    manifest_path.write_text(text[:at] + new + text[at+len(old):])
