"""Remove generic trees from places that a landmark, bridge deck or storefront now occupies (IDOK-931).

Moved from the place filters in web/src/forest.ts (ximen-bridge, xinyi-bridge,
nanzhou-bridge, zhongshan-north, guilin-seventeen and two storefront boxes).
Fix step for pipeline/fixes/tree-removals.json:

    uv run --locked python pipeline/fixes.py apply WORLD_DIR --only tree-removals

Every place is a Polygon in world metres. A tree record (`<tile>.trees`) whose
trunk lies inside is removed. Slope trees (normal bytes set) are left alone:
the client shifts some of them along Yueya Hill before it filters, so it keeps
filtering those itself. Runs after tree-thinning (file-name order), like the
client did. A second run finds nothing to remove.
"""
import gzip
import json
from pathlib import Path

import numpy as np


def _inside(x, z, ring):
    hit, j = False, len(ring) - 1
    for i in range(len(ring)):
        ax, az = ring[i]
        bx, bz = ring[j]
        if (az > z) != (bz > z) and x < (bx - ax)*(z - az)/(bz - az) + ax:
            hit = not hit
        j = i
    return hit


def apply(world, fix):
    """Fix step for fixes/tree-removals.json (see pipeline/fixes.py)."""
    world = Path(world)
    rings = [place['geometry']['coordinates'][0] for place in fix['places']]
    boxes = [(min(p[0] for p in r), min(p[1] for p in r), max(p[0] for p in r), max(p[1] for p in r)) for r in rings]
    manifest = json.loads((world/'manifest.json').read_text())
    removed = 0
    for chunk in manifest['chunks']:
        left, top = chunk['x'], chunk['z']
        hits = [r for r, b in zip(rings, boxes) if b[2] >= left and b[0] <= left + 256 and b[3] >= top and b[1] <= top + 256]
        if not hits:
            continue
        tree_path = world/chunk['file'].replace('.glc', '.trees')
        if not tree_path.exists():
            continue
        raw = gzip.decompress(tree_path.read_bytes())
        rec = np.frombuffer(raw, np.uint8).reshape(-1, 12)
        xs = rec[:, 0:2].copy().view('<u2')[:, 0]
        zs = rec[:, 2:4].copy().view('<u2')[:, 0]
        slope = (rec[:, 10] != 0) | (rec[:, 11] != 0)
        drop = np.array([not slope[i] and any(_inside(left + int(xs[i])/100, top + int(zs[i])/100, r) for r in hits)
                         for i in range(len(rec))], bool)
        if drop.any():
            tree_path.write_bytes(gzip.compress(rec[~drop].tobytes(), mtime=0))
            removed += int(drop.sum())
    return f'{removed} trees removed'
