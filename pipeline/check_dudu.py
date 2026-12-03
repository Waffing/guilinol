"""Compare the affected GL04 and its neighbors with the pinned release."""
import argparse
import gzip
import json
from pathlib import Path

import numpy as np
from shapely import Point

from dudu_grade import CENTER, SUMMIT_DM, TRAIL, trail_breaks
from hidden_faces import GroundFloor
from landmarks.world_surface import Surface


def check(base, output):
    before, after = Surface(base), Surface(output)
    filename = '84_46.glc'
    old, water = GroundFloor.underlay(base/filename)
    new, new_water = GroundFloor.underlay(output/filename)
    assert np.array_equal(water,new_water)
    changed = np.argwhere(old != new)
    for row,col in changed:
        point = Point(-5376+4*col,1792+4*row)
        assert min(TRAIL.distance(point),CENTER.distance(point)-5)<18
        assert water[row,col] == -32768
    for filename in ('84_45.glc','83_46.glc','85_46.glc','84_47.glc','overview.i16','underlay.i16'):
        assert (base/filename).read_bytes()==(output/filename).read_bytes()
    heights = [after.sample(*point)[0] for point in trail_breaks()]
    assert np.min(np.diff(heights)) >= -1e-6 and abs(heights[0]-before.sample(*TRAIL.coords[0])[0]) < .1
    assert abs(heights[-1]-SUMMIT_DM/10)<1e-6
    assert before.roof(CENTER.x,CENTER.y) is not None and after.roof(CENTER.x,CENTER.y) is None
    for angle in np.arange(16)*np.pi/8:
        height, water = after.sample(CENTER.x+4.7*np.cos(angle),CENTER.y+4.7*np.sin(angle))
        assert abs(height-SUMMIT_DM/10)<1e-6 and water is None
    trees = np.frombuffer(gzip.decompress((output/'84_46.trees').read_bytes()),'<u2').reshape(-1,6)
    assert all(TRAIL.distance(Point(-5376+east/100,1792+south/100))>=1.5 for east,south,*_ in trees)
    print(json.dumps(dict(changed=len(changed),length=TRAIL.length,breakpoints=len(heights),
                          start=heights[0],end=heights[-1],minimumRise=min(np.diff(heights)))))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('base',type=Path)
    parser.add_argument('output',type=Path)
    args=parser.parse_args()
    check(args.base,args.output)
