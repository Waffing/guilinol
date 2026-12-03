"""Overlay the two halls onto a local copy of world-24e2b60b5bf5."""
import argparse
import hashlib
import json
import shutil
from pathlib import Path

from landmarks.world_surface import Surface
from north_station_overlay import BASE_MANIFEST, remove_station
from lingui_civic_paving import bake_plaza


def overlay(base, output):
    original = (base/'manifest.json').read_bytes()
    if hashlib.sha256(original).hexdigest() != BASE_MANIFEST:
        raise ValueError('Expected pristine world-24e2b60b5bf5')
    manifest = json.loads(original)
    shutil.copytree(base, output)
    chunks = {tile['file']: tile for tile in manifest['chunks']}
    for seed, files in [(2238701380, ('44_51', '45_51', '46_51', '44_52', '45_52',
                                      '46_52', '44_53', '45_53')), (3503802015, ('46_51',)),
                        (2916874581, ('46_51',))]:
        for name in files:
            path = output/(name+'.glc')
            if remove_station(path, seed) != 1:
                raise ValueError(f'Missing expected building {seed} in {name}')
            chunks[path.name]['bytes'] = path.stat().st_size
    for name, count in [('55_56', 1), ('56_56', 1), ('55_57', 2), ('56_57', 1)]:
        path = output/(name+'.glc')
        if remove_station(path, 404705074) != count:
            raise ValueError(f'Missing civic centre fragment in {name}')
        chunks[path.name]['bytes'] = path.stat().st_size
    root = Path(__file__).resolve().parents[1]
    bake_plaza(output, manifest, json.loads((root/'pipeline/palette.json').read_text()))
    surface = Surface(base, manifest)
    specs = {entry['id']:entry for entry in json.loads((root/'pipeline/landmarks.json').read_text())}
    for key, east, south in [('lingui_expo', -15244, 3411), ('lingui_civic', -12575, 4584)]:
        spec = specs[key]
        model = root/'public'/spec['model']
        height = surface.sample(east, south)[0]
        manifest['landmarks'].append(dict(id=key, name=spec['name'], file=spec['model'],
            rotation=0, collision='mesh', position=[east, height, south], bytes=model.stat().st_size,
            **json.loads(model.with_suffix('.json').read_text())))
    (output/'manifest.json').write_text(json.dumps(manifest, separators=(',', ':'), ensure_ascii=False)+'\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('base', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    overlay(args.base, args.output)
