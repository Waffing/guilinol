"""Pediment and open colonnade at the park's mapped west entrance."""
from pathlib import Path
import sys
import math

import numpy as np
import trimesh
from park_roof import add_parts, block
from world_surface import Surface

CENTER = np.array([-442.77912,-2496.21911])


def build(output):
    terrain = Surface()
    datum = terrain.sample(*CENTER)[0]
    scene = trimesh.Scene()
    for level in range(3):
        group = f'lod{level}'
        scene.graph.update(frame_from=scene.graph.base_frame,frame_to=group)
        columns = []
        for x in (-7.2,-4.35,4.35,7.2):
            for z in (-1.65,1.65):
                yaw = math.radians(76)
                wx = CENTER[0]+x*math.cos(yaw)+z*math.sin(yaw)
                wz = CENTER[1]-x*math.sin(yaw)+z*math.cos(yaw)
                foot = terrain.sample(wx,wz)[0]-datum-.08
                col = trimesh.creation.cylinder(radius=.51,height=5.4-foot,sections=(16,10,6)[level])
                col.apply_transform(trimesh.transformations.rotation_matrix(math.pi/2,[1,0,0]))
                col.apply_translation((x,(5.4+foot)/2,z))
                columns.append(col)
                if level<2:
                    columns.append(block((x,5.23,z),(1.32,.34,1.32)))
        beam = block((0,5.62,0),(16.8,.58,4.85))
        vertices = [(x,y,z) for z in (-2.44,2.44) for x,y in [(-8.55,5.91),(8.55,5.91),(0,8.16)]]
        pediment = trimesh.Trimesh(vertices,[(0,2,1),(3,4,5),(0,1,4),(0,4,3),
                                               (1,2,5),(1,5,4),(2,0,3),(2,3,5)],process=False)
        add_parts(scene,group,'gate_stone',(185,178,162),columns+[beam,pediment])
        if level==0:
            scene.add_geometry(trimesh.util.concatenate(columns+[beam,pediment]),node_name='collision_portico')
    scene.export(output/'yushan_gate.glb')


if __name__ == '__main__':
    build(Path(sys.argv[1]))
