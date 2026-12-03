"""Apply the station to a fresh copy of the pinned, post-rail release world."""
import argparse
import gzip
import hashlib
import json
import shutil
import struct
import sys
from pathlib import Path

import numpy as np
from shapely import box, contains_xy

sys.path.insert(0,str(Path(__file__).parent/'landmarks'))
from guilin_north_station import BORES, CENTER, NAME
from landmarks.world_surface import Surface
from north_station_paving import COURT, bake
from north_station_traffic import bake as bake_traffic
from road_tunnels import clear_approach_paving, corridor_underpasses

BASE_MANIFEST = '53603ab0cc5b7be725ae9a894ba1b8cf3a80be6e4aa23ad21bcdf235e393b2fc'
STATION_SEED = 3074411851
# Entrance hall, relation 14244998.
HALL_SEED = 2053243945
ROOT = Path(__file__).resolve().parents[1]


def remove_station(file, seed=STATION_SEED):
    raw = gzip.decompress(file.read_bytes())
    vertices, indices, size = struct.unpack_from('<3I', raw, 4)
    start = 16924
    index_start = start + vertices*9
    collision_start = index_start + indices*4
    collision = json.loads(raw[collision_start:collision_start+size])
    positions = np.frombuffer(raw,'<i2',vertices*3,start).reshape(-1,3)
    normals = np.frombuffer(raw,'i1',vertices*3,start+vertices*6).reshape(-1,3)
    faces = np.frombuffer(raw,'<u4',indices,index_start).reshape(-1,3)
    roof = normals[:,1] == 127
    starts = np.flatnonzero(roof & ~np.r_[False,roof[:-1]])
    rows = collision[0]
    removed = np.zeros(vertices, dtype=bool)
    for row in rows:
        if row[5] == seed:
            outline = np.concatenate(row[2])
            hits = [(first,end) for first,end in zip(starts,[*starts[1:],vertices])
                    if positions[first,1]==row[1] and np.array_equal(outline,positions[first:first+len(outline),::2])]
            if len(hits)!=1:
                raise ValueError('Roof vertices do not match collision rings')
            first,end = hits[0]
            removed[first:end] = True
    collision[0] = [row for row in rows if row[5] != seed]
    if not removed.any():
        return 0
    hit = removed[faces]
    if not np.array_equal(hit.any(axis=1),hit.all(axis=1)):
        raise ValueError('Station shares a triangle with an unrelated building')
    remap = np.cumsum(~removed)-1
    kept = remap[faces[~hit.any(axis=1)]].astype('<u4')
    encoded = json.dumps(collision,separators=(',',':')).encode()
    payload = (raw[:4]+struct.pack('<3I',vertices-removed.sum(),kept.size,len(encoded))+raw[16:start]
               +positions[~removed].tobytes()+normals[~removed].tobytes()+kept.tobytes()+encoded+raw[collision_start+size:])
    file.write_bytes(gzip.compress(payload,mtime=0))
    return len(rows)-len(collision[0])


def overlay(base, output):
    manifest_bytes = (base/'manifest.json').read_bytes()
    if hashlib.sha256(manifest_bytes).hexdigest() != BASE_MANIFEST:
        raise ValueError('Expected world-24e2b60b5bf5')
    shutil.copytree(base,output)
    manifest = json.loads(manifest_bytes)
    surface = Surface(base,manifest)
    height = lambda east,south: surface.sample(east,south)[0]
    bounds = box(-512,-5888,0,-5376)
    affected = [tile for tile in manifest['chunks'] if bounds.covers(box(tile['x'],tile['z'],tile['x']+256,tile['z']+256))]
    buildings = trees = 0
    for tile in affected:
        file = output/tile['file']
        buildings += remove_station(file) + remove_station(file, HALL_SEED)
        tile['bytes'] = file.stat().st_size
        tree_file = file.with_suffix('.trees')
        records = np.frombuffer(gzip.decompress(tree_file.read_bytes()),'<u2').reshape(-1,6)
        inside = contains_xy(COURT,tile['x']+records[:,0]/100,tile['z']+records[:,1]/100)
        if inside.any():
            tree_file.write_bytes(gzip.compress(records[~inside].tobytes(),mtime=0))
            trees += int(inside.sum())
    if buildings != 11:
        raise ValueError(f'Expected eleven station pieces, found {buildings}')
    tunnels = corridor_underpasses(bounds,height)
    if {row['stationBore'] for row in tunnels} != set(BORES) or len(tunnels)!=6:
        raise ValueError('Unexpected underpasses')
    bake(output,{**manifest,'chunks':affected},json.loads((ROOT/'pipeline/palette.json').read_bytes()))
    clear_approach_paving(output,manifest['chunks'],tunnels)
    bake_traffic(output/'roads',tunnels)
    manifest['tunnels'].extend(tunnels)
    model = ROOT/'public/landmarks'/f'{NAME}.glb'
    manifest['landmarks'].append(dict(id=NAME,name='桂林北站',position=[CENTER[0],round(height(*CENTER),2),CENTER[1]],
        rotation=0,file=f'landmarks/{model.name}',bytes=model.stat().st_size,collision='mesh',**json.loads(model.with_suffix('.json').read_bytes())))
    (output/'manifest.json').write_text(json.dumps(manifest,separators=(',',':'),ensure_ascii=False)+'\n')
    print(f'Replaced {buildings} building pieces; removed {trees} plaza trees')


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('base',type=Path)
    parser.add_argument('output',type=Path)
    args = parser.parse_args()
    overlay(args.base,args.output)
