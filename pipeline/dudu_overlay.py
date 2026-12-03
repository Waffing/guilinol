"""Local acceptance fixture for the pinned world. Not a world release builder."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import struct

import numpy as np
from shapely import Point

from dudu_grade import CENTER, SUMMIT_DM, TRAIL, grade, weights
from north_station_overlay import BASE_MANIFEST, ROOT, remove_station
from hidden_faces import GroundFloor


def overlay(base, output):
    data = (base/'manifest.json').read_bytes()
    if hashlib.sha256(data).hexdigest() != BASE_MANIFEST:
        raise ValueError('Expected untouched world-24e2b60b5bf5')
    shutil.copytree(base,output)
    manifest = json.loads(data)
    tile = next(item for item in manifest['chunks'] if item['file']=='84_46.glc')
    file = output/tile['file']
    left, top = tile['x'],tile['z']
    if remove_station(file, seed=1811604459) != 1:
        raise ValueError('Expected one old pagoda shell')
    old, water = GroundFloor.underlay(file)
    payload = bytearray(gzip.decompress(file.read_bytes()))
    terrain = np.frombuffer(payload,'<i2',4225,24).reshape(65,65)
    underlay = old.copy()
    grade(terrain, underlay, water, left, top)
    vertices, indices, collision, image, decks = struct.unpack_from('<5I',payload,4)
    end = 16924+9*vertices+4*indices+collision+image+18*decks
    if len(payload)==end:
        if not np.array_equal(terrain,underlay):
            raise ValueError('Unexpected distinct underlay')
    elif len(payload)==end+8450:
        payload[-8450:] = underlay.tobytes()
    else:
        raise ValueError('Unexpected terrain payload length')
    file.write_bytes(gzip.compress(payload,mtime=0))
    tile['bytes'] = file.stat().st_size
    file = file.with_suffix('.trees')
    trees = np.frombuffer(gzip.decompress(file.read_bytes()),'<u2').reshape(-1,6).copy()
    keep = []
    for tree in trees:
        east,south = left+tree[0]/100,top+tree[1]/100
        point = Point(east,south)
        if TRAIL.distance(point)<1.5 or CENTER.distance(point)<5:
            continue
        if TRAIL.distance(point)<24 or CENTER.distance(point)<29:
            delta = sum(fraction*(underlay[(north-top)//4,(west-left)//4]-old[(north-top)//4,(west-left)//4])
                        for (west,north),fraction in weights(east,south).items())
            tree[2] = round(float(tree[2])+delta)
        keep.append(tree)
    file.write_bytes(gzip.compress(np.array(keep,dtype='<u2').tobytes(),mtime=0))
    model = ROOT/'public/landmarks/guilin_pagoda.glb'
    manifest['landmarks'].append(dict(id='guilin_pagoda',name='桂林塔（平安塔）',file='landmarks/'+model.name,
        position=[CENTER.x,SUMMIT_DM/10,CENTER.y],rotation=0,collision='mesh',bytes=model.stat().st_size,
        **json.loads(model.with_suffix('.json').read_bytes())))
    (output/'manifest.json').write_text(json.dumps(manifest,separators=(',',':'),ensure_ascii=False)+'\n')


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('base',type=Path)
    parser.add_argument('output',type=Path)
    args = parser.parse_args()
    overlay(args.base,args.output)
