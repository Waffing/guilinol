"""Compare the new GL04 terrain and underlay edges against the pinned world."""
import argparse
import gzip
import json
import struct
from pathlib import Path

import numpy as np


def fields(path):
    payload = gzip.decompress(path.read_bytes())
    magic, vertices, indices, collision, image, faces = struct.unpack_from('<4s5I',payload)
    tail = 24+16900+vertices*9+indices*4+collision+image+faces*18
    if magic!=b'GL04' or len(payload)-tail not in (0,8450):
        raise ValueError(f'Invalid GL04 tile: {path.name}')
    return [np.frombuffer(payload,'<i2',4225,offset).reshape(65,65).astype(int)
            for offset in (24,tail if len(payload)>tail else 24)]


def inspect(base, full):
    manifests = [json.loads((root/'manifest.json').read_bytes()) for root in (base,full)]
    tables = [{(row['x'],row['z']):row['file'] for row in manifest['chunks']} for manifest in manifests]
    old, new = tables
    if len(old)!=4080 or len(new)!=4091 or old.keys()-new.keys():
        raise ValueError('Expected exactly eleven additional chunks')
    edges = []
    for origin in sorted(new.keys()-old.keys()):
        east,south = origin
        for delta, here, there in [((-256,0),np.s_[:,0],np.s_[:,-1]),((256,0),np.s_[:,-1],np.s_[:,0]),
                                   ((0,-256),np.s_[0,:],np.s_[-1,:]),((0,256),np.s_[-1,:],np.s_[0,:])]:
            neighbour = east+delta[0],south+delta[1]
            if neighbour not in old:
                continue
            first, second = fields(full/new[origin]),fields(base/old[neighbour])
            report = {'new':new[origin],'published':old[neighbour]}
            for name, current, adjacent in zip(('terrain','underlay'),first,second):
                errors = np.abs(current[here]-adjacent[there])/10
                report[name] = {'samples':errors.size,'maximumM':float(errors.max()),
                                'over5cm':int(np.count_nonzero(errors>.05))}
            edges.append(report)
    if not edges:
        raise ValueError('Expansion is disconnected')
    return {'addedChunks':sorted(new[origin] for origin in new.keys()-old.keys()),'edges':edges}


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('base',type=Path); parser.add_argument('full',type=Path)
    args = parser.parse_args()
    result = inspect(args.base,args.full)
    print(json.dumps(result,indent=2))
    raise SystemExit(int(any(edge[field]['over5cm'] for edge in result['edges'] for field in ('terrain','underlay'))))
