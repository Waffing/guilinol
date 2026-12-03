"""Apply only the civic ensemble to a new copy of the reference world."""
import argparse
import hashlib
import json
import shutil
from pathlib import Path

from shapely import LineString, STRtree
from shapely.affinity import translate
from service_streets import bake_footprints

from north_station_overlay import BASE_MANIFEST, remove_station

FRAGMENTS = {410378208: ['49_52', '50_52', '49_53', '50_53'],
             241851341: ['50_52', '51_52', '50_53', '51_53'],
             3419830599: ['50_53']}


def overlay(base, output):
    original = (base/'manifest.json').read_bytes()
    if hashlib.sha256(original).hexdigest() != BASE_MANIFEST:
        raise ValueError('Expected pristine world-24e2b60b5bf5')
    manifest = json.loads(original)
    shutil.copytree(base, output)
    tiles = {tile['file']: tile for tile in manifest['chunks']}
    for seed, names in FRAGMENTS.items():
        for name in names:
            path = output/(name+'.glc')
            if remove_station(path, seed) != 1:
                raise ValueError(f'Missing expected building fragment {seed} in {name}')
            tiles[path.name]['bytes'] = path.stat().st_size
    root = Path(__file__).resolve().parents[1]
    plan = json.loads((root/'pipeline/landmarks/lingui_culture_plan.json').read_bytes())
    paths = [translate(LineString(plan[key]).buffer(1.5, cap_style='flat'), -14020, 3600)
             for key in ('1024827531', '1024827532', '1024827533', '1024827534')]
    bake_footprints(output, manifest, json.loads((root/'pipeline/palette.json').read_bytes()),
                    STRtree(paths), sidewalk=True)
    spec = next(entry for entry in json.loads((root/'pipeline/landmarks.json').read_bytes())
                if entry['id'] == 'lingui_culture')
    model = root/'public'/spec['model']
    manifest['landmarks'].append(dict(id=spec['id'], name=spec['name'], file=spec['model'],
        rotation=0, collision='mesh', position=[-14020, 153.7, 3600], bytes=model.stat().st_size,
        **json.loads(model.with_suffix('.json').read_bytes())))
    (output/'manifest.json').write_text(json.dumps(manifest, separators=(',', ':'), ensure_ascii=False)+'\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('base', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    overlay(args.base, args.output)
