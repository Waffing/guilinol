"""Main hall over the mapped rectangular base at the Yudi Temple POI."""
from pathlib import Path
import sys

import math
import trimesh
from world_surface import Surface
from park_roof import add_structure, block, hip_roof


def build(output):
    scene = trimesh.Scene()
    plinth = block((0,.16,0),(20.9,.72,13.45))
    terrain = Surface()
    cx, cz = -324.5953, -2353.8883
    datum = terrain.sample(cx,cz)[0]
    angle = math.radians(-14.5)
    for i,(x,y,z) in enumerate(plinth.vertices):
        if y < 0:
            wx = cx + x*math.cos(angle) + z*math.sin(angle)
            wz = cz - x*math.sin(angle) + z*math.cos(angle)
            plinth.vertices[i,1] = terrain.sample(wx,wz)[0]-datum-.08
    steps = []
    for i in range(3):
        z = 7.67-i*.38
        top = .18+i*.17
        step = block((0,(top-.02)/2,z),(3.15,top+.02,.39))
        steps.append(step)
    chamber = block((0,2.82,-.65),(17.8,4.6,9.1))
    posts = [block((x,2.85,5.4),(.48,4.7,.48)) for x in (-8.6,-5.2,-1.8,1.8,5.2,8.6)]
    for level in range(3):
        group = f'lod{level}'
        scene.graph.update(frame_from=scene.graph.base_frame, frame_to=group)
        wood = [chamber]
        if level < 2:
            wood += posts
            wood.append(block((0,5.10,5.4),(19.4,.48,.64)))
        tiles = [hip_roof(22.6,15.1,3.4,5.16)]
        if level == 0:
            tiles.append(block((0,8.58,0),(8.3,.24,.34)))
        add_structure(scene,group,'temple_exterior',[
            ((159,155,143),[plinth,*steps]), ((124,61,47),wood), ((69,99,87),tiles),
        ])
    scene.add_geometry(trimesh.util.concatenate([plinth,chamber,*posts,*steps]),node_name='collision_hall')
    scene.export(output/'yudi_temple.glb')


if __name__ == '__main__':
    build(Path(sys.argv[1]))
