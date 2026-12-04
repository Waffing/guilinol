"""Exclude complete tree and shrub crowns from a shared rail gallery and its 1 m verge."""
import argparse
import gzip
import json
from pathlib import Path
import subprocess

import numpy as np
from shapely import LineString, Polygon, box, distance, points

from check_rail_section_tracks import load_tracks
from features import points as way_points

ROOT = Path(__file__).resolve().parents[1]


def inspect_vegetation(world, manifest, footprint, axes, *, remove=False):
    radii = json.loads(subprocess.check_output([ROOT/'node_modules/.bin/tsx', ROOT/'scripts/gallery-tree-radii.ts']))
    # Scale is an unsigned byte in hundredths. Include crowns from neighbouring tiles.
    reach = 1 + 2.55 * max(map(max, radii))
    result = dict(instancesChecked=0, treesInBuffer=0, shrubsInBuffer=0,
                  trackEnvelopeHits=[0 for _ in axes], modifiedTiles=[])
    for tile in manifest['chunks']:
        x,z = tile['x'],tile['z']
        if footprint.distance(box(x,z,x+256,z+256)) > reach:
            continue
        path = (world/tile['file']).with_suffix('.trees')
        data = np.frombuffer(gzip.decompress(path.read_bytes()), np.uint8).reshape(-1,12)
        if not len(data):
            continue
        offsets = data.view('<u2')
        centers = points(x+offsets[:,0]/100, z+offsets[:,1]/100)
        radius = np.array([radii[k][int(seed)%len(radii[k])] * scale/100
                           for k,scale,seed in data[:,[6,7,9]]])
        blocked = distance(footprint,centers) <= 1 + radius
        shrub = data[:,6] == 5
        result['instancesChecked'] += len(data)
        result['treesInBuffer'] += int(np.sum(blocked & ~shrub))
        result['shrubsInBuffer'] += int(np.sum(blocked & shrub))
        for i,axis in enumerate(axes):
            strip = axis.buffer(3.7,cap_style='flat')
            result['trackEnvelopeHits'][i] += int(np.sum(distance(centers,strip) <= radius))
        if remove and np.any(blocked):
            path.write_bytes(gzip.compress(data[~blocked].tobytes(),mtime=0))
            result['modifiedTiles'].append(path.name)
    return result


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('world',type=Path)
    args=parser.parse_args()
    manifest=json.loads((args.world/'manifest.json').read_bytes())
    reports = []
    for gallery in manifest.get('railGalleries', [manifest['railGallery']]):
        ids = [row['way'] for row in gallery['tracks']]
        ways = load_tracks(set(ids))
        result = inspect_vegetation(args.world, manifest, Polygon(gallery['footprint']),
                                    [LineString(way_points(ways[w])) for w in ids])
        reports.append(dict(ways=ids, **result))
    print(json.dumps(reports[0] if len(reports) == 1 else reports, indent=2))
    raise SystemExit(any(r['treesInBuffer'] or r['shrubsInBuffer'] or any(r['trackEnvelopeHits'])
                         for r in reports))
