"""Shoufo brick pagoda, OSM node/6374039310. Dimensions are estimates."""
from pathlib import Path
import sys

import numpy as np
import trimesh
from world_surface import Surface

ORIGIN = (-474.285404, 2779.531810)


def shell(profile, surface):
    mesh = trimesh.creation.revolve(np.array(profile), sections=6)
    mesh.apply_transform(trimesh.transformations.rotation_matrix(-np.pi / 2, [1, 0, 0]))
    datum = surface.sample(*ORIGIN)[0]
    for index in np.flatnonzero(np.isclose(mesh.vertices[:, 1], profile[0][1])):
        east, _, south = mesh.vertices[index]
        mesh.vertices[index, 1] = surface.sample(ORIGIN[0]+east, ORIGIN[1]+south)[0] - datum
    return mesh


def model(level, surface):
    profile = [(0, -1.5), (2.25, -1.5), (2.25, 0.45)]
    for tier in range(7):
        bottom = 0.45 + tier * 1.58
        radius = 1.95 - tier * 0.155
        profile.extend([(radius, bottom), (radius, bottom + 1.15)])
        if level == 0:
            profile.append((radius + 0.12, bottom + 1.21))
        profile.extend([(radius + 0.3, bottom + 1.32), (radius - 0.08, bottom + 1.58)])
    profile.extend([(0.40, 12), (0.14, 12.5), (0, 13.1)])
    if level == 2:
        profile = [profile[0], profile[1], (2, 1), (1.02, 10.8), (1.35, 11), (0, 13.1)]
    mesh = shell(profile, surface)
    mesh.visual = trimesh.visual.TextureVisuals(material=trimesh.visual.material.PBRMaterial(
        name='pagoda_masonry', baseColorFactor=[164, 153, 138, 255], roughnessFactor=1))
    return mesh


if __name__ == '__main__':
    scene = trimesh.Scene()
    surface = Surface()
    for level in range(3):
        scene.add_geometry(model(level, surface), node_name=f'lod{level}', geom_name=f'pagoda{level}')
    scene.add_geometry(shell([(0, -1.5), (2.25, -1.5), (2.25, .45), (1, 11), (0, 13.1)], surface),
                       node_name='collision', geom_name='brick_solid')
    scene.export(Path(sys.argv[1]) / 'shoufo_pagoda.glb')
