"""Terrain-following OSM pitches in Diecai Riverside Sports Park."""
import math
import sys

import numpy as np
from shapely import Polygon, box as bounds_box

from scenic_model import Site, ll2xz
from south_shell import prism, box, export


RINGS = [
    [(110.3196634,25.3255058),(110.3196618,25.3251329),(110.3198704,25.3251322),(110.3198719,25.3255051)],
    [(110.3199006,25.3256458),(110.3199011,25.3253868),(110.3200536,25.3253870),(110.3200530,25.3256461)],
    [(110.3184564,25.3249192),(110.3184620,25.3246996),(110.3185874,25.3247022),(110.3185818,25.3249218)],
    [(110.3182694,25.3249184),(110.3182749,25.3246988),(110.3184003,25.3247014),(110.3183947,25.3249210)],
]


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
