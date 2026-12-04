"""Guilin West hall, in metres along the back wall and towards the forecourt."""
import json
import sys
from pathlib import Path

import trimesh
from shapely.geometry import Polygon

from airport_lettering import outline
from park_roof import add_parts, add_structure, block


HALL = Polygon([(-56.1,4),(-27.7,3.2),(-27.6,14.1),(-25.1,21.4),(-21.7,27.1),
                (-16.7,31.9),(-12,34.7),(-4.4,37.3),(4.6,37.3),(10.5,35.9),
                (16.2,32.8),(20.5,28.8),(23.9,24.6),(27,17.9),(27.9,11.1),
                (28.5,3.8),(55.4,3.7),(55,-23),(-55.3,-23)])


def solid(polygon, bottom, top):
    mesh = trimesh.creation.extrude_polygon(polygon, top-bottom, engine='earcut')
    mesh.apply_transform([[1,0,0,0],[0,0,1,bottom],[0,1,0,0],[0,0,0,1]])
    return mesh


def sign():
    shape = outline('桂林西站')
    left, bottom, right, top = shape.bounds
    parts = []
    for polygon in shape.geoms:
        mesh = trimesh.creation.extrude_polygon(polygon,.12,engine='earcut')
        mesh.vertices[:,0] = 25*((mesh.vertices[:,0]-left)/(right-left)-.5)
        mesh.vertices[:,1] = 14+3*(mesh.vertices[:,1]-bottom)/(top-bottom)
        mesh.vertices[:,2] += 3.8
        parts.append(mesh)
        tip = polygon.representative_point()
        east = 25*((tip.x-left)/(right-left)-.5)
        high = 14+3*(tip.y-bottom)/(top-bottom)
        parts.append(block((east,(high+13.8)/2,3.81),(.06,high-13.8,.09)))
    return parts


def build(output):
    scene = trimesh.Scene()
    footings = json.loads(Path(__file__).with_name('west_station_footings.json').read_text())
    levels = {(east,south):level for east,south,level in footings}
    body = Polygon(list(levels))
    lettering = sign()
    for level in range(3):
        group = f'lod{level}'
        scene.graph.update(frame_from=scene.graph.base_frame,frame_to=group)
        roof = HALL.simplify((0,.3,1.2)[level],preserve_topology=True)
        wall = solid(body,-7,13.5)
        for vertex in wall.vertices:
            if vertex[1]<0:
                vertex[1] = levels[round(vertex[0],4),round(vertex[2],4)]
        stone = [wall]
        slab = solid(roof,7.5,8.3)
        top = solid(body.buffer(.6,join_style='mitre'),13.5,14.2)
        columns = [block((east,3.7,south),(.8,7.6,.8)) for east,south in
                   ((-25,19),(-8,20),(8,20),(25,19))]
        add_structure(scene,group,'station_structure', [((198,197,185),stone+columns),
                      ((142,149,151),[top,slab])])
        glass = [block((0,6,4.3),(50,11,.4))]
        add_parts(scene,group,'station_curtain_glass',(86,107,114),glass)
        if level<2:
            add_parts(scene,group,'station_signs',(164,53,45),lettering)
        if level==0:
            scene.add_geometry(trimesh.util.concatenate([*stone,slab,*columns]),node_name='collision_hall')
    scene.apply_translation((0,-3.39,0))
    scene.export(output/'guilin_west_station.glb')


if __name__=='__main__':
    build(Path(sys.argv[1]))
