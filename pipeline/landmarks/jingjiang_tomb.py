"""Three arched passages and paired stone attendants on the Zhuangjian tomb axis."""
import math
import sys

import numpy as np
import trimesh
from shapely.geometry import Polygon

from park_roof import block, hip_roof
from scenic_model import Site


def arch(width, spring, top, depth, x, segments):
    radius = width/2
    outline = [(-radius, top),(radius, top)]
    outline += [(radius*math.cos(a),spring+radius*math.sin(a))
                for a in np.linspace(0,math.pi,segments+1)]
    mesh = trimesh.creation.extrude_polygon(Polygon(outline),depth,engine='earcut')
    mesh.apply_translation((x,0,-depth/2))
    return mesh


def oval(center, radii, detail):
    mesh = trimesh.creation.icosphere(subdivisions=detail)
    mesh.apply_scale(radii)
    mesh.apply_translation(center)
    return mesh


def build(directory):
    site = Site('jingjiang_tomb')
    for level in range(3):
        stone = [site.footing(x,0,w,5.6,4.45) for x,w in
                 [(-5.9,.8),(-1.95,1.1),(1.95,1.1),(5.9,.8)]]
        for x,w in ((-4,3),(0,2.8),(4,3)):
            stone.append(arch(w,2.15,4.45,5.6,x,(16,10,6)[level]))
        roof = hip_roof(13.5,6.6,1.45,4.48)
        figures = []
        for z in (-19,-26,-33,-40,-47,-54):
            for side in (-1,1):
                x = side*5.9
                y = site.floor(x,z)+.32
                figures.append(site.footing(x,z,1.65,2.15,y))
                d = 2 if level == 0 else 1
                if z < -40:
                    robe = trimesh.creation.cone(radius=.51,height=1.32,sections=(12,8,6)[level])
                    robe.apply_transform(trimesh.transformations.rotation_matrix(-math.pi/2,[1,0,0]))
                    robe.apply_translation((x,y,z))
                    figures += [robe, oval((x,y+1.27,z),(.35,.49,.46),d),
                                oval((x-.22*side,y+1.25,z),(.23,.17,.38),d),
                                oval((x,y+1.95,z),(.27,.32,.28),d),
                                block((x,y+2.19,z),(.54,.14,.62))]
                else:
                    figures += [oval((x,y+.28,z),(.56,.26,.86),d),
                                oval((x,y+.64,z),(.49,.48,.74),d),
                                oval((x-.27*side,y+.98,z+.56),(.32,.35,.34),d),
                                oval((x-.44*side,y+.96,z+.72),(.24,.17,.24),d),
                                oval((x-.15*side,y+1.19,z+.49),(.15,.16,.16),d)]
        site.level(level,[('limestone',(164,160,148),stone+figures),
                          ('glazed_tile',(107,99,74),[roof])],stone+[roof]+figures, 'limestone_carvings', separate=('glazed_tile',))
    site.save(directory,'jingjiang_tomb')


if __name__ == '__main__':
    build(sys.argv[1])
