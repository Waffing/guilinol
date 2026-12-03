"""Exterior entrance terrace against Guangming Hill at OSM node 776085121."""
from pathlib import Path
import math
import sys

import numpy as np
import trimesh
from park_roof import add_parts, block
from world_surface import Surface

CENTER = np.array([-3549.16833,-3201.30528])
ANGLE = math.radians(-40)


def build(output):
    terrain = Surface()
    datum = terrain.sample(*CENTER)[0]
    def ground(x,z):
        wx = CENTER[0]+x*math.cos(ANGLE)+z*math.sin(ANGLE)
        wz = CENTER[1]-x*math.sin(ANGLE)+z*math.cos(ANGLE)
        return terrain.sample(wx,wz)[0]-datum

    def masonry(x,z,w,d,top):
        base = block((x,top/2,z),(w,top,d))
        for i,(vx,vy,vz) in enumerate(base.vertices):
            if vy < .001:
                base.vertices[i,1] = ground(vx,vz)-.07
        return base

    terrace = block((0,3.04,0),(15,.32,6.4))
    walls = [masonry(-4.75,-.85,5.3,4.5,2.90),masonry(4.75,-.85,5.3,4.5,2.90)]
    posts = [masonry(x,2.74,.48,.48,2.90) for x in (-6.85,-2.25,2.25,6.85)]
    rail = [block((0,3.93,2.99),(14.7,.16,.15))]
    rail += [block((x,3.57,2.99),(.13,.74,.13)) for x in np.linspace(-7.2,7.2,11)]
    steps = []
    for i in range(18):
        x = -7.7
        z = 3.0-(i+.5)*.32
        top = 3.2-(17-i)*.17
        steps.append(masonry(x,z,1.7,.32,top))
    scene = trimesh.Scene()
    for level in range(3):
        group = f'lod{level}'
        scene.graph.update(frame_from=scene.graph.base_frame,frame_to=group)
        add_parts(scene,group,'terrace_stone',(168,165,151),walls+posts+[terrace]+steps)
        if level < 2:
            add_parts(scene,group,'terrace_rail',(126,113,90),[rail[0],*rail[1::level+1]])
    scene.add_geometry(trimesh.util.concatenate(walls+posts+[terrace]+steps+rail),
                       node_name='collision_terrace')
    scene.export(output/'ludi_entrance.glb')


if __name__ == '__main__':
    build(Path(sys.argv[1]))
