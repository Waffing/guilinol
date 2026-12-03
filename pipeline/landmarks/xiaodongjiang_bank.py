"""Natural river margin of OSM water way 675783661."""
from pathlib import Path
import sys

import numpy as np
import trimesh
from world_surface import Surface


def build(directory):
    origin = (-195,2736)
    bank = [(-182,2698),(-191,2727),(-196,2736),(-207,2752)]
    surface = Surface()
    datum = surface.sample(*origin)[0]
    scene = trimesh.Scene()
    stone = trimesh.visual.material.PBRMaterial(name='bank_stone',baseColorFactor=[172,165,148,255],metallicFactor=0)
    for level in range(3):
        rocks = []
        for start,end in zip(bank,bank[1:]):
            delta = np.subtract(end,start)
            count = int(np.linalg.norm(delta)/(3 if level<2 else 6))
            for step in range(count):
                east,south = start + delta*((step+.5)/count)
                height,water = surface.sample(east,south)
                rock = trimesh.creation.icosphere(subdivisions=int(level==0))
                rock.apply_scale([1.2,.65+.15*np.cos(step),1.7 if level<2 else 3.2])
                rock.apply_translation([east-origin[0],max(height,water or height)-datum-.28,south-origin[1]])
                rocks.append(rock)
        merged = trimesh.util.concatenate(rocks)
        if level==0:
            scene.add_geometry(merged.copy(),node_name='collision_bank')
        merged.visual = trimesh.visual.TextureVisuals(material=stone)
        scene.add_geometry(merged,node_name=f'lod{level}')
    scene.export(directory/'xiaodongjiang_bank.glb')


if __name__ == '__main__':
    build(Path(sys.argv[1]))
