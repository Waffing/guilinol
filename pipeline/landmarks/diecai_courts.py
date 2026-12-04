"""Terrain-following OSM pitches in Diecai Riverside Sports Park."""
import math

import numpy as np
from shapely import Polygon, box as bounds_box

from scenic_model import Site, ll2xz
from south_shell import prism, box, export
from diecai_footprints import RINGS


def build(level):
    for index, ring in enumerate(RINGS):
        corners = np.array([ll2xz(lat,lon) for lon,lat in ring]) - [site.x,site.z]
        pitch = Polygon(corners)
        left,top,right,bottom = pitch.bounds
        for east in range(math.floor(left/4)*4,math.ceil(right/4)*4,4):
            for south in range(math.floor(top/4)*4,math.ceil(bottom/4)*4,4):
                clip = pitch.intersection(bounds_box(east,south,east+4,south+4))
                if clip.area < .01:
                    continue
                yield ('court_green' if index == 0 else 'court_blue'), prism(list(clip.exterior.coords)[:-1],
                    lambda x,z:site.floor(x,z)-.04,lambda x,z:site.floor(x,z)+.045),True
        for side,(start,end) in enumerate(zip(corners,np.roll(corners,-1,axis=0))):
            delta = end-start
            length = np.linalg.norm(delta)
            tangent = delta/length
            normal = np.array([-tangent[1],tangent[0]])*.035
            count = math.ceil(length/3)
            for panel in range(count):
                if side==0 and panel==count//2:
                    continue
                first,last = start+delta*panel/count,start+delta*(panel+1)/count
                outline = [first+normal,last+normal,last-normal,first-normal]
                yield 'steel', box([first[0],site.floor(*first)+1.05,first[1]],[.09,2.2,.09]),True
                if not level:
                    yield 'steel',prism(outline, lambda x,z:site.floor(x,z)-.035,
                                       lambda x,z:site.floor(x,z)+.12),False
                heights = (1.05,2.1) if level else (.70,1.05,1.4,1.75,2.1)
                for height in heights:
                    yield 'steel',prism(outline, lambda x,z:site.floor(x,z)+height,
                                       lambda x,z:site.floor(x,z)+height+.035),False


if __name__ == '__main__':
    site = Site('diecai_courts')
    export('diecai_courts',dict(court_green=(78,131,104),court_blue=(77,121,155),steel=(73,88,82)),build,vertex_colors=True)
