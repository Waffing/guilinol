"""Retie existing directed lanes to the east-square vehicle decks."""
import gzip
import json

import numpy as np

from common import load_osm, ll2xz


def bake(roads, sections):
    profiles = {section['way']: section for section in sections}
    pairs = {}
    for way in load_osm():
        if way['type'] != 'way' or way['id'] not in profiles:
            continue
        section = profiles[way['id']]
        start, end = np.asarray(section['portals'])
        delta = end[::2]-start[::2]
        levels = []
        for point in way['geometry']:
            fraction = np.clip((ll2xz(point['lat'],point['lon'])-start[::2]) @ delta/(delta@delta),0,1)
            levels.append(round(start[1]+fraction*(end[1]-start[1]),3))
        for index,(first,last) in enumerate(zip(way['nodes'],way['nodes'][1:])):
            for source,target,low,high in ((first,last,*levels[index:index+2]),(last,first,*levels[index:index+2][::-1])):
                pairs[source,target] = low,high

    def patch(path):
        data = json.loads(gzip.decompress(path.read_bytes()))
        changed = set()
        for lane in data['lanes']:
            key = lane['from'],lane['to']
            if key not in pairs:
                continue
            low,high = pairs[key]
            values = lane.get('heights',[0.,low,1.,high])[:]
            for index,fraction in enumerate(values[::2]):
                values[index*2+1] = round(low+(high-low)*fraction,3)
            if values != lane.get('heights'):
                lane['heights'] = values
                changed.add(lane['id'])
        if changed:
            encoded = json.dumps(data,separators=(',',':'),ensure_ascii=False).encode()
            path.write_bytes(gzip.compress(encoded,compresslevel=5,mtime=0))
        return changed

    full = patch(roads/'graph.json.gz')
    halo = set()
    for cell in json.loads((roads/'cells.json').read_bytes()):
        halo.update(patch(roads/f'{cell}.json.gz'))
    if not full or full != halo:
        raise ValueError(f'Inconsistent lane profiles: {full ^ halo}')
