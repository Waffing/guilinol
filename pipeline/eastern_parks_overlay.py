"""Place the three eastern landmarks on a local copy of world-24e2b60b5bf5."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import shutil

import numpy as np
from shapely import Polygon, STRtree, box, intersects_xy

from common import ll2xz
from service_streets import CAMEL_LOOKOUT, bake_footprints
from landmarks.world_surface import Surface
from north_station_overlay import BASE_MANIFEST, remove_station

IDS = {'qixing_tuofeng_gate', 'guihai_gate', 'jingjiang_tomb', 'yao_station'}


def overlay(base, output):
    source = (base/'manifest.json').read_bytes()
    if hashlib.sha256(source).hexdigest() != BASE_MANIFEST:
        raise ValueError('Expected the pristine world-24e2b60b5bf5 manifest')
    root = Path(__file__).resolve().parents[1]
    manifest = json.loads(source)
    terrain = Surface(base, manifest)
    shutil.copytree(base, output)
    # Only the tomb gate has a matching procedural shell in the pinned release.
    tile = next(tile for tile in manifest['chunks'] if tile['file'] == '128_32.glc')
    chunk = output/tile['file']
    if remove_station(chunk, 1167998779) != 1:
        raise ValueError('Expected one existing tomb gate')
    tile['bytes'] = chunk.stat().st_size
    clearings = [CAMEL_LOOKOUT]
    for spec in json.loads((root/'pipeline/landmarks.json').read_bytes()):
        if spec['id'] in IDS:
            east, south = ll2xz(*reversed(spec['anchor']))
            for ring in spec.get('treeClearingsMeters', []):
                clearings.append(Polygon([(east+x,south+z) for x,z in ring]))
            model = root/'public'/spec['model']
            manifest['landmarks'].append(dict(id=spec['id'], name=spec['name'], file=spec['model'],
                rotation=spec['rotation'], collision=spec['collision'], bytes=model.stat().st_size,
                position=[east, round(terrain.sample(east,south)[0], 2), south],
                **json.loads(model.with_suffix('.json').read_bytes())))
    for tile in manifest['chunks']:
        x, z = tile['x'], tile['z']
        rings = [r for r in clearings if r.intersects(box(x,z,x+256,z+256))]
        trees = (output/tile['file']).with_suffix('.trees')
        if rings and trees.is_file():
            rows = np.frombuffer(gzip.decompress(trees.read_bytes()), '<u2').reshape(-1,6)
            inside = np.logical_or.reduce([intersects_xy(r,x+rows[:,0]/100,z+rows[:,1]/100) for r in rings])
            if inside.any():
                trees.write_bytes(gzip.compress(rows[~inside].tobytes(),mtime=0))
    palette = json.loads((root/'pipeline/palette.json').read_bytes())
    bake_footprints(output, manifest, palette, STRtree([CAMEL_LOOKOUT]), sidewalk=True)
    (output/'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, separators=(',',':'))+'\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('base', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    overlay(args.base, args.output)
