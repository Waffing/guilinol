"""Overlay the city-north park landmarks on a separate copy of the pinned world."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import shutil

import numpy as np
from shapely import Polygon, box, intersects_xy
from common import ll2xz
from landmarks.world_surface import Surface
from north_station_overlay import BASE_MANIFEST, remove_station

IDS = {'yudi_temple','yushan_gate','yushan_bridge','fanglian_pavilion','ludi_entrance','beiji_square'}


def overlay(base, output):
    source = (base/'manifest.json').read_bytes()
    if hashlib.sha256(source).hexdigest() != BASE_MANIFEST:
        raise ValueError('Expected the pristine world-24e2b60b5bf5 manifest')
    root = Path(__file__).resolve().parents[1]
    manifest = json.loads(source)
    terrain = Surface(base,manifest)
    shutil.copytree(base,output)
    clearings = []
    for spec in json.loads((root/'pipeline/landmarks.json').read_bytes()):
        if spec['id'] not in IDS:
            continue
        east,south = ll2xz(*reversed(spec['anchor']))
        for ring in spec.get('treeClearingsMeters',[]):
            clearings.append(Polygon([(east+x,south+z) for x,z in ring]))
        model = root/'public'/spec['model']
        manifest['landmarks'].append(dict(id=spec['id'],name=spec['name'],file=spec['model'],
            collision=spec['collision'],rotation=spec['rotation'],bytes=model.stat().st_size,
            position=[east,round(terrain.sample(east,south)[0],2),south],
            **json.loads(model.with_suffix('.json').read_bytes())))
    for tile in manifest['chunks']:
        path = output/tile['file']
        if path.name=='103_29.glc':
            if remove_station(path,2799696093)!=1:
                raise ValueError('Missing Yudi Temple building in the reference tile')
            tile['bytes']=path.stat().st_size
        x,z = tile['x'],tile['z']
        rings = [r for r in clearings if r.intersects(box(x,z,x+256,z+256))]
        trees = path.with_suffix('.trees')
        if rings and trees.exists():
            rows = np.frombuffer(gzip.decompress(trees.read_bytes()),'<u2').reshape(-1,6)
            inside = np.logical_or.reduce([intersects_xy(r,x+rows[:,0]/100,z+rows[:,1]/100) for r in rings])
            if inside.any():
                trees.write_bytes(gzip.compress(rows[~inside].tobytes(),mtime=0))
    (output/'manifest.json').write_text(json.dumps(manifest,separators=(',',':'),ensure_ascii=False)+'\n')


if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('base',type=Path)
    parser.add_argument('output',type=Path)
    args=parser.parse_args()
    overlay(args.base,args.output)
