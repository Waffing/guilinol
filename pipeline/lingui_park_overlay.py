"""Install the IDOK-824 landmarks in a separate baseline copy."""
import gzip
import hashlib
import json
import shutil
import sys
from pathlib import Path

import numpy as np
from shapely import Polygon, STRtree, intersects_xy, union_all

from common import ll2xz
from landmarks.diecai_footprints import RINGS
from landmarks.world_surface import Surface
from north_station_overlay import BASE_MANIFEST, remove_station
from service_streets import bake_footprints


def jinshan_plaza(root):
    outline = json.loads((root/'pipeline/data/jinshan_plaza.json').read_text())['outline']
    return Polygon([ll2xz(lat,lon) for lon,lat in outline])


def clear_pitch_trees(output, chunks):
    mask = union_all([Polygon([ll2xz(lat, lon) for lon, lat in ring]).buffer(1) for ring in RINGS])
    west, north, east, south = mask.bounds
    removed = 0
    for tile in chunks:
        origin_x, origin_z = tile['x'], tile['z']
        if origin_x > east or origin_x + 256 < west or origin_z > south or origin_z + 256 < north:
            continue
        path = (output / tile['file']).with_suffix('.trees')
        records = np.frombuffer(gzip.decompress(path.read_bytes()), '<u2').reshape(-1, 6)
        inside = intersects_xy(mask, origin_x + records[:, 0] / 100, origin_z + records[:, 1] / 100)
        if inside.any():
            path.write_bytes(gzip.compress(records[~inside].tobytes(), mtime=0))
            removed += int(inside.sum())
    return removed


def overlay(base, output):
    raw = (base/'manifest.json').read_bytes()
    if hashlib.sha256(raw).hexdigest() != BASE_MANIFEST:
        raise ValueError('Expected pristine world-24e2b60b5bf5')
    manifest = json.loads(raw)
    surface = Surface(base, manifest)
    shutil.copytree(base, output)
    root = Path(__file__).resolve().parents[1]
    specs = {entry['id']:entry for entry in json.loads((root/'pipeline/landmarks.json').read_bytes())}
    tiles = {chunk['file']:chunk for chunk in manifest['chunks']}
    print('Diecai pitch trees removed:', clear_pitch_trees(output, manifest['chunks']))
    for name,seeds in {'49_60.glc':(291794631,), '48_65.glc':(1775179143,1529119631),
                       '48_66.glc':(1775179143,1529119631,1291683094,621074222)}.items():
        for seed in seeds:
            if remove_station(output/name, seed) != 1:
                raise ValueError(f'Missing source {seed} in {name}')
        tiles[name]['bytes'] = (output/name).stat().st_size
    for key in ('flying_tigers_museum', 'flying_tigers_transport', 'diecai_courts', 'guiyi_north_gate'):
        spec = specs[key]
        east,south = ll2xz(*reversed(spec['anchor']))
        model = root/'public'/spec['model']
        manifest['landmarks'].append(dict(id=key, name=spec['name'], file=spec['model'], rotation=0,
            position=[east,surface.sample(east,south)[0],south], collision=spec['collision'],
            bytes=model.stat().st_size, **json.loads(model.with_suffix('.json').read_bytes())))
    bake_footprints(output, manifest, json.loads((root/'pipeline/palette.json').read_bytes()),
                    STRtree([jinshan_plaza(root)]), sidewalk=True)
    (output/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,separators=(',',':'))+'\n')


if __name__ == '__main__':
    overlay(*map(Path,sys.argv[1:]))
