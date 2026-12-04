"""Install the IDOK-824 landmarks in a separate baseline copy."""
import hashlib
import json
import shutil
import sys
from pathlib import Path

from shapely import Polygon, STRtree

from common import ll2xz
from landmarks.world_surface import Surface
from north_station_overlay import BASE_MANIFEST, remove_station
from service_streets import bake_footprints


def jinshan_plaza(root):
    outline = json.loads((root/'pipeline/data/jinshan_plaza.json').read_text())['outline']
    return Polygon([ll2xz(lat,lon) for lon,lat in outline])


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
