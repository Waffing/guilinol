"""Terrain-fitted solids, batched once per material and LOD."""
import sys
from pathlib import Path
from collections import defaultdict

import numpy as np
import trimesh
from shapely.geometry import Polygon


def prism(ring, bottom, top):
    vertices, triangles = trimesh.creation.triangulate_polygon(Polygon(ring), engine='earcut')
    mesh = trimesh.creation.extrude_triangulation(vertices, triangles, 1)
    east, south, upper = mesh.vertices.T.copy()
    height = [(top if cap else bottom)(x, z) for x, z, cap in zip(east, south, upper)]
    mesh.vertices = np.column_stack([east, height, south])
    mesh.invert()
    return mesh


def box(center, size):
    mesh = trimesh.creation.box(size)
    mesh.apply_translation(center)
    return mesh


def export(name, palette, build, *, vertex_colors=False, include_normals=None):
    scene = trimesh.Scene()
    for level in range(3):
        group = f'lod{level}'
        scene.graph.update(frame_to=group)
        batches = defaultdict(list)
        collision = []
        for slot, mesh, solid in build(level):
            batches[slot].append(mesh)
            if solid:
                collision.append(mesh)
        if vertex_colors:
            parts, colors = [], []
            for slot, color in palette.items():
                for mesh in batches[slot]:
                    parts.append(mesh)
                    colors.extend([(*color, 255)] * len(mesh.vertices))
            merged = trimesh.util.concatenate(parts)
            merged.visual = trimesh.visual.TextureVisuals(material=trimesh.visual.material.PBRMaterial(
                name=f'{name}_surfaces', baseColorFactor=[255]*4, metallicFactor=0, roughnessFactor=.85))
            merged.visual.vertex_attributes['color'] = np.asarray(colors, dtype=np.uint8)
            scene.add_geometry(merged,node_name=f'{group}_shell',parent_node_name=group)
        for slot, meshes in (() if vertex_colors else batches.items()):
            mesh = trimesh.util.concatenate(meshes)
            mesh.visual = trimesh.visual.TextureVisuals(material=trimesh.visual.material.PBRMaterial(
                name=slot, baseColorFactor=[*palette[slot], 255], roughnessFactor=.85))
            scene.add_geometry(mesh, node_name=f'{group}_{slot}', parent_node_name=group)
        if level == 0:
            scene.add_geometry(trimesh.util.concatenate(collision), node_name='collision')
    scene.export(Path(sys.argv[1]) / f'{name}.glb', include_normals=include_normals)
