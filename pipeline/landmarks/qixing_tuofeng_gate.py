"""Covered pedestrian entrance at the Qixing Road end of the park."""
import sys

import trimesh
from shapely.geometry import Polygon
from park_roof import block
from scenic_model import Site


def canopy():
    # A shallow ridge above the transverse entrance strip on the orthophoto.
    section = [(-1.55,3.47), (0,3.84), (1.55,3.47),
               (1.55,3.34), (0,3.71), (-1.55,3.34)]
    roof = trimesh.creation.extrude_polygon(Polygon(section), 8.9, engine='earcut')
    roof.vertices = roof.vertices[:,[2,1,0]]
    roof.invert()
    roof.apply_translation((-2.45,0,0))
    return roof


def build(directory):
    site = Site('qixing_tuofeng_gate')
    for level in range(3):
        posts = [site.footing(x,z,.35,.35,3.48)
                 for x in (-1.9,2,5.9) for z in (-1.07,1.07)]
        beams = [block((2,3.37,z),(8.25,.24,.35)) for z in (-1.07,1.07)]
        if level == 0:
            beams += [block((x,3.42,0),(.3,.24,2.55)) for x in (-1.9,2,5.9)]
        roof = canopy()
        site.level(level,[('entrance_posts',(153,150,139),posts),
                          ('entrance_frame',(109,106,98),beams),
                          ('canopy',(85,87,84),[roof])],posts+beams+[roof],'entrance_structure')
    site.save(directory,'qixing_tuofeng_gate')


if __name__ == '__main__':
    build(sys.argv[1])
