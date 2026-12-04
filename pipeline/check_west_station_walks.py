"""Sample both margins of each mapped approach against the emitted GL04 surfaces."""
import argparse
import json
import math
from pathlib import Path

import numpy as np

from common import load_osm
from landmarks.world_surface import Surface
from seam_streets import OFFSETS, Streets
from service_streets import walk_lines


def inspect(directory):
    terrain = Surface(directory)
    streets = Streets(terrain)
    results = []
    for way in load_osm():
        if way['type'] != 'way' or way['id'] not in (1011384553, 1011384554):
            continue
        (axis, width), = walk_lines([way])
        for side in (-1, 1):
            rises, uncovered, excess = [], 0, []
            for distance in np.linspace(0, axis.length, math.ceil(axis.length/.5)+1):
                start, end = [np.array(axis.interpolate(min(axis.length,max(0,distance+delta))).coords[0]) for delta in (-.05,.05)]
                tangent = (end-start)/np.linalg.norm(end-start)
                normal = side*np.array([-tangent[1],tangent[0]])
                edge = np.array(axis.interpolate(distance).coords[0])+normal*width/2
                inner,outer = edge-.04*normal,edge+.04*normal
                deck, kinds = streets.at(*inner)
                adjacent,_ = streets.at(*outer)
                rises.append(abs(deck-adjacent))
                uncovered += not kinds
                excess.append(deck-terrain.sample(*inner)[0]-max((OFFSETS[kind] for kind in kinds),default=0))
            results.append(dict(way=way['id'],side=side,width=width,samples=len(rises),uncovered=uncovered,
                                maxStep=round(max(rises),4),maxExcessAboveGround=round(max(excess),4)))
    assert len(results)==4
    return results


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('world',type=Path)
    print(json.dumps(inspect(parser.parse_args().world),indent=2))
