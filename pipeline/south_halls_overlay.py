"""Install the two IDOK-820 shells in a separate copy of the baseline world."""
import argparse
import hashlib
import json
import shutil
import gzip
import struct
from pathlib import Path

import numpy as np
from shapely import Polygon, STRtree
from service_streets import bake_footprints
from landmarks.bailong_footbridge import LENGTH, DIRECTION, CROSS

from common import ll2xz
from landmarks.world_surface import Surface
from north_station_overlay import BASE_MANIFEST, remove_station

PARTS = {
    'zengpiyan_museum': (489849367, ['96_66', '96_67']),
    'jiatianxia_hall': (1630728697, ['106_44','107_44','106_45','107_45']),
    'bailong_footbridge': (None, []),
}


def remove_old_footbridge(path, tile, center):
    raw = gzip.decompress(path.read_bytes())
    vertices, indices, collision, png, count = struct.unpack_from('<5I',raw,4)
    offset = 16924+9*vertices+4*indices+collision+png
    triangles = np.frombuffer(raw,'<i2',count*9,offset).reshape(-1,3,3)
    local = triangles[:,:,[0,2]]/100 + [tile['x'],tile['z']] - center
    matched = ((abs(local@DIRECTION)<=LENGTH/2+.02) & (abs(local@CROSS)<=1.52)).all(axis=1)
    if matched.sum()!=24:
        raise ValueError(f'Unexpected Bailong deck geometry: {matched.sum()}')
    updated = raw[:20]+struct.pack('<I',count-24)+raw[24:offset]+triangles[~matched].tobytes()+raw[offset+count*18:]
    path.write_bytes(gzip.compress(updated,mtime=0))
    tile['bytes'] = path.stat().st_size


def overlay(base, output):
    original = (base/'manifest.json').read_bytes()
    if hashlib.sha256(original).hexdigest() != BASE_MANIFEST:
        raise ValueError('Expected pristine world-24e2b60b5bf5')
    manifest = json.loads(original)
    surface = Surface(base, manifest)
    shutil.copytree(base, output)
    root = Path(__file__).resolve().parents[1]
    tiles = {chunk['file']:chunk for chunk in manifest['chunks']}
    specs = {entry['id']:entry for entry in json.loads((root/'pipeline/landmarks.json').read_bytes())}
    for key,(seed,names) in PARTS.items():
        for name in names:
            path = output/(name+'.glc')
            if remove_station(path,seed) != 1:
                raise ValueError(f'Missing {key} fragment in {name}')
            tiles[path.name]['bytes'] = path.stat().st_size
        spec = specs[key]
        east,south = ll2xz(*reversed(spec['anchor']))
        if key=='bailong_footbridge':
            tile = tiles['97_51.glc']
            remove_old_footbridge(output/tile['file'],tile,[east,south])
        model = root/'public'/spec['model']
        manifest['landmarks'].append(dict(id=key, name=spec['name'], file=spec['model'], rotation=0,
            position=[east,surface.sample(east,south)[0],south], collision=spec['collision'],
            bytes=model.stat().st_size, **json.loads(model.with_suffix('.json').read_bytes())))
    forecourt = Polygon([(365,1437),(511,1429),(511,1448),(365,1448)])
    bake_footprints(output, manifest, json.loads((root/'pipeline/palette.json').read_bytes()),
                    STRtree([forecourt]), sidewalk=True)
    (output/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,separators=(',',':'))+'\n')


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('base',type=Path)
    parser.add_argument('output',type=Path)
    args = parser.parse_args()
    overlay(args.base,args.output)
