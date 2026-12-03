"""Open stone markers at OSM gate 6328726030; sign faces way 675789218."""
from pathlib import Path
import sys

import numpy as np
import trimesh
from PIL import Image, ImageDraw
from c_kit import _font
from world_surface import Surface


ORIGIN = np.array([-57.06362654, 2531.1273192])
ACROSS = np.array([28.3401162, 18.9541028])
ACROSS /= np.linalg.norm(ACROSS)


def build(directory):
    surface = Surface()
    datum = surface.sample(*ORIGIN)[0]
    scene = trimesh.Scene()
    stone = trimesh.visual.material.PBRMaterial(name='park_stone', baseColorFactor=[172, 165, 148, 255], metallicFactor=0)
    image = Image.new('RGB', (128, 512), '#c2bbae')
    for index, character in enumerate('穿山公园'):
        ImageDraw.Draw(image).text((64,64+index*128), character, anchor='mm', font=_font(104), fill='#322c28')
    sign = trimesh.visual.material.PBRMaterial(name='park_inscription', baseColorTexture=image, metallicFactor=0)

    def gate_block(offset, size):
        center = ORIGIN + offset * ACROSS
        height = surface.sample(*center)[0] - datum
        block = trimesh.creation.box(extents=size)
        block.apply_transform(trimesh.transformations.rotation_matrix(-np.arctan2(ACROSS[1], ACROSS[0]), [0, 1, 0]))
        block.apply_translation([center[0]-ORIGIN[0], height + size[1]/2 - .15, center[1]-ORIGIN[1]])
        return block

    collision = []
    for level in range(3):
        group = f'lod{level}'
        scene.graph.update(frame_to=group, frame_from=scene.graph.base_frame)
        left = gate_block(-6.1, [1.32, 4.25, .92])
        right = gate_block(5.85, [1.12, 3.3, .92])
        pieces = [left, right]
        if not level:
            collision = [piece.copy() for piece in pieces]
        merged = trimesh.util.concatenate(pieces)
        merged.visual = trimesh.visual.TextureVisuals(material=stone)
        scene.add_geometry(merged, node_name=group+'_stone', parent_node_name=group)
        if level < 2:
            across = np.array([ACROSS[0], 0, ACROSS[1]])
            normal = np.array([-ACROSS[1], 0, ACROSS[0]])
            center = left.bounds.mean(axis=0) + normal * .464
            face = trimesh.Trimesh(vertices=[center+across*side+[0, up, 0] for side,up in
                                       [(-.45,-1.68),(-.45,1.68),(.45,1.68),(.45,-1.68)]],
                                   faces=[[0,2,1],[0,3,2]], process=False)
            face.visual = trimesh.visual.TextureVisuals(uv=[[0,0],[0,1],[1,1],[1,0]],material=sign)
            scene.add_geometry(face,node_name=group+'_sign',parent_node_name=group)
    scene.add_geometry(trimesh.util.concatenate(collision), node_name='collision_gate')
    scene.export(directory/'chuanshan_gate.glb')


if __name__ == '__main__':
    build(Path(sys.argv[1]))
