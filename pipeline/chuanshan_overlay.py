"""Add only the two park instances to a local copy of a world manifest."""
import argparse
import json
from pathlib import Path

from common import ll2xz
from landmarks.world_surface import Surface


def overlay(world, output):
    manifest = json.loads((world/'manifest.json').read_bytes())
    root = Path(__file__).resolve().parents[1]
    terrain = Surface(world, manifest)
    for spec in json.loads((root/'pipeline/landmarks.json').read_bytes()):
        key = spec['id']
        if key not in ('shoufo_pagoda', 'chuanshan_gate', 'xiaodongjiang_bank'):
            continue
        if any(item['id']==key for item in manifest['landmarks']):
            raise ValueError(f'Duplicate landmark: {key}')
        east,south = ll2xz(*reversed(spec['anchor']))
        height = terrain.sample(east,south)[0]
        model = root/'public'/spec['model']
        manifest['landmarks'].append(dict(id=key,name=spec['name'],file=spec['model'],rotation=0,
            position=[east,round(height,2),south],collision='mesh',bytes=model.stat().st_size,
            **json.loads(model.with_suffix('.json').read_bytes())))
    if output.resolve()==(world/'manifest.json').resolve():
        raise ValueError('Output must be separate from input')
    output.write_text(json.dumps(manifest,ensure_ascii=False,separators=(',',':'))+'\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('world', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    overlay(args.world,args.output)
