"""Bake the street-worker patches into every tile (IDOK-1052, moved out of web/src/street-worker.ts).

Fix step for the `worker-<n>-<name>` files in pipeline/fixes/, run through

    uv run --locked python pipeline/fixes.py apply WORLD_DIR --only worker-1-ground-repair

The patches themselves stay the client's TypeScript, run by pipeline/street_repair.mjs under Node >= 22.6, so
the pack gets exactly what the street worker used to compute. File names keep the worker's execution order.

- `worker-1-ground-repair`: `repairStreetPaths` (web/src/ground-repair.ts, with merge-gaps.ts): crosswalk
  U-notches collapsed, split strips bridged across crossings, bare carriageway slots filled, the 解放东路 103_38
  median rebuilt and the 南环路 99_42 merge gaps closed.
- `worker-2-corner-pits`: `findCornerPits` (web/src/corner-pits.ts): sidewalk corners bitten by junction
  clearance circles are paved, asphalt outside a rounded kerb return.
- `worker-3-side-road-mouths`: `openSideRoadMouths` (web/src/side-road-mouths.ts, places in
  side-road-mouths.json): kerbs and planter strips across 29 side-road mouths are cut and the mouth paved;
  hedges, tree pits, lamps (sections 9, 7, 1) and street trees (`.trees`, except slope trees) in the mouths go.
- `worker-4-verge-pinches`: `openVergePinches` (web/src/verge-pinches.ts): where a building squeezes the cycle
  lane shut (翠竹路 93_45) the planter strip gives way to the lane; its hedges, tree pits and trees go.
- `worker-5-outer-osmanthus`: `isOuterOsmanthus` / `isOuterOsmanthusBed` (web/src/outer-osmanthus.ts): the
  outer row of osmanthus along 解放东路 / 中山中路 sidewalks and their square beds go.
- `worker-6-lize-median`: `lizeMedian` (web/src/lize-median.ts): the 丽泽桥 central rail past the west bridgehead
  (IDOK-680) is appended to the decor (section 9) and its support line stored for the divider base level.

Street list sections written (collision JSON, second element):
- `[0]` the repaired paths, same count and order (road beds, lower and platform ranges address them by index);
- `[21]` paths the repair adds (drawn after every original path, never lowered or platform);
- `[22]` flush paths (crossing aprons drawn without kerb walls);
- `[23]` kerb edges to skip, `[x1, z1, x2, z2]` chunk-local cm (repair and corner-pit seams);
- `[24]` corner pits, `[asphalt path, sidewalk path]` each;
- `[25]` paths the side-road mouths add (cut-off strip pieces and mouth paving);
- `[26]` the strip pieces the verge pinches split off;
- `[27]` the 丽泽桥 divider support line, `[east m, south m, deck level m]` each.
Shorter lists are padded with each section's empty value. These classes have no params; `places` stays empty.
"""
import gzip
import json
import shutil
import struct
import subprocess
from pathlib import Path

import numpy as np

import tile_json

RUNNER = Path(__file__).with_name('street_repair.mjs')
ADDED, FLUSH, SKIP, PITS, MOUTHS, PINCHES, DECK_LINE = 21, 22, 23, 24, 25, 26, 27
# Empty value of each street section, as the client destructures them (defaults apply only to missing entries).
EMPTY = {5: None, 11: None, 12: None, 14: None, 15: None}  # 14, 15: the worker tests them for truthiness


def _origin(name):
    i, j = map(int, name.split('_'))
    return [i*256 - 26880, j*256 - 9984]


def _node():
    node = shutil.which('node')
    if not node:
        raise SystemExit('street-worker fixes need Node >= 22.6 on PATH')
    major, minor = map(int, subprocess.check_output([node, '-p', 'process.versions.node'], text=True).split('.')[:2])
    if (major, minor) < (22, 6):
        raise SystemExit(f'street-worker fixes need Node >= 22.6, found {major}.{minor}')
    return node


def run(stage, tiles, baked, extra=None):
    """{name: result} from the Node runner; `tiles` maps name -> street lists, `extra` name -> more input."""
    extra = extra or {}
    payload = ''.join(json.dumps({'tile': name, 'origin': _origin(name), 'streets': streets, 'baked': baked,
                                  **extra.get(name, {})}, separators=(',', ':')) + '\n'
                      for name, streets in tiles.items())
    out = subprocess.run([_node(), str(RUNNER), stage], input=payload, capture_output=True, text=True, check=False)
    if out.returncode:
        raise SystemExit(f'street_repair.mjs failed:\n{out.stderr[-2000:]}')
    results = [json.loads(line) for line in out.stdout.splitlines() if line]
    return {r['tile']: r for r in results}


def _padded(streets, last):
    lists = list(streets)
    while len(lists) <= last:
        lists.append(EMPTY.get(len(lists), []))
    return lists


def _ground_repair(streets, result):
    if result['paths'] == streets[0] and not (result['added'] or result['flush'] or result['skip']):
        return None
    lists = _padded(streets, SKIP)
    lists[0] = result['paths']
    lists[ADDED], lists[FLUSH], lists[SKIP] = result['added'], result['flush'], result['skip']
    return lists


def _corner_pits(streets, result):
    if not result['pits']:
        return None
    lists = _padded(streets, PITS)
    skip = list(lists[SKIP])
    skip += [edge for edge in result['skip'] if edge not in skip]
    lists[SKIP], lists[PITS] = skip, result['pits']
    return lists


def _side_road_mouths(streets, result):
    if 'paths' not in result:
        return None
    new = {0: result['paths'], 1: result['lamps'], 7: result['beds'], 9: result['decor']}
    if not result['mouthAdded'] and all(value == (streets[k] if k < len(streets) else []) for k, value in new.items()):
        return None
    lists = _padded(streets, MOUTHS)
    for k, value in new.items():
        lists[k] = value
    lists[MOUTHS] = result['mouthAdded']
    return lists


def _verge_pinches(streets, result):
    if 'paths' not in result:
        return None
    lists = _padded(streets, PINCHES)
    lists[0], lists[ADDED], lists[7], lists[9] = result['paths'], result['added'], result['beds'], result['decor']
    lists[PINCHES] = result['pinchAdded']
    return lists


def _outer_osmanthus(streets, result):
    if 'beds' not in result:
        return None
    lists = list(streets)
    lists[7] = result['beds']
    return lists


def _lize_median(streets, result):
    if 'line' not in result:
        return None
    lists = _padded(streets, DECK_LINE)
    lists[9], lists[DECK_LINE] = result['decor'], result['line']
    return lists


def _deck(data, start, size):
    """The tile's deck section (B x 9 int16, cm) as a list, as world.ts reads it."""
    image, triangles = struct.unpack_from('<2I', data, 16)
    at = start + size + image
    return list(struct.unpack_from(f'<{triangles*9}h', data, at))


def _tree_records(world, name):
    path = world/f'{name}.trees'
    if not path.exists():
        return path, None
    return path, np.frombuffer(gzip.decompress(path.read_bytes()), np.uint8).reshape(-1, 12)


def _tree_input(rec):
    xs = rec[:, 0:2].copy().view('<u2')[:, 0]
    zs = rec[:, 2:4].copy().view('<u2')[:, 0]
    slope = (rec[:, 10] != 0) | (rec[:, 11] != 0)
    return {'trees': [[int(x), int(z), int(s), int(k), int(p)] for x, z, s, k, p in zip(xs, zs, slope, rec[:, 6], rec[:, 7])]}


# fix name -> (runner stage, section the fix must not find filled yet, merge(streets, result) -> lists or None)
STAGES = {
    'worker-1-ground-repair': ('ground-repair', ADDED, _ground_repair),
    'worker-2-corner-pits': ('corner-pits', PITS, _corner_pits),
    'worker-3-side-road-mouths': ('side-road-mouths', MOUTHS, _side_road_mouths),
    'worker-4-verge-pinches': ('verge-pinches', PINCHES, _verge_pinches),
    'worker-5-outer-osmanthus': ('outer-osmanthus', 99, _outer_osmanthus),
    'worker-6-lize-median': ('lize-median', DECK_LINE, _lize_median),
}
# Stages that read the deck, limited to the tiles named in the fix's places.
DECK_STAGES = {'lize-median'}
TREE_STAGES = {'side-road-mouths', 'verge-pinches', 'outer-osmanthus'}


def apply(world, fix):
    stage, guard, merge = STAGES[fix['fix']]
    world = Path(world)
    baked = json.loads((world/'manifest.json').read_text()).get('bakedFixes', [])
    files = sorted(world.glob('*.glc'))
    tiles, read, extra, records = {}, {}, {}, {}
    for path in files:
        data, start, size, collision = tile_json.read(path)
        if len(collision[1]) > guard:
            raise SystemExit(f'{path.name}: street lists already have {len(collision[1])} sections')
        tiles[path.stem] = collision[1]
        read[path.stem] = (path, data, start, size, collision)
        if stage in DECK_STAGES and path.stem in {t for p in fix.get('places', []) for t in p.get('tiles', [])}:
            extra[path.stem] = {'deck': _deck(data, start, size)}
        if stage in TREE_STAGES:
            records[path.stem] = _tree_records(world, path.stem)
            if records[path.stem][1] is not None:
                extra[path.stem] = _tree_input(records[path.stem][1])
    results = run(stage, tiles, baked, extra)
    changed = trees = 0
    for name, (tree_path, rec) in records.items():
        drop = results[name].get('dropTrees') or []
        if drop:
            keep = np.ones(len(rec), bool)
            keep[drop] = False
            tree_path.write_bytes(gzip.compress(rec[keep].tobytes(), mtime=0))
            trees += len(drop)
    for name, (path, data, start, size, collision) in read.items():
        lists = merge(collision[1], results[name])
        if lists is None:
            continue
        collision[1] = lists
        tile_json.write(path, data, start, size, collision)
        changed += 1
    return f'{changed} of {len(files)} tiles changed' + (f', {trees} trees removed' if stage in TREE_STAGES else '')
