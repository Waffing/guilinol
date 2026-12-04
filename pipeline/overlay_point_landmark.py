"""Write the single changed world file to a separate integration directory."""
import argparse
import json
from pathlib import Path

from common import ll2xz
from landmarks.world_surface import Surface


def overlay(source, output, landmark_id):
    raw = (source/'manifest.json').read_bytes()
    root = Path(__file__).resolve().parents[1]
    specs = {entry['id']:entry for entry in json.loads((root/'pipeline/landmarks.json').read_bytes())}
    spec = specs[landmark_id]
    if set(spec)-{'id','name','anchor','rotation','model','collision'} or not isinstance(spec['anchor'],list):
        raise ValueError('Only simple coordinate-anchored additions can use a manifest-only overlay')
    manifest = json.loads(raw)
    if any(entry['id']==landmark_id for entry in manifest['landmarks']):
        raise ValueError(f'Landmark already present: {landmark_id}')
    east,south = ll2xz(*reversed(spec['anchor']))
    model = root/'public'/spec['model']
    manifest['landmarks'].append(dict(id=spec['id'], name=spec['name'], rotation=spec.get('rotation',0), file=spec['model'],
        bytes=model.stat().st_size, collision=spec['collision'], position=[east,round(Surface(source,manifest).sample(east,south)[0],2),south],
        **json.loads(model.with_suffix('.json').read_bytes())))
    output.mkdir(exist_ok=False)
    (output/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,separators=(',',':'))+'\n')


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source',type=Path); parser.add_argument('output',type=Path)
    parser.add_argument('landmark_id')
    options=parser.parse_args(); overlay(options.source,options.output,options.landmark_id)
