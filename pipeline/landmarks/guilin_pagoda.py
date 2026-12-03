"""Dudu Hill pagoda. Dimensions and ground registration: docs/refs/guilin_pagoda/."""
import math
from pathlib import Path
import sys

import numpy as np
import trimesh


def build(output):
    scene = trimesh.Scene()
    angle = math.pi / 8
    directions = np.array([(1.018*math.cos(angle + side * math.pi / 4),
                            .985*math.sin(angle + side * math.pi / 4)) for side in range(8)])
    colors = {'stone_lit': [177, 163, 140, 255], 'cornice': [116, 112, 103, 255],
              'recess': [66, 62, 56, 255], 'landing': [164, 159, 151, 255]}
    for level in range(3):
        group = f'lod{level}'
        scene.graph.update(frame_to=group)
        batches = {}

        def strip(role, low, high):
            vertices = np.vstack((low, high))
            count = len(low)
            faces = []
            for side in range(count):
                end = (side + 1) % count
                faces.extend([[side, side+count, end], [end, side+count, end+count]])
            batches.setdefault(role, []).append(trimesh.Trimesh(vertices, faces, process=False))

        def ring(radius, height):
            offsets = directions * radius
            return np.column_stack((offsets[:, 0], np.broadcast_to(height, 8), offsets[:, 1]))

        foot = ring(4.65, 0)
        lip = foot.copy()
        lip[:, 1] += .035
        strip('cornice', foot, lip)
        strip('landing', lip, ring(3.98, .26))
        if level == 0:
            strip('collision', lip, ring(3.98, .26))
            strip('collision', ring(3.98, .26), ring(3.98, 3.5))
        height = .26
        for tier in range(7):
            radius = 3.98 - .36 * tier
            wall = 2.62 - .15 * tier
            crown = height + wall
            strip('stone_lit', ring(radius, height), ring(radius, crown))
            if level == 0:
                strip('cornice', ring(radius, height+.09), ring(radius+.09, height+.15))
                strip('cornice', ring(radius+.09, height+.15), ring(radius, height+.24))
                for side in range(8):
                    start, finish = directions[[side, (side+1) % 8]] * radius
                    middle = (start+finish)*.5015
                    tangent = (finish-start)*.16
                    polygon = [[*(middle+tangent*offset), height+rise*wall] for offset, rise in
                               [(-1,.2),(-1,.65),(-.65,.78),(0,.84),(.65,.78),(1,.65),(1,.2)]]
                    batches.setdefault('recess', []).append(trimesh.Trimesh(
                        np.array(polygon)[:, [0,2,1]], [[0,index,index+1] for index in range(1,6)], process=False))
            rim = radius * 1.22
            strip('cornice', ring(radius, crown), ring(rim, crown+.18))
            if level < 2:
                strip('cornice', ring(rim, crown+.18), ring(rim, crown+.30))
            next_radius = radius-.36 if tier < 6 else .22
            height = crown + (.72 if tier < 6 else 1.35)
            strip('cornice', ring(rim, crown+(.30 if level < 2 else .18)), ring(next_radius, height))
        strip('stone_lit', ring(.22, height), ring(0, height+1.05))
        stone = batches.pop('cornice')
        stone_colors = [np.tile(colors['cornice'], (len(part.vertices), 1)) for part in stone]
        for role in ('recess', 'landing'):
            if role == 'landing' and level == 0:
                continue
            for part in batches.pop(role, []):
                if role == 'recess':
                    part.fix_normals()
                    if np.dot(part.face_normals[0, [0, 2]], part.centroid[[0, 2]]) < 0:
                        part.invert()
                stone.append(part)
                stone_colors.append(np.tile(colors[role], (len(part.vertices), 1)))
        batches['stone'] = stone
        colors['stone'] = [255] * 4
        for role, parts in batches.items():
            mesh = trimesh.util.concatenate(parts)
            if role == 'collision':
                scene.add_geometry(mesh, node_name='collision_pagoda')
                continue
            material = trimesh.visual.material.PBRMaterial(name=role, baseColorFactor=colors[role],
                metallicFactor=0, roughnessFactor=.9)
            if role == 'stone_lit':
                material.emissiveFactor = [.52,.29,.065]
            mesh.visual = trimesh.visual.TextureVisuals(material=material)
            if role == 'stone':
                mesh.visual.vertex_attributes['color'] = np.concatenate(stone_colors).astype(np.uint8)
            scene.add_geometry(mesh, node_name=f'{group}_{role}', parent_node_name=group)
    scene.export(output / 'guilin_pagoda.glb')


if __name__ == '__main__':
    build(Path(sys.argv[1]))
