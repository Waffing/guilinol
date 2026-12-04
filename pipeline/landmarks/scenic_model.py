"""Render and collision groups for ground-following park structures."""
import json
import math
from pathlib import Path
import sys

import trimesh

from park_roof import add_parts, add_structure, block
from world_surface import Surface

PIPELINE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PIPELINE))
from common import ll2xz


class Site:
    def __init__(self, model):
        spec = next(e for e in json.loads((PIPELINE/'landmarks.json').read_bytes()) if e['id'] == model)
        self.x, self.z = ll2xz(*reversed(spec['anchor']))
        self.angle = math.radians(spec['rotation'])
        self.surface = Surface()
        self.datum = self.surface.sample(self.x, self.z)[0]
        self.scene = trimesh.Scene()

    def floor(self, x, z):
        c, s = math.cos(self.angle), math.sin(self.angle)
        return self.surface.sample(self.x+c*x+s*z, self.z-s*x+c*z)[0] - self.datum

    def footing(self, x, z, width, depth, top):
        mesh = block((x, top-.5, z), (width, 1, depth))
        for vertex in mesh.vertices:
            if vertex[1] < top-.5:
                vertex[1] = min(top-.02, self.floor(vertex[0], vertex[2])-.035)
        return mesh

    def level(self, level, batches, solid, structure, separate=()):
        group = f'lod{level}'
        self.scene.graph.update(frame_from=self.scene.graph.base_frame, frame_to=group)
        # Batch opaque finishes into a single vertex-coloured draw. Keep the
        # emissive trim separate so nightLit controls it independently.
        combined = []
        for name, color, meshes in batches:
            if name not in separate and not name.endswith('_lit'):
                combined.append((color, meshes))
                continue
            add_parts(self.scene, group, name, color, meshes)
            if name.endswith('_lit'):
                _, geometry = self.scene.graph[f'{group}_{name}']
                self.scene.geometry[geometry].visual.material.emissiveFactor = [.8,.46,.16]
        add_structure(self.scene, group, structure, combined)
        if level == 0:
            self.scene.add_geometry(trimesh.util.concatenate(solid), node_name='collision_structure')

    def save(self, directory, model):
        self.scene.export(Path(directory)/f'{model}.glb')
