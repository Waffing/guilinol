"""List frozen downtown building parts that sit inside landmarks modelled after the freeze.

Downtown tiles are copied byte for byte from the published core (legacy_core.py), so a
landmark added later cannot drop the generic buildings its `replace` list names. Their
walls then share planes with the model and z-fight (IDOK-727: People's Hospital windows
flickered at night). The client hides the listed parts while the world manifest carries
the landmark; see web/src/legacy-hidden.ts. The same lists go to
pipeline/fixes/legacy-hidden.json, which bakes them into the pack as
manifest `hiddenParts` (legacy_hidden_parts.py).

Rule as in features.buildings(): a part more than 40 % inside the model footprint
(or a lot listed in `replacePolygons`) goes.

    GLTFPACK=... uv run --locked python pipeline/legacy_hidden.py
"""
import gzip
import json
import struct
import tarfile
from pathlib import Path

from shapely.geometry import Polygon
from shapely.ops import unary_union
from shapely.validation import make_valid

from common import CHUNK, ll2xz
from landmark_layout import _model_structure_footprint
from legacy_core import EXPANDED_DIGEST, Downtown, cached_archive

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / 'web' / 'src' / 'legacy-hidden.json'
FIX = ROOT / 'pipeline' / 'fixes' / 'legacy-hidden.json'


def tile_key(key):
    x, z = map(int, key.split(','))
    return f'{(x + 26880) // CHUNK}_{(z + 9984) // CHUNK}'


def fix_file(hidden):
    """pipeline/fixes/legacy-hidden.json for the `hidden` table (landmark -> "x,z" -> [index, seed])."""
    landmarks = {entry['id']: entry for entry in json.loads((ROOT / 'pipeline' / 'landmarks.json').read_text())}
    places = [{
        'id': landmark.replace('_', '-'),
        'issue': 'IDOK-727',
        'note': f'{landmarks[landmark]["name"]}：地标晚于冻结旧城区块建模，块里还留着 {sum(map(len, tiles.values()))} 个普通建筑部件，墙面和模型重叠闪烁。',
        'tiles': [tile_key(key) for key in tiles],
        'geometry': {'type': 'Point', 'coordinates': landmarks[landmark]['anchor']},
        'params': {'landmark': landmark, 'parts': tiles},
    } for landmark, tiles in hidden.items()]
    return {
        'fix': 'legacy-hidden',
        'class': 'B',
        'step': 'legacy_hidden_parts',
        'summary': '冻结旧城区块里、晚建地标范围内残留的普通建筑：在清单分块条目里标为 hiddenParts，客户端不画也不建碰撞（不删部件，序号不变）。',
        'places': places,
    }


def solids(raw):
    nv, ni, collision = struct.unpack_from('<3I', raw, 4)
    at = 24 + 16900 + nv * 9 + ni * 4
    return json.loads(raw[at:at + collision])[0]


def part_polygon(part, x0, z0):
    rings = [[(x0 + x / 100, z0 + z / 100) for x, z in loop] for loop in part[2]]
    return make_valid(Polygon(rings[0], rings[1:]))


def additions_outside(known, inner):
    """Same rule for client-side additions beyond the frozen core, read from the released world in public/world.

    The part seed makes the client ignore these lists once a rebuilt world drops the parts itself.
    """
    from landmarks.world_surface import Surface
    added = (ROOT / 'web/src/landmark-additions.ts').read_text()
    world, hidden = Surface(), {}
    for entry in json.loads((ROOT / 'pipeline' / 'landmarks.json').read_text()):
        if entry['id'] in known or isinstance(entry['anchor'], str) or 'replace' not in entry or f"id:'{entry['id']}'" not in added:
            continue
        x, z = ll2xz(entry['anchor'][1], entry['anchor'][0])
        if (int(x // CHUNK * CHUNK), int(z // CHUNK * CHUNK)) in inner:
            continue
        foot = _model_structure_footprint(ROOT / 'public' / entry['model'], x, z, entry.get('rotation', 0)).buffer(.10)
        x0, z0, x1, z1 = foot.bounds
        for tx in range(int(x0 // CHUNK * CHUNK), int(x1) + 1, CHUNK):
            for tz in range(int(z0 // CHUNK * CHUNK), int(z1) + 1, CHUNK):
                if (tx, tz) not in world.files:
                    raise SystemExit(f'{entry["id"]}: public/world must hold the full released world')
                for index, part in enumerate(solids(gzip.decompress((world.directory / world.files[tx, tz]).read_bytes()))):
                    poly = part_polygon(part, tx, tz)
                    if poly.area > 0 and poly.intersection(foot).area / poly.area > .40:
                        hidden.setdefault(entry['id'], {}).setdefault(f'{tx},{tz}', []).append([index, part[5]])
    return hidden


def main():
    with tarfile.open(cached_archive(EXPANDED_DIGEST), 'r:gz') as archive:
        frozen = json.load(archive.extractfile('world/manifest.json'))
    known = {entry['id'] for entry in frozen['landmarks']}
    inner = {origin for origin in ((t['x'], t['z']) for t in frozen['chunks'])
             if Downtown.depth(origin[0] + CHUNK / 2, origin[1] + CHUNK / 2) >= CHUNK * 1.5}
    names = {(t['x'], t['z']): t['file'] for t in frozen['chunks']}
    footprints = {}
    for entry in json.loads((ROOT / 'pipeline' / 'landmarks.json').read_text()):
        if entry['id'] in known or isinstance(entry['anchor'], str):
            continue
        x, z = ll2xz(entry['anchor'][1], entry['anchor'][0])
        tile = (int(x // CHUNK * CHUNK), int(z // CHUNK * CHUNK))
        model = ROOT / 'public' / entry['model']
        if tile in inner and model.exists():
            footprints[entry['id']] = _model_structure_footprint(model, x, z, entry.get('rotation', 0)).buffer(.10)
            lots = [Polygon([ll2xz(lat, lon) for lon, lat in ring]) for ring in entry.get('replacePolygons', [])]
            footprints[entry['id']] = unary_union([footprints[entry['id']], *lots])
    wanted = {}
    for landmark, foot in footprints.items():
        x0, z0, x1, z1 = foot.bounds
        for tx in range(int(x0 // CHUNK * CHUNK), int(x1) + 1, CHUNK):
            for tz in range(int(z0 // CHUNK * CHUNK), int(z1) + 1, CHUNK):
                if (tx, tz) in inner:
                    wanted.setdefault((tx, tz), []).append(landmark)
    members = {'world/' + names[origin] for origin in wanted}
    with tarfile.open(cached_archive(EXPANDED_DIGEST), 'r|gz') as archive:
        files = {item.name: archive.extractfile(item).read() for item in archive if item.name in members}
    hidden = {}
    for (tx, tz), landmarks in sorted(wanted.items()):
        for index, part in enumerate(solids(gzip.decompress(files['world/' + names[(tx, tz)]]))):
            poly = part_polygon(part, tx, tz)
            if poly.is_empty or poly.area <= 0:
                continue
            for landmark in landmarks:
                if poly.intersection(footprints[landmark]).area / poly.area > .40:
                    hidden.setdefault(landmark, {}).setdefault(f'{tx},{tz}', []).append([index, part[5]])
                    break
    hidden.update(additions_outside(known, inner))
    OUTPUT.write_text(json.dumps(hidden, separators=(',', ':')) + '\n')
    FIX.write_text(json.dumps(fix_file(hidden), ensure_ascii=False, indent=2) + '\n')
    for landmark, tiles in hidden.items():
        print(landmark, {tile: len(parts) for tile, parts in tiles.items()})


if __name__ == '__main__':
    main()
