"""Mark generic buildings left inside later landmarks as hidden (moved from web/src/legacy-hidden.ts).

Fix step for pipeline/fixes/legacy-hidden.json:

    uv run --locked python pipeline/fixes.py apply WORLD_DIR --only legacy-hidden

Downtown tiles are the frozen published core (legacy_core.py), so a landmark
modelled after the freeze still has generic buildings inside it whose walls
z-fight with the model (IDOK-727). One place per landmark; `params.landmark`
is the manifest landmark id and `params.parts` maps a tile origin "x,z"
(world metres) to `[part index, seed]` pairs, as written by
pipeline/legacy_hidden.py.

The parts are not deleted: city-upgrade overrides, `buildingColliderRings`,
hanging foundations and the packed vertex ranges are all keyed by part index,
so removing a part would shift every later index in the tile. Instead the
step lists the indices in the manifest chunk entry as `hiddenParts` (sorted
ints) and the client skips them when it draws walls and builds colliders.
Rule, as in the client: only landmarks the manifest lists, and only parts
whose seed (Building[5]) still matches. Tile files are not touched; the
manifest keeps every other byte. Runs after landmark-additions (file-name
order), which lists the late landmarks this fix depends on.
"""
import json
from pathlib import Path

from tile_json import read


def hidden_parts(world, manifest, fix):
    """{chunk file: sorted part indices} for the landmarks the manifest lists."""
    listed = {entry['id'] for entry in manifest.get('landmarks', [])}
    files = {(chunk['x'], chunk['z']): chunk['file'] for chunk in manifest['chunks']}
    wanted = {}
    for place in fix['places']:
        if place['params']['landmark'] not in listed:
            continue
        for key, parts in place['params']['parts'].items():
            x, z = map(int, key.split(','))
            wanted.setdefault(files[x, z], {}).update({index: seed for index, seed in parts})
    out = {}
    for name, parts in sorted(wanted.items()):
        buildings = read(Path(world)/name)[3][0]
        out[name] = sorted(index for index, seed in parts.items()
                           if index < len(buildings) and buildings[index][5] == seed)
    return {name: parts for name, parts in out.items() if parts}


def apply(world, fix):
    """Fix step for fixes/legacy-hidden.json (see pipeline/fixes.py)."""
    path = Path(world)/'manifest.json'
    text = path.read_text()
    manifest = json.loads(text)
    marked = {chunk['file'] for chunk in manifest['chunks'] if 'hiddenParts' in chunk}
    hidden = {name: parts for name, parts in hidden_parts(world, manifest, fix).items() if name not in marked}
    sizes = {chunk['file']: chunk['bytes'] for chunk in manifest['chunks']}
    for name, parts in hidden.items():
        old = f'"file":"{name}","bytes":{sizes[name]}'
        if text.count(old) != 1:
            raise ValueError(f'Cannot locate {name} in the manifest')
        text = text.replace(old, old + ',"hiddenParts":' + json.dumps(parts, separators=(',', ':')))
    path.write_text(text)
    return f'{sum(map(len, hidden.values()))} parts hidden in {len(hidden)} tiles'
