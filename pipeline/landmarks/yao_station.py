"""Lower ropeway terminal: roof over a clear loading bay, alongside the service wing."""
import sys

import trimesh
from shapely.geometry import Polygon

from park_roof import block
from scenic_model import Site

# OSM way 1486209088 in the rotated metre frame.
OUTLINE = [(13.52,.04),(13.67,13.37),(-13.50,13.53),(-13.79,-13.24),
           (15.32,-13.42),(15.46,.03)]


def build(directory):
    site = Site('yao_station')
    for level in range(3):
        roof = trimesh.creation.extrude_polygon(Polygon(OUTLINE),.45,engine='earcut')
        roof.vertices = roof.vertices[:,[0,2,1]]
        roof.invert()
        roof.vertices[:,1] += 6.5-.085*abs(roof.vertices[:,2])
        frame = [site.footing(x,z,.7,.7,6.5-.085*abs(z))
                 for x in (-12,0,12) for z in (-12.1,12.1)]
        service = site.footing(0,-7.7,24,8.5,5.8)
        beam = block((0,4.95,4.6),(26,.55,.65))
        steel = [beam, block((0,4.95,0),(0.65,.55,24.4))]
        glazing = []
        for x in (-7,3):
            steel.extend([block((x,4.4,4.6),(.14,1.1,.18)),
                          block((x,1.83,4.6),(2.35,.64,1.82)),
                          block((x,3.76,4.6),(2.25,.18,1.76))])
            glazing.append(block((x,2.91,4.6),(2.19,1.52,1.72)))
            if level == 0:
                steel.extend(block((x+dx,2.91,4.6+dz),(.1,1.53,.1))
                             for dx in (-1.06,1.06) for dz in (-.84,.84))
        site.level(level,[('terminal_roof',(122,122,116),[roof]),
                          ('station_concrete',(184,177,161),frame+[service]),
                          ('cabin_steel',(136,68,64),steel),
                          ('cabin_glass',(63,83,88),glazing)],frame+[service,roof]+steel+glazing,
                   'station_structure')
    site.save(directory,'yao_station')


if __name__ == '__main__':
    build(sys.argv[1])
