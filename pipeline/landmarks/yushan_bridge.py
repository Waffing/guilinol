"""Substructure of the T-girder bridge, underneath the two live road decks."""
from pathlib import Path
import math
import sys

import numpy as np
import trimesh
from park_roof import add_parts, block
from world_surface import Surface

CENTER = np.array([166.15038,-2336.15219])
AXIS = np.array([.62025554,.78439981])
NORMAL = np.array([-AXIS[1],AXIS[0]])


def build(output):
    surface = Surface()
    datum = surface.sample(*CENTER)[0]
    rotate = trimesh.transformations.rotation_matrix(-math.atan2(AXIS[1],AXIS[0]),[0,1,0])
    supports = []
    caps = []
    for station in np.linspace(-113.53,113.53,7):
        # Surveyed GL04 deck rises from 154.54 m at NW to 154.93 m at SE.
        soffit = 154.735 + station*.00129 - .78 - datum
        caps.append(block((station,soffit-.42,0),(1.9,.84,18.2)))
        for cross in (-5.6,5.6):
            position = CENTER+station*AXIS+cross*NORMAL
            ground = surface.sample(*position)[0]-datum-.10
            top = soffit-.84
            height = top-ground
            supports.append(block((station,(ground+top)/2,cross),(1.48,height,2.20)))
    girders = []
    for cross in (-7.5,-3.5,0,3.5,7.5):
        girder = block((0,154.735-.39-datum,cross),(299.0,.78,.42))
        girder.vertices[:,1] += girder.vertices[:,0]*.00129
        girders.append(girder)
    for part in supports+caps+girders:
        part.apply_transform(rotate)
    scene = trimesh.Scene()
    for level in range(3):
        group=f'lod{level}'
        scene.graph.update(frame_from=scene.graph.base_frame,frame_to=group)
        visible_girders = (girders, girders[::2], [])[level]
        add_parts(scene,group,'pier_concrete',(152,151,143),supports+caps+visible_girders)
    scene.add_geometry(trimesh.util.concatenate(supports+caps+girders),node_name='collision_piers')
    scene.export(output/'yushan_bridge.glb')


if __name__ == '__main__':
    build(Path(sys.argv[1]))
